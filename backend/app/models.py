"""SQLAlchemy models: the fifteen tables that hold a repository's recovered history.

Graph shape: `evidence_sources` are the nodes, `relationships` are the edges.
Findings (milestones, decisions, ambitions, identity attributes) attach to
evidence through `analysis_claims` + `claim_evidence`, never through JSON arrays.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    TypeDecorator,
    UniqueConstraint,
    Uuid,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship

from app.config import EMBEDDING_DIMENSIONS


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class UTCDateTime(TypeDecorator):
    """Timezone-aware UTC timestamps on every dialect (SQLite drops tzinfo)."""

    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)

    def process_result_value(self, value: datetime | None, dialect) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)


class EmbeddingVector(TypeDecorator):
    """pgvector `vector(N)` on PostgreSQL, a JSON float array elsewhere."""

    impl = JSON
    cache_ok = True

    def load_dialect_impl(self, dialect):
        if dialect.name == "postgresql":
            from pgvector.sqlalchemy import Vector

            return dialect.type_descriptor(Vector(EMBEDDING_DIMENSIONS))
        return dialect.type_descriptor(JSON())

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        return [float(x) for x in value]

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        return [float(x) for x in value]


JSONType = JSON().with_variant(JSONB(), "postgresql")


class Base(DeclarativeBase):
    type_annotation_map = {dict[str, Any]: JSONType, list[Any]: JSONType, datetime: UTCDateTime}


def _pk() -> Mapped[uuid.UUID]:
    return mapped_column(Uuid, primary_key=True, default=uuid.uuid4)


def _repo_fk() -> Mapped[uuid.UUID]:
    return mapped_column(Uuid, ForeignKey("repositories.id", ondelete="CASCADE"), nullable=False)


class Repository(Base):
    __tablename__ = "repositories"

    id: Mapped[uuid.UUID] = _pk()
    github_id: Mapped[int] = mapped_column(BigInteger, unique=True, nullable=False)
    owner: Mapped[str] = mapped_column(Text, nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    repository_url: Mapped[str] = mapped_column(Text, nullable=False)
    primary_language: Mapped[str | None] = mapped_column(Text)
    default_branch: Mapped[str | None] = mapped_column(Text)
    head_sha: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    last_commit_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    registered_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, nullable=False)
    ingested_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    status: Mapped[str] = mapped_column(Text, default="registered", nullable=False)
    error: Mapped[str | None] = mapped_column(Text)
    progress: Mapped[dict[str, Any]] = mapped_column(JSONType, default=dict, nullable=False)
    meta: Mapped[dict[str, Any]] = mapped_column("metadata", JSONType, default=dict, nullable=False)

    __table_args__ = (
        Index("ix_repositories_owner_name", "owner", "name"),
        Index("ix_repositories_status", "status"),
    )

    @property
    def full_name(self) -> str:
        return f"{self.owner}/{self.name}"


class Contributor(Base):
    __tablename__ = "contributors"

    id: Mapped[uuid.UUID] = _pk()
    repository_id: Mapped[uuid.UUID] = _repo_fk()
    identity_key: Mapped[str] = mapped_column(Text, nullable=False)
    display_name: Mapped[str] = mapped_column(Text, nullable=False)
    github_login: Mapped[str | None] = mapped_column(Text)
    commit_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    first_activity_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    last_activity_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    meta: Mapped[dict[str, Any]] = mapped_column("metadata", JSONType, default=dict, nullable=False)

    __table_args__ = (
        UniqueConstraint("repository_id", "identity_key", name="uq_contributor_identity"),
        Index("ix_contributors_repo", "repository_id"),
    )


class EvidenceSource(Base):
    """A citable primary source. `external_id` is the stable citation key."""

    __tablename__ = "evidence_sources"

    id: Mapped[uuid.UUID] = _pk()
    repository_id: Mapped[uuid.UUID] = _repo_fk()
    source_type: Mapped[str] = mapped_column(Text, nullable=False)
    external_id: Mapped[str] = mapped_column(Text, nullable=False)
    title: Mapped[str] = mapped_column(Text, default="", nullable=False)
    source_url: Mapped[str] = mapped_column(Text, nullable=False)
    content: Mapped[str] = mapped_column(Text, default="", nullable=False)
    content_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    occurred_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    actor: Mapped[str | None] = mapped_column(Text)
    meta: Mapped[dict[str, Any]] = mapped_column("metadata", JSONType, default=dict, nullable=False)

    __table_args__ = (
        UniqueConstraint("repository_id", "external_id", name="uq_evidence_external"),
        Index("ix_evidence_repo_type", "repository_id", "source_type"),
        Index("ix_evidence_repo_time", "repository_id", "occurred_at"),
    )


class HistoricalEvent(Base):
    __tablename__ = "historical_events"

    id: Mapped[uuid.UUID] = _pk()
    repository_id: Mapped[uuid.UUID] = _repo_fk()
    event_type: Mapped[str] = mapped_column(Text, nullable=False)
    event_timestamp: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False)
    actor_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("contributors.id", ondelete="SET NULL")
    )
    evidence_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("evidence_sources.id", ondelete="SET NULL")
    )
    title: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)
    source_url: Mapped[str] = mapped_column(Text, nullable=False)
    significance: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    interpretation: Mapped[str | None] = mapped_column(Text)
    raw_data: Mapped[dict[str, Any]] = mapped_column(JSONType, default=dict, nullable=False)

    actor: Mapped[Contributor | None] = relationship(lazy="joined")
    evidence: Mapped[EvidenceSource | None] = relationship(lazy="joined")

    __table_args__ = (
        Index("ix_events_repo_time", "repository_id", "event_timestamp"),
        Index("ix_events_repo_type", "repository_id", "event_type"),
        Index("ix_events_repo_significance", "repository_id", "significance"),
    )


class CodeArtifact(Base):
    __tablename__ = "code_artifacts"

    id: Mapped[uuid.UUID] = _pk()
    repository_id: Mapped[uuid.UUID] = _repo_fk()
    path: Mapped[str] = mapped_column(Text, nullable=False)
    artifact_type: Mapped[str] = mapped_column(Text, nullable=False)
    language: Mapped[str | None] = mapped_column(Text)
    size_bytes: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    evidence_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("evidence_sources.id", ondelete="SET NULL")
    )
    meta: Mapped[dict[str, Any]] = mapped_column("metadata", JSONType, default=dict, nullable=False)

    __table_args__ = (
        UniqueConstraint("repository_id", "artifact_type", "path", name="uq_artifact_path"),
        Index("ix_artifacts_repo", "repository_id"),
    )


class Relationship(Base):
    """A directed edge between two evidence nodes, with its provenance."""

    __tablename__ = "relationships"

    id: Mapped[uuid.UUID] = _pk()
    repository_id: Mapped[uuid.UUID] = _repo_fk()
    source_evidence_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("evidence_sources.id", ondelete="CASCADE"), nullable=False
    )
    target_evidence_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("evidence_sources.id", ondelete="CASCADE"), nullable=False
    )
    relationship_type: Mapped[str] = mapped_column(Text, nullable=False)
    origin: Mapped[str] = mapped_column(Text, nullable=False)  # documented | inferred
    basis: Mapped[str] = mapped_column(Text, default="", nullable=False)
    confidence: Mapped[float] = mapped_column(Float, default=1.0, nullable=False)
    meta: Mapped[dict[str, Any]] = mapped_column("metadata", JSONType, default=dict, nullable=False)

    __table_args__ = (
        UniqueConstraint(
            "repository_id",
            "source_evidence_id",
            "target_evidence_id",
            "relationship_type",
            name="uq_relationship_edge",
        ),
        Index("ix_relationships_repo", "repository_id"),
        Index("ix_relationships_source", "source_evidence_id"),
        Index("ix_relationships_target", "target_evidence_id"),
    )


class Decision(Base):
    __tablename__ = "decisions"

    id: Mapped[uuid.UUID] = _pk()
    repository_id: Mapped[uuid.UUID] = _repo_fk()
    title: Mapped[str] = mapped_column(Text, nullable=False)
    problem_context: Mapped[str] = mapped_column(Text, default="", nullable=False)
    decision_summary: Mapped[str] = mapped_column(Text, default="", nullable=False)
    alternatives: Mapped[list[Any]] = mapped_column(JSONType, default=list, nullable=False)
    observed_implementation: Mapped[str] = mapped_column(Text, default="", nullable=False)
    outcome: Mapped[str] = mapped_column(Text, default="", nullable=False)
    decision_type: Mapped[str] = mapped_column(Text, nullable=False)
    explicit_or_inferred: Mapped[str] = mapped_column(Text, nullable=False)
    decided_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    confidence: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)

    __table_args__ = (Index("ix_decisions_repo", "repository_id"),)


class Ambition(Base):
    __tablename__ = "ambitions"

    id: Mapped[uuid.UUID] = _pk()
    repository_id: Mapped[uuid.UUID] = _repo_fk()
    title: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)
    status: Mapped[str] = mapped_column(Text, nullable=False)
    origin: Mapped[str] = mapped_column(Text, nullable=False)
    related_code: Mapped[list[Any]] = mapped_column(JSONType, default=list, nullable=False)
    confidence: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)

    __table_args__ = (Index("ix_ambitions_repo", "repository_id"),)


class Milestone(Base):
    __tablename__ = "milestones"

    id: Mapped[uuid.UUID] = _pk()
    repository_id: Mapped[uuid.UUID] = _repo_fk()
    title: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str] = mapped_column(Text, default="", nullable=False)
    interpretation: Mapped[str | None] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    milestone_date: Mapped[datetime | None] = mapped_column(UTCDateTime)
    end_date: Mapped[datetime | None] = mapped_column(UTCDateTime)
    confidence: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)

    __table_args__ = (Index("ix_milestones_repo_date", "repository_id", "milestone_date"),)


class GhostProfile(Base):
    __tablename__ = "ghost_profiles"

    id: Mapped[uuid.UUID] = _pk()
    repository_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("repositories.id", ondelete="CASCADE"), unique=True, nullable=False
    )
    identity: Mapped[str] = mapped_column(Text, default="", nullable=False)
    biography: Mapped[str] = mapped_column(Text, default="", nullable=False)
    original_vision: Mapped[str] = mapped_column(Text, default="", nullable=False)
    engineering_philosophy: Mapped[str] = mapped_column(Text, default="", nullable=False)
    development_personality: Mapped[str] = mapped_column(Text, default="", nullable=False)
    legacy_summary: Mapped[str] = mapped_column(Text, default="", nullable=False)
    personality_metadata: Mapped[dict[str, Any]] = mapped_column(
        JSONType, default=dict, nullable=False
    )
    generated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, nullable=False)


class GhostPersona(Base):
    """The ghost's name and conversational persona, one row per revision.

    Kept apart from the historical identity (ghost_profiles): re-running the analysis replaces the
    findings but keeps the ghost's name, and a regenerated persona is a new version, so the
    original name is never lost.
    """

    __tablename__ = "ghost_personas"

    id: Mapped[uuid.UUID] = _pk()
    repository_id: Mapped[uuid.UUID] = _repo_fk()
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    current: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    ghost_name: Mapped[str] = mapped_column(Text, nullable=False)
    alias: Mapped[str] = mapped_column(Text, default="", nullable=False)
    profile: Mapped[dict[str, Any]] = mapped_column(JSONType, default=dict, nullable=False)
    mode: Mapped[str] = mapped_column(Text, default="deterministic", nullable=False)
    model: Mapped[str | None] = mapped_column(Text)
    reason: Mapped[str] = mapped_column(Text, default="initial", nullable=False)  # initial|regenerated
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, nullable=False)

    __table_args__ = (Index("ix_personas_repo_version", "repository_id", "version"),)


class Scenario(Base):
    """A What If scenario: an alternative development path from a real starting point.

    `anchor` is the historical starting point (a decision, ambition, milestone, change or the last
    activity) with its citation keys; `result` is the validated ScenarioOutput. A scenario may
    branch from another (`parent_id`), so alternatives nest. Never part of the historical record.
    """

    __tablename__ = "scenarios"

    id: Mapped[uuid.UUID] = _pk()
    repository_id: Mapped[uuid.UUID] = _repo_fk()
    parent_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("scenarios.id", ondelete="CASCADE"))
    scenario_type: Mapped[str] = mapped_column(Text, nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    question: Mapped[str] = mapped_column(Text, nullable=False)
    anchor: Mapped[dict[str, Any]] = mapped_column(JSONType, default=dict, nullable=False)
    horizon_months: Mapped[int] = mapped_column(Integer, default=12, nullable=False)
    assumptions: Mapped[list[Any]] = mapped_column(JSONType, default=list, nullable=False)
    result: Mapped[dict[str, Any]] = mapped_column(JSONType, default=dict, nullable=False)
    mode: Mapped[str] = mapped_column(Text, default="llm", nullable=False)
    model: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, nullable=False)

    __table_args__ = (Index("ix_scenarios_repo", "repository_id", "created_at"),)


class ScenarioComparison(Base):
    """Two scenarios compared along engineering dimensions; kept so a comparison is not recomputed."""

    __tablename__ = "scenario_comparisons"

    id: Mapped[uuid.UUID] = _pk()
    repository_id: Mapped[uuid.UUID] = _repo_fk()
    first_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("scenarios.id", ondelete="CASCADE"), nullable=False)
    second_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("scenarios.id", ondelete="CASCADE"), nullable=False)
    result: Mapped[dict[str, Any]] = mapped_column(JSONType, default=dict, nullable=False)
    model: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, nullable=False)

    __table_args__ = (Index("ix_comparisons_pair", "first_id", "second_id"),)


class Transmission(Base):
    """The Last Transmission: the reconstructed final observed chapter, one row per version.

    `data` holds the final period, the chapters with their records, the narration and the
    confidence in the ending. Rebuilt on request (or after re-analysis); earlier versions are kept.
    """

    __tablename__ = "transmissions"

    id: Mapped[uuid.UUID] = _pk()
    repository_id: Mapped[uuid.UUID] = _repo_fk()
    version: Mapped[int] = mapped_column(Integer, nullable=False)
    current: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    data: Mapped[dict[str, Any]] = mapped_column(JSONType, default=dict, nullable=False)
    mode: Mapped[str] = mapped_column(Text, default="llm", nullable=False)
    model: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, nullable=False)

    __table_args__ = (Index("ix_transmissions_repo_version", "repository_id", "version"),)


class AgentRun(Base):
    __tablename__ = "agent_runs"

    id: Mapped[uuid.UUID] = _pk()
    repository_id: Mapped[uuid.UUID] = _repo_fk()
    agent_name: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(Text, nullable=False)  # running|completed|degraded|failed
    mode: Mapped[str] = mapped_column(Text, default="deterministic", nullable=False)
    model: Mapped[str | None] = mapped_column(Text)
    started_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, nullable=False)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    error: Mapped[str | None] = mapped_column(Text)
    usage: Mapped[dict[str, Any]] = mapped_column(JSONType, default=dict, nullable=False)
    output: Mapped[dict[str, Any]] = mapped_column(JSONType, default=dict, nullable=False)

    __table_args__ = (Index("ix_agent_runs_repo", "repository_id", "started_at"),)


class AnalysisClaim(Base):
    __tablename__ = "analysis_claims"

    id: Mapped[uuid.UUID] = _pk()
    repository_id: Mapped[uuid.UUID] = _repo_fk()
    claim_type: Mapped[str] = mapped_column(Text, nullable=False)
    claim_text: Mapped[str] = mapped_column(Text, nullable=False)
    classification: Mapped[str] = mapped_column(Text, nullable=False)
    confidence: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    status: Mapped[str] = mapped_column(Text, default="unverified", nullable=False)
    reasoning: Mapped[str] = mapped_column(Text, default="", nullable=False)
    agent_name: Mapped[str | None] = mapped_column(Text)
    subject_type: Mapped[str | None] = mapped_column(Text)
    subject_id: Mapped[uuid.UUID | None] = mapped_column(Uuid)
    attribute_key: Mapped[str | None] = mapped_column(Text)
    validation: Mapped[dict[str, Any]] = mapped_column(JSONType, default=dict, nullable=False)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, nullable=False)

    evidence_links: Mapped[list[ClaimEvidence]] = relationship(
        back_populates="claim", cascade="all, delete-orphan", lazy="selectin"
    )

    __table_args__ = (
        Index("ix_claims_repo_type", "repository_id", "claim_type"),
        Index("ix_claims_subject", "subject_type", "subject_id"),
    )


class ClaimEvidence(Base):
    __tablename__ = "claim_evidence"

    claim_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("analysis_claims.id", ondelete="CASCADE"), primary_key=True
    )
    evidence_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("evidence_sources.id", ondelete="CASCADE"), primary_key=True
    )
    relationship_type: Mapped[str] = mapped_column(Text, primary_key=True)

    claim: Mapped[AnalysisClaim] = relationship(back_populates="evidence_links")
    evidence: Mapped[EvidenceSource] = relationship(lazy="joined")

    __table_args__ = (Index("ix_claim_evidence_evidence", "evidence_id"),)


class ConversationMessage(Base):
    __tablename__ = "conversation_messages"

    id: Mapped[uuid.UUID] = _pk()
    conversation_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    repository_id: Mapped[uuid.UUID] = _repo_fk()
    role: Mapped[str] = mapped_column(Text, nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    evidence: Mapped[list[Any]] = mapped_column(JSONType, default=list, nullable=False)
    meta: Mapped[dict[str, Any]] = mapped_column("metadata", JSONType, default=dict, nullable=False)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, nullable=False)

    __table_args__ = (Index("ix_messages_conversation", "conversation_id", "created_at"),)


class Embedding(Base):
    """Vector index over selected evidence and validated claims."""

    __tablename__ = "embeddings"

    id: Mapped[uuid.UUID] = _pk()
    repository_id: Mapped[uuid.UUID] = _repo_fk()
    evidence_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("evidence_sources.id", ondelete="CASCADE"), unique=True
    )
    claim_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("analysis_claims.id", ondelete="CASCADE"), unique=True
    )
    content_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    model: Mapped[str] = mapped_column(Text, nullable=False)
    embedding: Mapped[list[float]] = mapped_column(EmbeddingVector, nullable=False)

    __table_args__ = (Index("ix_embeddings_repo", "repository_id"),)
