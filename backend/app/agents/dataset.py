"""The archaeology dataset: a read-only, in-memory view of one repository's
stored evidence. Agents work only from this - they have no network, no
filesystem and no database access of their own."""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import (
    CodeArtifact,
    Contributor,
    EvidenceSource,
    HistoricalEvent,
    Relationship,
    Repository,
)

_EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)


@dataclass
class Evidence:
    id: uuid.UUID
    key: str
    source_type: str
    title: str
    url: str
    content: str
    occurred_at: datetime | None
    actor: str | None
    meta: dict[str, Any]

    @property
    def date(self) -> str:
        return self.occurred_at.date().isoformat() if self.occurred_at else "undated"

    def line(self, limit: int = 160) -> str:
        actor = f" {self.actor}:" if self.actor else ""
        title = self.title if len(self.title) <= limit else self.title[: limit - 1] + "…"
        return f"[{self.key}] {self.date}{actor} {title}"


@dataclass
class Event:
    event_type: str
    timestamp: datetime
    title: str
    evidence_key: str | None
    significance: float
    actor_key: str | None


@dataclass
class Person:
    identity_key: str
    display_name: str
    github_login: str | None
    commit_count: int
    first_activity_at: datetime | None
    last_activity_at: datetime | None
    meta: dict[str, Any]

    @property
    def label(self) -> str:
        if self.github_login and self.github_login.lower() != self.display_name.lower():
            return f"{self.display_name} (@{self.github_login})"
        return self.display_name


@dataclass
class Edge:
    source: str
    target: str
    relationship_type: str
    basis: str


@dataclass
class Dataset:
    repository_id: uuid.UUID
    full_name: str
    description: str
    language: str | None
    created_at: datetime | None
    last_commit_at: datetime | None
    meta: dict[str, Any]
    evidence: dict[str, Evidence] = field(default_factory=dict)
    events: list[Event] = field(default_factory=list)
    people: list[Person] = field(default_factory=list)
    artifacts: list[dict[str, Any]] = field(default_factory=list)
    edges: list[Edge] = field(default_factory=list)
    _edge_index: Any = field(default=None, repr=False, compare=False)

    def by_type(self, *types: str) -> list[Evidence]:
        return [e for e in self.evidence.values() if e.source_type in types]

    def commits(self) -> list[Evidence]:
        """Commits in chronological order."""
        rows = self.by_type("commit")
        rows.sort(key=lambda e: e.occurred_at or _EPOCH)
        return rows

    def top_commits(self, n: int) -> list[Evidence]:
        rows = sorted(self.by_type("commit"), key=lambda e: -e.meta.get("significance", 0))[:n]
        rows.sort(key=lambda e: e.occurred_at or _EPOCH)
        return rows

    def _index(self) -> tuple[dict[str, list[Edge]], dict[str, list[Edge]]]:
        if self._edge_index is None or self._edge_index[2] != len(self.edges):
            outgoing: dict[str, list[Edge]] = {}
            incoming: dict[str, list[Edge]] = {}
            for edge in self.edges:
                outgoing.setdefault(edge.source, []).append(edge)
                incoming.setdefault(edge.target, []).append(edge)
            self._edge_index = (outgoing, incoming, len(self.edges))
        return self._edge_index[0], self._edge_index[1]

    def edges_from(self, key: str, *types: str) -> list[Edge]:
        return [e for e in self._index()[0].get(key, []) if not types or e.relationship_type in types]

    def edges_to(self, key: str, *types: str) -> list[Edge]:
        return [e for e in self._index()[1].get(key, []) if not types or e.relationship_type in types]

    @property
    def history(self) -> dict[str, Any]:
        return self.meta.get("history", {})

    @property
    def github(self) -> dict[str, Any]:
        return self.meta.get("github", {})

    def evidence_ids(self) -> dict[str, uuid.UUID]:
        return {key: e.id for key, e in self.evidence.items()}


def load_dataset(session: Session, repository_id: uuid.UUID) -> Dataset:
    repo = session.get(Repository, repository_id)
    if repo is None:
        raise LookupError(f"repository {repository_id} not found")
    ds = Dataset(
        repository_id=repo.id,
        full_name=repo.full_name,
        description=repo.description or "",
        language=repo.primary_language,
        created_at=repo.created_at,
        last_commit_at=repo.last_commit_at,
        meta=dict(repo.meta or {}),
    )
    id_to_key: dict[uuid.UUID, str] = {}
    for row in session.execute(
        select(EvidenceSource).where(EvidenceSource.repository_id == repository_id)
    ).scalars():
        ds.evidence[row.external_id] = Evidence(
            id=row.id, key=row.external_id, source_type=row.source_type, title=row.title,
            url=row.source_url, content=row.content, occurred_at=row.occurred_at, actor=row.actor,
            meta=row.meta or {},
        )
        id_to_key[row.id] = row.external_id

    person_keys: dict[uuid.UUID, str] = {}
    for row in session.execute(
        select(Contributor).where(Contributor.repository_id == repository_id)
        .order_by(Contributor.commit_count.desc())
    ).scalars():
        ds.people.append(
            Person(row.identity_key, row.display_name, row.github_login, row.commit_count,
                   row.first_activity_at, row.last_activity_at, row.meta or {})
        )
        person_keys[row.id] = row.identity_key

    for etype, ts, title, evidence_id, significance, actor_id in session.execute(
        select(HistoricalEvent.event_type, HistoricalEvent.event_timestamp, HistoricalEvent.title,
               HistoricalEvent.evidence_id, HistoricalEvent.significance, HistoricalEvent.actor_id)
        .where(HistoricalEvent.repository_id == repository_id)
        .order_by(HistoricalEvent.event_timestamp)
    ):
        ds.events.append(
            Event(etype, ts, title, id_to_key.get(evidence_id), significance, person_keys.get(actor_id))
        )

    for row in session.execute(
        select(CodeArtifact).where(CodeArtifact.repository_id == repository_id)
    ).scalars():
        ds.artifacts.append(
            {"path": row.path, "type": row.artifact_type, "language": row.language,
             "size_bytes": row.size_bytes, "meta": row.meta or {}}
        )

    for src, tgt, rtype, basis in session.execute(
        select(Relationship.source_evidence_id, Relationship.target_evidence_id,
               Relationship.relationship_type, Relationship.basis)
        .where(Relationship.repository_id == repository_id)
    ):
        if src in id_to_key and tgt in id_to_key:
            ds.edges.append(Edge(id_to_key[src], id_to_key[tgt], rtype, basis))
    return ds
