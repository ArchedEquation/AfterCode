"""Shared lookups and model -> schema conversion for the API layer."""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.errors import NotFound
from app.evidence.validator import CONTRADICTS
from app.models import AnalysisClaim, EvidenceSource, GhostPersona, GhostProfile, Repository
from app.schemas import ClaimOut, EvidenceOut, RepositoryOut

EXCERPT_CHARS = 700


def get_repository(session: Session, repository_id: uuid.UUID) -> Repository:
    repo = session.get(Repository, repository_id)
    if repo is None:
        raise NotFound("No repository with that id has been summoned.")
    return repo


def excerpt(text: str, limit: int = EXCERPT_CHARS) -> str:
    text = (text or "").strip()
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def evidence_out(row: EvidenceSource, *, relationship: str | None = None,
                 classification: str | None = None, note: str | None = None) -> EvidenceOut:
    return EvidenceOut(
        id=row.id, key=row.external_id, source_type=row.source_type, title=row.title,
        url=row.source_url, excerpt=excerpt(row.content), occurred_at=row.occurred_at,
        actor=row.actor, relationship=relationship, classification=classification, note=note,
    )


def claim_out(claim: AnalysisClaim) -> ClaimOut:
    links = sorted(claim.evidence_links, key=lambda l: (l.relationship_type == CONTRADICTS, l.relationship_type))
    return ClaimOut(
        id=claim.id, claim_type=claim.claim_type, claim_text=claim.claim_text,
        classification=claim.classification, status=claim.status, confidence=claim.confidence,
        reasoning=claim.reasoning, agent_name=claim.agent_name,
        contested=any(l.relationship_type == CONTRADICTS for l in links),
        validation=claim.validation or {},
        evidence=[evidence_out(l.evidence, relationship=l.relationship_type) for l in links],
    )


def claims_by_subject(session: Session, repository_id: uuid.UUID, subject_type: str) -> dict[uuid.UUID, ClaimOut]:
    rows = session.execute(
        select(AnalysisClaim).where(AnalysisClaim.repository_id == repository_id,
                                    AnalysisClaim.subject_type == subject_type)
    ).scalars()
    return {c.subject_id: claim_out(c) for c in rows if c.subject_id is not None}


def claims_by_id(session: Session, repository_id: uuid.UUID, ids: list[str]) -> dict[str, ClaimOut]:
    valid = []
    for value in ids:
        try:
            valid.append(uuid.UUID(str(value)))
        except ValueError:
            continue
    if not valid:
        return {}
    rows = session.execute(
        select(AnalysisClaim).where(AnalysisClaim.repository_id == repository_id, AnalysisClaim.id.in_(valid))
    ).scalars()
    return {str(c.id): claim_out(c) for c in rows}


def repository_out(session: Session, repo: Repository, *, already_registered: bool = False) -> RepositoryOut:
    meta: dict[str, Any] = repo.meta or {}
    identity = session.execute(
        select(GhostProfile.identity).where(GhostProfile.repository_id == repo.id)
    ).scalar_one_or_none()
    persona = session.execute(
        select(GhostPersona.ghost_name, GhostPersona.alias)
        .where(GhostPersona.repository_id == repo.id, GhostPersona.current.is_(True))
        .order_by(GhostPersona.version.desc()).limit(1)
    ).first()
    return RepositoryOut(
        id=repo.id, owner=repo.owner, name=repo.name, full_name=repo.full_name,
        description=repo.description, repository_url=repo.repository_url,
        primary_language=repo.primary_language, default_branch=repo.default_branch,
        created_at=repo.created_at, last_commit_at=repo.last_commit_at, ingested_at=repo.ingested_at,
        status=repo.status, error=repo.error, github=meta.get("github", {}),
        stats=meta.get("history", {}).get("stats", {}), ghost_identity=identity,
        ghost_name=persona[0] if persona else None, ghost_alias=persona[1] if persona else None,
        already_registered=already_registered,
    )
