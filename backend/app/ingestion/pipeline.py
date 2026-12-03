"""The summoning pipeline: ingestion followed by the multi-agent investigation.

Progress is written to the repository row after every real unit of work, in
its own short transaction, so the polling endpoint always reports what is
actually happening. Nothing here is timed or simulated.
"""

from __future__ import annotations

import logging
import uuid
from typing import Any

from sqlalchemy import select, update

from app.agents.dataset import load_dataset
from app.agents.orchestrator import run_investigation
from app.config import Settings, get_settings
from app.db import session_scope
from app.errors import AppError, RepositoryTooLarge
from app.evidence.retrieval import index_evidence
from app.github.client import GitHubClient, PageResult
from app.github.url import RepoRef
from app.ingestion.code_analysis import analyze_tree
from app.ingestion.git_repo import GitRepository, remove_tree
from app.ingestion.history import (
    collect_dependency_history,
    detect_architecture_changes,
    inactivity_gaps,
    monthly_activity,
)
from app.ingestion.normalize import RawCollection, normalize, parse_time
from app.ingestion.persist import clear_findings, persist_history
from app.ingestion.relationships import build_relationships
from app.llm import get_embedder, get_llm
from app.models import Repository, utcnow

logger = logging.getLogger(__name__)

STAGES: tuple[tuple[str, str], ...] = (
    ("connect", "Establishing connection with repository"),
    ("collect", "Collecting historical records"),
    ("architecture", "Recovering architectural memories"),
    ("contributors", "Reconstructing contributor activity"),
    ("ambitions", "Identifying unfinished ambitions"),
    ("manifest", "Manifesting the digital ghost"),
)
ACTIVE_STATUSES = ("queued", "ingesting", "analyzing")


def initial_progress() -> dict[str, Any]:
    return {
        "stages": [
            {"key": key, "label": label, "status": "pending", "detail": "", "started_at": None,
             "finished_at": None}
            for key, label in STAGES
        ],
        "warnings": [],
    }


def github_summary(meta: dict[str, Any]) -> dict[str, Any]:
    license_info = meta.get("license") if isinstance(meta.get("license"), dict) else None
    return {
        "stargazers_count": meta.get("stargazers_count", 0),
        "forks_count": meta.get("forks_count", 0),
        "open_issues_count": meta.get("open_issues_count", 0),
        "archived": bool(meta.get("archived")),
        "fork": bool(meta.get("fork")),
        "topics": (meta.get("topics") or [])[:20],
        "license": license_info.get("spdx_id") if license_info else None,
        "homepage": meta.get("homepage") or None,
        "size_kb": meta.get("size", 0),
        "pushed_at": meta.get("pushed_at"),
        "has_issues": meta.get("has_issues", True),
        "owner_avatar": (meta.get("owner") or {}).get("avatar_url"),
    }


class Progress:
    """Writes stage transitions straight to the database."""

    def __init__(self, repository_id: uuid.UUID):
        self.repository_id = repository_id

    def _mutate(self, fn) -> None:
        with session_scope() as session:
            repo = session.get(Repository, self.repository_id)
            if repo is None:
                return
            progress = dict(repo.progress or initial_progress())
            progress["stages"] = [dict(s) for s in progress.get("stages", [])]
            progress["warnings"] = list(progress.get("warnings", []))
            fn(progress)
            repo.progress = progress

    def _stage(self, progress: dict[str, Any], key: str) -> dict[str, Any]:
        return next(s for s in progress["stages"] if s["key"] == key)

    def start(self, key: str, detail: str = "") -> None:
        def fn(p):
            stage = self._stage(p, key)
            if stage["status"] != "running":
                stage.update(status="running", started_at=utcnow().isoformat())
            stage["detail"] = detail
        self._mutate(fn)

    def detail(self, key: str, detail: str) -> None:
        self._mutate(lambda p: self._stage(p, key).update(detail=detail))

    def complete(self, key: str, detail: str) -> None:
        self._mutate(lambda p: self._stage(p, key).update(
            status="completed", detail=detail, finished_at=utcnow().isoformat()))

    def warn(self, message: str) -> None:
        logger.info("ingestion warning: %s", message)
        self._mutate(lambda p: p["warnings"].append(message))

    def fail(self, message: str) -> None:
        def fn(p):
            for stage in p["stages"]:
                if stage["status"] == "running":
                    stage.update(status="failed", detail=message, finished_at=utcnow().isoformat())
        self._mutate(fn)


def _set_status(repository_id: uuid.UUID, status: str, **fields: Any) -> None:
    with session_scope() as session:
        session.execute(update(Repository).where(Repository.id == repository_id).values(status=status, **fields))


def _note(progress: Progress, label: str, page: PageResult) -> None:
    if page.skipped:
        progress.warn(f"{label}: not fully collected ({page.skipped}); {len(page.items)} records kept.")
    elif page.truncated:
        progress.warn(f"{label}: capped at {len(page.items)} records by the page limit.")


def ingest(repository_id: uuid.UUID, ref: RepoRef, settings: Settings, progress: Progress) -> None:
    clone_path = settings.clones_dir / f"{repository_id}.git"
    try:
        with GitHubClient(settings) as gh:
            # -- 1. connect ---------------------------------------------------
            progress.start("connect", f"Contacting github.com/{ref.full_name}")
            meta = gh.get_repository(ref)
            size_mb = meta.get("size", 0) / 1024
            if size_mb > settings.max_repo_size_mb:
                raise RepositoryTooLarge(
                    f"The repository is {size_mb:.0f} MB; the limit is {settings.max_repo_size_mb} MB.",
                    details={"size_mb": round(size_mb), "limit_mb": settings.max_repo_size_mb},
                )
            progress.detail("connect", f"Cloning history ({size_mb:.1f} MB reported by GitHub)")
            git = GitRepository.clone(ref, clone_path, timeout=settings.clone_timeout_seconds)
            head = git.head_sha()
            if head is None:
                raise AppError("The repository has no commits to investigate.")
            total_commits = git.commit_count()
            progress.complete(
                "connect",
                f"Connected. {total_commits:,} commits on {meta.get('default_branch', 'the default branch')}.",
            )

            # -- 2. collect ---------------------------------------------------
            progress.start("collect", "Reading the commit log")
            commits = git.log(max_count=settings.max_commits)
            if total_commits > len(commits):
                progress.warn(f"Commit history capped at the most recent {len(commits):,} of {total_commits:,} commits.")
            tags = git.tags()
            progress.detail("collect", f"{len(commits):,} commits read. Retrieving issues and pull requests")
            issues = gh.list_issues(ref)
            _note(progress, "Issues", issues)
            pulls = gh.list_pulls(ref)
            _note(progress, "Pull requests", pulls)
            progress.detail("collect", "Retrieving releases, milestones and discussions")
            releases = gh.list_releases(ref)
            _note(progress, "Releases", releases)
            milestones = gh.list_milestones(ref)
            comments = gh.list_issue_comments(ref)
            _note(progress, "Discussion comments", comments)
            n_prs = len({p["number"] for p in pulls.items} | {i["number"] for i in issues.items if "pull_request" in i})
            n_issues = sum(1 for i in issues.items if "pull_request" not in i)
            progress.complete(
                "collect",
                f"{len(commits):,} commits, {n_issues:,} issues, {n_prs:,} pull requests, "
                f"{len(releases.items) or len(tags):,} releases, {len(comments.items):,} comments.",
            )

            # -- 3. architecture ----------------------------------------------
            progress.start("architecture", "Inspecting the source tree at the last commit")
            with git.blob_reader() as reader:
                analysis = analyze_tree(git.tree(), reader, settings)
                progress.detail("architecture", "Tracing dependency manifests through history")
                dependency_changes = collect_dependency_history(commits, reader)
            architecture_changes = detect_architecture_changes(commits)
            if analysis.truncated:
                progress.warn(f"Source inspection capped at {settings.max_source_files:,} files.")
            progress.complete(
                "architecture",
                f"{analysis.file_count:,} files in {sum(1 for m in analysis.modules if m != '(root)')} directories; "
                f"{len(dependency_changes)} dependency changes and {len(architecture_changes)} "
                f"structural changes found ({analysis.parser} parsing).",
            )

            # -- 4. contributors ----------------------------------------------
            progress.start("contributors", "Matching authors, reviewers and discussion participants")
            review_comments = gh.list_review_comments(ref) if n_prs else PageResult([])
            _note(progress, "Review comments", review_comments)
            email_logins: dict[str, str] = {}
            if gh.authenticated:
                for item in gh.list_commit_authors(ref).items:
                    login = (item.get("author") or {}).get("login")
                    email = ((item.get("commit") or {}).get("author") or {}).get("email")
                    if login and email:
                        email_logins[email.lower()] = login
            rate = gh.rate.as_dict()

        raw = RawCollection(
            ref=ref, repo_meta=meta, head_sha=head, commits=commits, tags=tags, issues=issues.items,
            pulls=pulls.items, releases=releases.items, milestones=milestones.items,
            issue_comments=comments.items, review_comments=review_comments.items,
            email_logins=email_logins, analysis=analysis, dependency_changes=dependency_changes,
            architecture_changes=architecture_changes,
        )
        progress.detail("contributors", "Normalizing events and linking the evidence graph")
        history = normalize(raw)
        relationships = build_relationships(raw, history)
        gaps = [
            {"days": g.days, "start": g.start.isoformat(), "end": g.end.isoformat(),
             "before": history.commit_keys[g.before_sha], "after": history.commit_keys[g.after_sha]}
            for g in inactivity_gaps(commits)
        ]
        with session_scope() as session:
            repo = session.get(Repository, repository_id)
            assert repo is not None
            persist_history(session, repo, history, relationships)
            repo.description = meta.get("description")
            repo.primary_language = meta.get("language") or next(iter(dict(analysis.languages.most_common(1))), None)
            repo.default_branch = meta.get("default_branch")
            repo.head_sha = head
            repo.created_at = parse_time(meta.get("created_at"))
            repo.last_commit_at = commits[-1].authored_at if commits else None
            repo.meta = {
                **(repo.meta or {}),
                "github": github_summary(meta),
                "rate_limit": rate,
                "history": {
                    "stats": {**history.stats, "relationships": len(relationships),
                              "total_commits": total_commits},
                    "activity": monthly_activity(commits),
                    "gaps": gaps,
                    "code": {
                        "file_count": analysis.file_count,
                        "total_bytes": analysis.total_bytes,
                        "languages": dict(analysis.languages.most_common(12)),
                        "external_imports": dict(analysis.external_imports.most_common(60)),
                        "todo_total": analysis.todo_total,
                        "files_parsed": analysis.files_parsed,
                        "parser": analysis.parser,
                        "outline": analysis.outline(),
                    },
                },
            }
            session.flush()
            indexed = index_evidence(session, repository_id, get_embedder(), settings)
        logger.info("embedded %s evidence records for retrieval", indexed)
        progress.complete(
            "contributors",
            f"{history.stats['contributors']:,} contributors, {history.stats['events']:,} events and "
            f"{len(relationships):,} evidence links stored.",
        )
    finally:
        if not settings.keep_clones:
            remove_tree(clone_path)


def analyze(repository_id: uuid.UUID, settings: Settings, progress: Progress) -> dict[str, Any]:
    """Run the agent investigation over evidence already in the database."""
    llm = get_llm()
    mode = f"using {llm.model}" if llm else "in evidence-only mode (no language model configured)"
    progress.start(
        "ambitions",
        f"Historian, Architect, Contributor Analyst and Ambition Detector are investigating in parallel, {mode}",
    )
    with session_scope() as session:
        dataset = load_dataset(session, repository_id)

    state = {"manifest_started": False}

    def on_stage(stage: str, detail: str) -> None:
        if stage == "manifest" and not state["manifest_started"]:
            state["manifest_started"] = True
            progress.complete("ambitions", "The four parallel investigators have reported.")
            progress.start("manifest", detail)
        else:
            progress.detail(stage, detail)

    report = run_investigation(dataset, llm, settings, get_embedder(), on_stage)
    for name, info in report.get("analysis", {}).get("agents", {}).items():
        if info.get("error"):
            progress.warn(f"{name} fell back to evidence-only findings: {info['error']}")
    progress.complete(
        "manifest",
        f"{report.get('milestones', 0)} milestones, {report.get('decisions', 0)} decisions, "
        f"{report.get('ambitions', 0)} ambitions; {report.get('claims', 0)} claims validated, "
        f"{report.get('excluded_findings', 0)} unsupported findings excluded.",
    )
    return report


def run_pipeline(repository_id: uuid.UUID, *, analysis_only: bool = False) -> None:
    """Entry point for background workers. Never raises; failures are recorded on the row."""
    settings = get_settings()
    progress = Progress(repository_id)
    try:
        with session_scope() as session:
            repo = session.get(Repository, repository_id)
            if repo is None:
                logger.error("repository %s vanished before ingestion", repository_id)
                return
            ref = RepoRef(repo.owner, repo.name)
            fresh = initial_progress()
            if analysis_only:
                for stage in fresh["stages"][:4]:
                    stage.update(status="completed", detail="Using evidence already in the archive.")
                clear_findings(session, repository_id)
            repo.progress = fresh
            repo.error = None
            repo.status = "analyzing" if analysis_only else "ingesting"

        if not analysis_only:
            ingest(repository_id, ref, settings, progress)
            _set_status(repository_id, "analyzing")
        report = analyze(repository_id, settings, progress)

        with session_scope() as session:
            repo = session.get(Repository, repository_id)
            if repo is not None:
                repo.meta = {**(repo.meta or {}), "analysis": report.get("analysis", {})}
                repo.status = "ready"
                repo.ingested_at = utcnow()
        logger.info("investigation of %s complete", ref.full_name)
    except AppError as exc:
        logger.warning("investigation failed: %s (%s)", exc.message, exc.code)
        progress.fail(exc.message)
        _set_status(repository_id, "failed", error=exc.message)
    except Exception:
        logger.exception("investigation crashed")
        message = "The investigation stopped because of an unexpected internal error."
        progress.fail(message)
        _set_status(repository_id, "failed", error=message)


def recover_interrupted() -> int:
    """Mark investigations orphaned by a restart as failed so they can be re-summoned."""
    message = "The investigation was interrupted by a server restart. Summon the repository again."
    with session_scope() as session:
        ids = session.execute(
            select(Repository.id).where(Repository.status.in_(ACTIVE_STATUSES))
        ).scalars().all()
    for repository_id in ids:
        Progress(repository_id).fail(message)
        _set_status(repository_id, "failed", error=message)
    return len(ids)
