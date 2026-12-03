from __future__ import annotations

import os
import shutil
import tempfile
import uuid
from pathlib import Path

# Configure the app for tests before any application module reads settings.
_TMP = Path(tempfile.mkdtemp(prefix="aftercode-tests-"))
os.environ.update(
    ENVIRONMENT="test",
    DATABASE_URL=f"sqlite:///{(_TMP / 'test.db').as_posix()}",
    DATA_DIR=(_TMP / "data").as_posix(),
    LLM_PROVIDER="none",
    TASK_BACKEND="inline",
    GITHUB_CACHE_TTL_SECONDS="0",
    GITHUB_TOKEN="",
    ANTHROPIC_API_KEY="",
    OPENAI_API_KEY="",
    LOG_LEVEL="WARNING",
)

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.agents.dataset import load_dataset  # noqa: E402
from app.agents.orchestrator import run_investigation  # noqa: E402
from app.config import get_settings  # noqa: E402
from app.db import get_engine, session_scope  # noqa: E402
from app.evidence.retrieval import index_evidence  # noqa: E402
from app.github.client import GitHubClient  # noqa: E402
from app.github.url import RepoRef  # noqa: E402
from app.ingestion.code_analysis import analyze_tree  # noqa: E402
from app.ingestion.git_repo import GitRepository  # noqa: E402
from app.ingestion.history import (  # noqa: E402
    collect_dependency_history,
    detect_architecture_changes,
    inactivity_gaps,
    monthly_activity,
)
from app.ingestion.normalize import RawCollection, normalize  # noqa: E402
from app.ingestion.persist import persist_history  # noqa: E402
from app.ingestion.pipeline import github_summary, initial_progress  # noqa: E402
from app.ingestion.relationships import build_relationships  # noqa: E402
from app.llm import get_embedder  # noqa: E402
from app.models import Base, Repository, utcnow  # noqa: E402
from tests.helpers import NAME, OWNER, build_demo_repo, github_payloads, github_transport  # noqa: E402


def pytest_sessionfinish(session, exitstatus):
    get_engine().dispose()
    shutil.rmtree(_TMP, ignore_errors=True)


@pytest.fixture(autouse=True)
def _clean_database():
    engine = get_engine()
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)
    yield


@pytest.fixture(scope="session")
def demo(tmp_path_factory):
    return build_demo_repo(tmp_path_factory.mktemp("git"))


@pytest.fixture(scope="session")
def payloads(demo):
    return github_payloads(demo)


@pytest.fixture
def raw(demo, payloads) -> RawCollection:
    """Everything ingestion collects, built from the local repo and canned API payloads."""
    settings = get_settings()
    git = GitRepository(demo.bare)
    commits = git.log(max_count=1000)
    with git.blob_reader() as reader:
        analysis = analyze_tree(git.tree(), reader, settings)
        dependency_changes = collect_dependency_history(commits, reader)
    return RawCollection(
        ref=RepoRef(OWNER, NAME), repo_meta=payloads["repo"], head_sha=git.head_sha() or "", commits=commits,
        tags=git.tags(), issues=payloads["issues"], pulls=payloads["pulls"], releases=payloads["releases"],
        milestones=payloads["milestones"], issue_comments=payloads["issue_comments"],
        review_comments=payloads["review_comments"], analysis=analysis,
        dependency_changes=dependency_changes, architecture_changes=detect_architecture_changes(commits),
    )


def store_repository(raw: RawCollection, *, github_id: int = 424242, owner: str = OWNER, name: str = NAME) -> uuid.UUID:
    """Persist a normalized history exactly as the pipeline does (minus the network)."""
    history = normalize(raw)
    relationships = build_relationships(raw, history)
    with session_scope() as session:
        repo = Repository(
            github_id=github_id, owner=owner, name=name, description=raw.repo_meta.get("description"),
            repository_url=f"https://github.com/{owner}/{name}", primary_language="JavaScript",
            progress=initial_progress(), status="analyzing",
        )
        session.add(repo)
        session.flush()
        persist_history(session, repo, history, relationships)
        repo.head_sha = raw.head_sha
        repo.last_commit_at = raw.commits[-1].authored_at
        repo.meta = {
            "github": github_summary(raw.repo_meta),
            "history": {
                "stats": history.stats,
                "activity": monthly_activity(raw.commits),
                "gaps": [
                    {"days": g.days, "start": g.start.isoformat(), "end": g.end.isoformat(),
                     "before": history.commit_keys[g.before_sha], "after": history.commit_keys[g.after_sha]}
                    for g in inactivity_gaps(raw.commits)
                ],
                "code": {
                    "file_count": raw.analysis.file_count,
                    "languages": dict(raw.analysis.languages.most_common(12)),
                    "external_imports": dict(raw.analysis.external_imports.most_common(60)),
                    "todo_total": raw.analysis.todo_total,
                },
            },
        }
        session.flush()
        index_evidence(session, repo.id, get_embedder(), get_settings())
        return repo.id


def investigate(repository_id: uuid.UUID, llm=None) -> dict:
    with session_scope() as session:
        dataset = load_dataset(session, repository_id)
    report = run_investigation(dataset, llm, get_settings(), get_embedder())
    with session_scope() as session:
        repo = session.get(Repository, repository_id)
        repo.status, repo.ingested_at = "ready", utcnow()
    return report


@pytest.fixture
def stored(raw) -> uuid.UUID:
    return store_repository(raw)


@pytest.fixture
def ready(stored) -> uuid.UUID:
    investigate(stored)
    return stored


@pytest.fixture
def client():
    from app.main import app

    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def network(monkeypatch, demo, payloads):
    """Route GitHub REST calls to canned payloads and `git clone` to the local demo repo."""
    state = {"overrides": {}, "calls": []}

    def make_client(settings):
        return GitHubClient(settings, transport=github_transport(payloads, overrides=state["overrides"], calls=state["calls"]))

    def fake_clone(cls, ref, dest, *, timeout):
        shutil.copytree(demo.bare, dest)
        return cls(dest)

    monkeypatch.setattr("app.ingestion.pipeline.GitHubClient", make_client)
    monkeypatch.setattr("app.api.repositories.GitHubClient", make_client)
    monkeypatch.setattr(GitRepository, "clone", classmethod(fake_clone))
    return state
