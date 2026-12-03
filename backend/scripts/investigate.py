"""Run a full investigation from the command line, without the API server.

    python -m scripts.investigate https://github.com/owner/name [--analysis-only]

Useful for demos and debugging: prints each stage as it completes.
"""

from __future__ import annotations

import argparse
import json
import sys

from sqlalchemy import func, select

from app.config import get_settings
from app.db import get_engine, session_scope
from app.github.client import GitHubClient
from app.github.url import parse_repository_url
from app.ingestion.pipeline import initial_progress, run_pipeline
from app.logging_config import configure_logging
from app.models import (
    Ambition,
    AnalysisClaim,
    Base,
    Decision,
    EvidenceSource,
    GhostProfile,
    HistoricalEvent,
    Milestone,
    Relationship,
    Repository,
)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("url")
    parser.add_argument("--analysis-only", action="store_true")
    args = parser.parse_args()

    settings = get_settings()
    configure_logging(settings.log_level)
    Base.metadata.create_all(get_engine())
    ref = parse_repository_url(args.url)

    with GitHubClient(settings) as gh:
        meta = gh.get_repository(ref)
    with session_scope() as session:
        repo = session.execute(
            select(Repository).where(Repository.github_id == meta["id"])
        ).scalar_one_or_none()
        if repo is None:
            repo = Repository(
                github_id=meta["id"], owner=meta["owner"]["login"], name=meta["name"],
                description=meta.get("description"), repository_url=meta["html_url"],
                primary_language=meta.get("language"), progress=initial_progress(),
            )
            session.add(repo)
            session.flush()
        repo_id = repo.id

    run_pipeline(repo_id, analysis_only=args.analysis_only)

    with session_scope() as session:
        repo = session.get(Repository, repo_id)
        print(f"\nstatus: {repo.status}" + (f" - {repo.error}" if repo.error else ""))
        for stage in repo.progress["stages"]:
            print(f"  [{stage['status']:>9}] {stage['label']}: {stage['detail']}")
        for warning in repo.progress.get("warnings", []):
            print(f"  warning: {warning}")
        for model in (EvidenceSource, HistoricalEvent, Relationship, Milestone, Decision, Ambition, AnalysisClaim):
            n = session.execute(
                select(func.count()).select_from(model).where(model.repository_id == repo_id)
            ).scalar_one()
            print(f"  {model.__tablename__}: {n}")
        ghost = session.execute(
            select(GhostProfile).where(GhostProfile.repository_id == repo_id)
        ).scalar_one_or_none()
        if ghost:
            print(f"\nghost: {ghost.identity}\n\n{ghost.biography}\n")
            print(json.dumps(ghost.personality_metadata.get("analysis", {}), indent=2)[:1500])
        return 0 if repo.status == "ready" else 1


if __name__ == "__main__":
    sys.exit(main())
