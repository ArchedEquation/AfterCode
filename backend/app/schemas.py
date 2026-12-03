"""Request and response contracts for the REST API."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Generic, Literal, TypeVar

from pydantic import BaseModel, ConfigDict, Field

T = TypeVar("T")


class ErrorBody(BaseModel):
    code: str
    message: str
    details: dict[str, Any] = {}


class ErrorResponse(BaseModel):
    error: ErrorBody


class Page(BaseModel, Generic[T]):
    items: list[T]
    total: int
    limit: int
    offset: int


# ---- repositories -----------------------------------------------------------


class RepositoryCreate(BaseModel):
    url: str = Field(min_length=1, max_length=300, description="Public GitHub repository URL")


class IngestRequest(BaseModel):
    force: bool = Field(False, description="Re-run even if this repository was already investigated")
    analysis_only: bool = Field(False, description="Re-run the agents over evidence already stored")


class StageOut(BaseModel):
    key: str
    label: str
    status: Literal["pending", "running", "completed", "failed"]
    detail: str = ""
    started_at: str | None = None
    finished_at: str | None = None


class AgentRunOut(BaseModel):
    agent_name: str
    status: str
    mode: str
    model: str | None = None
    started_at: datetime
    finished_at: datetime | None = None
    error: str | None = None


class RepositoryOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    owner: str
    name: str
    full_name: str
    description: str | None
    repository_url: str
    primary_language: str | None
    default_branch: str | None
    created_at: datetime | None
    last_commit_at: datetime | None
    ingested_at: datetime | None
    status: str
    error: str | None
    github: dict[str, Any] = {}
    stats: dict[str, Any] = {}
    ghost_identity: str | None = None
    ghost_name: str | None = None
    ghost_alias: str | None = None
    already_registered: bool = False


class StatusOut(BaseModel):
    id: uuid.UUID
    status: str
    error: str | None
    stages: list[StageOut]
    warnings: list[str]
    agents: list[AgentRunOut]
    analysis: dict[str, Any] = {}
    started: bool | None = None
    message: str | None = None


# ---- evidence ---------------------------------------------------------------


class EvidenceOut(BaseModel):
    id: uuid.UUID
    key: str
    source_type: str
    title: str
    url: str
    excerpt: str
    occurred_at: datetime | None
    actor: str | None
    relationship: str | None = None
    classification: str | None = None
    note: str | None = None


class ClaimOut(BaseModel):
    id: uuid.UUID
    claim_type: str
    claim_text: str
    classification: str
    status: str
    confidence: float
    reasoning: str
    agent_name: str | None
    contested: bool
    validation: dict[str, Any]
    evidence: list[EvidenceOut]


class EvidenceDetail(EvidenceOut):
    content: str
    metadata: dict[str, Any]
    linked: list[dict[str, Any]]
    claims: list[dict[str, Any]]


# ---- timeline ---------------------------------------------------------------


class EventOut(BaseModel):
    id: uuid.UUID
    event_type: str
    timestamp: datetime
    title: str
    description: str
    source_url: str
    significance: float
    interpretation: str | None
    actor: str | None
    actor_login: str | None
    evidence: EvidenceOut | None


class MilestoneOut(BaseModel):
    id: uuid.UUID
    title: str
    description: str
    interpretation: str | None
    kind: str
    date: datetime | None
    end_date: datetime | None
    confidence: float
    claim: ClaimOut | None


class TimelineOut(Page[EventOut]):
    milestones: list[MilestoneOut]
    activity: list[dict[str, Any]]
    density: list[dict[str, Any]]  # events per month and type: {"month", "event_type", "count"}
    gaps: list[dict[str, Any]]  # computed stretches with no commits (observed inactivity)
    event_types: dict[str, int]
    span: dict[str, datetime | None]


# ---- findings ---------------------------------------------------------------


class DecisionOut(BaseModel):
    id: uuid.UUID
    title: str
    decision_type: str
    problem_context: str
    decision_summary: str
    alternatives: list[dict[str, Any]]
    observed_implementation: str
    outcome: str
    explicit_or_inferred: str
    decided_at: datetime | None
    confidence: float
    claim: ClaimOut | None


class AmbitionOut(BaseModel):
    id: uuid.UUID
    title: str
    description: str
    status: str
    origin: str
    related_code: list[str]
    confidence: float
    claim: ClaimOut | None


class AmbitionsOut(Page[AmbitionOut]):
    summary: str
    by_status: dict[str, int]


class DecisionsOut(Page[DecisionOut]):
    by_type: dict[str, int]


class IdentityAttributeOut(BaseModel):
    key: str
    title: str
    text: str
    classification: str
    status: str
    confidence: float
    claim: ClaimOut | None


class PersonaTraitOut(BaseModel):
    label: str
    explanation: str
    evidence_ids: list[str]
    basis: Literal["documented", "inferred", "interpretation"]


class PersonaFactOut(BaseModel):
    title: str | None
    text: str | None
    evidence_ids: list[str]
    basis: Literal["documented", "inferred", "interpretation"]


class PersonaRevisionOut(BaseModel):
    version: int
    ghost_name: str
    alias: str
    reason: str
    created_at: datetime
    current: bool


class NameCandidateOut(BaseModel):
    name: str
    reason: str


class HumourMaterialOut(BaseModel):
    material: str
    evidence_ids: list[str]


class VoiceLineOut(BaseModel):
    visitor: str
    ghost: str


class VoiceOut(BaseModel):
    """How the persona talks: composed once per persona version and used by every séance turn."""

    speech_rules: list[str]
    sentence_shape: str
    vocabulary: list[str]
    humour_material: list[HumourMaterialOut]
    casual_register: str
    feelings_register: str
    uncertainty_style: str
    never_says: list[str]
    example_lines: list[VoiceLineOut]
    mode: str = "rule"
    model: str | None = None


class PersonaOut(BaseModel):
    """The conversational persona: a creative interpretation of the validated identity."""

    name_candidates: list[NameCandidateOut] = []
    voice: VoiceOut | None = None
    ghost_name: str
    alias: str
    name_meaning: str
    name_rationale: str
    name_evidence_ids: list[str]
    introduction: str
    archetype: str
    temperament: list[PersonaTraitOut]
    communication_style: str
    humour_style: str
    signature_expression: str
    obsessions: list[PersonaTraitOut]
    strengths: list[PersonaTraitOut]
    weaknesses: list[PersonaTraitOut]
    greatest_achievement: PersonaFactOut
    significant_challenge: PersonaFactOut
    surprising_discovery: PersonaFactOut
    turning_point: PersonaFactOut
    unfinished_ambition: PersonaFactOut
    defining_characteristic: PersonaFactOut
    self_introduction: str
    personality_summary: str
    uncertainties: list[str]
    version: int
    mode: str
    model: str | None
    reason: str
    created_at: datetime
    validation_notes: list[str]
    revisions: list[PersonaRevisionOut]


class SeanceCategoryOut(BaseModel):
    key: str
    title: str
    questions: list[str]


class SeancePromptsOut(BaseModel):
    ghost_name: str | None
    categories: list[SeanceCategoryOut]


class PersonaRequest(BaseModel):
    regenerate: bool = False


class GhostOut(BaseModel):
    repository: RepositoryOut
    identity: str
    biography: str
    original_vision: str
    engineering_philosophy: str
    development_personality: str
    legacy_summary: str
    attributes: list[IdentityAttributeOut]
    turning_points: list[dict[str, Any]]
    architecture: dict[str, Any]
    contributors: dict[str, Any]
    chronology_summary: str
    ambitions_summary: str
    analysis: dict[str, Any]
    citations: dict[str, EvidenceOut]
    generated_at: datetime
    persona: PersonaOut | None = None
    # ready | composing | failed: a ghost without a persona is named automatically
    persona_status: Literal["ready", "composing", "failed"] = "ready"
    persona_error: str | None = None


class ContributorOut(BaseModel):
    id: uuid.UUID
    display_name: str
    github_login: str | None
    commit_count: int
    first_activity_at: datetime | None
    last_activity_at: datetime | None
    metadata: dict[str, Any]


# ---- graph ------------------------------------------------------------------


class GraphNode(BaseModel):
    id: str
    kind: Literal["evidence", "decision", "ambition", "milestone", "contributor"]
    type: str
    label: str
    key: str | None = None
    url: str | None = None
    date: datetime | None = None
    end_date: datetime | None = None  # milestones that span a period (phases, silences)
    degree: int = 0
    actor: str | None = None
    weight: float = 0.0  # 0..1 prominence: commit significance, discussion size, share of commits
    classification: str | None = None  # findings only: EXPLICIT | INFERRED | SPECULATIVE
    status: str | None = None  # ambition status, decision explicit/inferred, milestone kind
    summary: str | None = None


class GraphEdge(BaseModel):
    id: str
    source: str
    target: str
    type: str
    origin: Literal["documented", "inferred"]
    basis: str


class GraphOut(BaseModel):
    nodes: list[GraphNode]
    edges: list[GraphEdge]
    totals: dict[str, int]
    truncated: bool


# ---- conversation -------------------------------------------------------------


class ChatContextIn(BaseModel):
    """What the visitor came from: a What If scenario (hypothetical) or the Last Transmission."""

    kind: Literal["scenario", "transmission"]
    id: uuid.UUID | None = None


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=2000)
    conversation_id: uuid.UUID | None = None
    # ask | challenge | story | roast | unfinished - see app.chat.MODES
    mode: Literal["ask", "challenge", "story", "roast", "unfinished"] = "ask"
    context: ChatContextIn | None = None


# ---- the What If Engine ---------------------------------------------------------


class AnchorOut(BaseModel):
    """A real starting point in the repository's history."""

    id: str
    kind: str
    scenario_type: str
    title: str
    date: datetime | None
    summary: str
    keys: list[str]
    alternatives: list[dict[str, str]] = []
    status: str | None = None
    graph: str | None = None
    evidence: list[EvidenceOut] = []


class WhatIfSuggestionOut(BaseModel):
    question: str
    scenario_type: str
    anchor_id: str | None
    context: str | None = None


class ScenarioSummaryOut(BaseModel):
    id: uuid.UUID
    parent_id: uuid.UUID | None
    scenario_type: str
    title: str
    question: str
    anchor_id: str | None
    anchor_title: str | None
    anchor_date: datetime | None
    horizon_months: int
    confidence: str
    stages: int
    stage_titles: list[str] = []
    created_at: datetime


class WhatIfOut(BaseModel):
    anchors: list[AnchorOut]
    suggestions: list[WhatIfSuggestionOut]
    scenarios: list[ScenarioSummaryOut]
    types: dict[str, str]
    llm: bool
    history: dict[str, datetime | None]


class ScenarioRequest(BaseModel):
    question: str = Field(min_length=3, max_length=500)
    scenario_type: str = "custom"
    anchor_id: str | None = None
    horizon_months: int = Field(default=12, ge=3, le=36)
    assumptions: list[str] = Field(default_factory=list, max_length=6)
    parent_id: uuid.UUID | None = None


class ScenarioOut(ScenarioSummaryOut):
    """A scenario in full. `result` is the validated ScenarioOutput (see app.agents.contracts) plus
    `validation_notes`; `evidence` resolves every record it cites."""

    anchor: dict[str, Any]
    assumptions: list[str]
    result: dict[str, Any]
    evidence: list[EvidenceOut]
    mode: str
    model: str | None


class CompareRequest(BaseModel):
    first_id: uuid.UUID
    second_id: uuid.UUID


class ComparisonOut(BaseModel):
    id: uuid.UUID
    first_id: uuid.UUID
    second_id: uuid.UUID
    result: dict[str, Any]
    evidence: list[EvidenceOut]
    model: str | None
    created_at: datetime


# ---- the Last Transmission --------------------------------------------------------


class TransmissionOut(BaseModel):
    """The final observed chapter. `data` holds `period`, `ending`, `last_event`, `final_contributors`,
    `open_work`, `chapters` (each with facts, artifacts and narration) and `final_transmission`."""

    version: int
    mode: str
    model: str | None
    created_at: datetime
    ghost_name: str | None
    data: dict[str, Any]
    evidence: list[EvidenceOut]


class MessageOut(BaseModel):
    id: uuid.UUID
    role: Literal["user", "assistant"]
    content: str
    evidence: list[EvidenceOut]
    metadata: dict[str, Any]
    created_at: datetime


class ChatResponse(BaseModel):
    conversation_id: uuid.UUID
    message: MessageOut


class ConversationOut(BaseModel):
    id: uuid.UUID
    repository_id: uuid.UUID
    messages: list[MessageOut]
