"""Writes a normalized history into the database inside the caller's transaction.

Evidence rows are upserted by citation key so their ids stay stable across
re-ingestion (conversation citations and unchanged embeddings remain valid).
Everything derived from evidence is rebuilt.
"""

from __future__ import annotations

import uuid

from sqlalchemy import delete, insert, select
from sqlalchemy.orm import Session

from app.ingestion.normalize import NormalizedHistory
from app.ingestion.relationships import RelationshipDraft
from app.models import (
    AgentRun,
    Ambition,
    AnalysisClaim,
    CodeArtifact,
    Contributor,
    Decision,
    EvidenceSource,
    GhostProfile,
    HistoricalEvent,
    Milestone,
    Relationship,
    Repository,
)

_CHUNK = 2000


def clear_findings(session: Session, repository_id: uuid.UUID) -> None:
    """Remove agent output (claims cascade to claim_evidence and claim embeddings)."""
    for model in (AnalysisClaim, Milestone, Decision, Ambition, GhostProfile, AgentRun):
        session.execute(delete(model).where(model.repository_id == repository_id))


def _bulk_insert(session: Session, model, rows: list[dict]) -> None:
    for start in range(0, len(rows), _CHUNK):
        session.execute(insert(model), rows[start : start + _CHUNK])


def persist_history(
    session: Session,
    repo: Repository,
    history: NormalizedHistory,
    relationships: list[RelationshipDraft],
) -> dict[str, uuid.UUID]:
    """Store evidence, events, contributors, artifacts and edges. Returns key -> evidence id."""
    repo_id = repo.id
    clear_findings(session, repo_id)
    for model in (HistoricalEvent, Relationship, CodeArtifact, Contributor):
        session.execute(delete(model).where(model.repository_id == repo_id))

    # --- evidence (upsert by citation key) --------------------------------
    existing = {
        key: (eid, digest)
        for key, eid, digest in session.execute(
            select(EvidenceSource.external_id, EvidenceSource.id, EvidenceSource.content_hash).where(
                EvidenceSource.repository_id == repo_id
            )
        )
    }
    key_to_id: dict[str, uuid.UUID] = {}
    new_rows: list[dict] = []
    for key, draft in history.evidence.items():
        values = dict(
            source_type=draft.source_type,
            title=draft.title,
            source_url=draft.source_url,
            content=draft.content,
            content_hash=draft.content_hash,
            occurred_at=draft.occurred_at,
            actor=draft.actor,
            meta=draft.meta,
        )
        if key in existing:
            eid, digest = existing[key]
            key_to_id[key] = eid
            row = session.get(EvidenceSource, eid)
            if row is not None and (digest != draft.content_hash or row.meta != draft.meta):
                for attr, value in values.items():
                    setattr(row, attr, value)
        else:
            eid = uuid.uuid4()
            key_to_id[key] = eid
            new_rows.append({"id": eid, "repository_id": repo_id, "external_id": key, **values})
    stale = [eid for key, (eid, _) in existing.items() if key not in history.evidence]
    for start in range(0, len(stale), 500):
        session.execute(delete(EvidenceSource).where(EvidenceSource.id.in_(stale[start : start + 500])))
    session.flush()
    _bulk_insert(session, EvidenceSource, new_rows)

    # --- contributors -------------------------------------------------------
    contributor_ids: dict[str, uuid.UUID] = {}
    rows = []
    for key, c in history.contributors.items():
        cid = uuid.uuid4()
        contributor_ids[key] = cid
        rows.append(
            dict(
                id=cid, repository_id=repo_id, identity_key=key, display_name=c.display_name,
                github_login=c.github_login, commit_count=c.commit_count,
                first_activity_at=c.first_activity_at, last_activity_at=c.last_activity_at,
                meta=c.meta(),
            )
        )
    _bulk_insert(session, Contributor, rows)

    # --- events -------------------------------------------------------------
    rows = [
        dict(
            id=uuid.uuid4(), repository_id=repo_id, event_type=e.event_type,
            event_timestamp=e.timestamp, actor_id=contributor_ids.get(e.actor or ""),
            evidence_id=key_to_id.get(e.evidence_key), title=e.title, description=e.description,
            source_url=e.source_url, significance=e.significance, interpretation=None,
            raw_data={**e.raw, "references": e.references},
        )
        for e in history.events
    ]
    _bulk_insert(session, HistoricalEvent, rows)

    # --- artifacts ----------------------------------------------------------
    rows = [
        dict(
            id=uuid.uuid4(), repository_id=repo_id, path=a.path, artifact_type=a.artifact_type,
            language=a.language, size_bytes=a.size_bytes,
            evidence_id=key_to_id.get(a.evidence_key or ""), meta=a.meta,
        )
        for a in history.artifacts
    ]
    _bulk_insert(session, CodeArtifact, rows)

    # --- relationships ------------------------------------------------------
    rows = [
        dict(
            id=uuid.uuid4(), repository_id=repo_id,
            source_evidence_id=key_to_id[r.source_key], target_evidence_id=key_to_id[r.target_key],
            relationship_type=r.relationship_type, origin=r.origin, basis=r.basis,
            confidence=r.confidence, meta={},
        )
        for r in relationships
        if r.source_key in key_to_id and r.target_key in key_to_id
    ]
    _bulk_insert(session, Relationship, rows)
    session.flush()
    return key_to_id
