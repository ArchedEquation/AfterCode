"""Structured output contracts for every agent.

These Pydantic models are used three ways: as the LLM's structured-output
schema, as the return type of each agent's deterministic path, and as the
validation layer in the orchestrator. Every finding cites evidence by citation
key; keys are resolved (or dropped) by the evidence validator afterwards.

Schema notes: no numeric/string constraints and no free-form dicts, so the
models stay compatible with strict structured-output modes. Ranges are
clamped by validators instead.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, field_validator

Classification = Literal["EXPLICIT", "INFERRED", "SPECULATIVE"]


class _Scored(BaseModel):
    classification: Classification
    confidence: float

    @field_validator("confidence", mode="before")
    @classmethod
    def _clamp(cls, value: object) -> float:
        try:
            return max(0.0, min(1.0, float(value)))  # type: ignore[arg-type]
        except (TypeError, ValueError):
            return 0.0


class Observation(_Scored):
    title: str
    description: str
    evidence_ids: list[str]
    contradicting_evidence_ids: list[str]
    reasoning: str


class DatedObservation(Observation):
    date: str | None


# --- Historian -----------------------------------------------------------

MilestoneKind = Literal[
    "origin", "release", "turning_point", "phase", "inactivity", "milestone", "last_activity"
]


class MilestoneFinding(_Scored):
    title: str
    date: str
    end_date: str | None
    kind: MilestoneKind
    description: str
    interpretation: str | None
    evidence_ids: list[str]
    contradicting_evidence_ids: list[str]
    reasoning: str


class HistorianOutput(BaseModel):
    chronology_summary: str
    milestones: list[MilestoneFinding]


# --- Architect -----------------------------------------------------------


class ModuleFinding(_Scored):
    path: str
    responsibility: str
    evidence_ids: list[str]
    reasoning: str


class ArchitectOutput(BaseModel):
    summary: str
    patterns: list[Observation]
    modules: list[ModuleFinding]
    evolution: list[DatedObservation]
    coupling: list[Observation]


# --- Decision Archaeologist ----------------------------------------------

DecisionType = Literal[
    "architecture", "dependency", "performance", "security", "api_design", "infrastructure",
    "rejected_alternative", "other",
]


class Alternative(BaseModel):
    name: str
    description: str
    status: Literal["chosen", "rejected", "discussed"]


class DecisionFinding(BaseModel):
    title: str
    decision_type: DecisionType
    problem_context: str
    decision_summary: str
    alternatives: list[Alternative]
    observed_implementation: str
    known_outcome: str
    explicit_or_inferred: Literal["explicit", "inferred"]
    decided_on: str | None
    confidence: float
    discussion_evidence_ids: list[str]
    implementation_evidence_ids: list[str]
    contradicting_evidence_ids: list[str]
    reasoning: str

    @field_validator("confidence", mode="before")
    @classmethod
    def _clamp(cls, value: object) -> float:
        try:
            return max(0.0, min(1.0, float(value)))  # type: ignore[arg-type]
        except (TypeError, ValueError):
            return 0.0


class DecisionOutput(BaseModel):
    decisions: list[DecisionFinding]


# --- Contributor Analyst ---------------------------------------------------


class ContributorFinding(_Scored):
    contributor: str
    role_summary: str
    focus_areas: list[str]
    active_from: str | None
    active_to: str | None
    evidence_ids: list[str]
    reasoning: str


class ContributorOutput(BaseModel):
    summary: str
    contributors: list[ContributorFinding]
    collaboration_patterns: list[Observation]
    activity_shifts: list[Observation]
    concentration: list[Observation]


# --- Ambition Detector -------------------------------------------------------

AmbitionStatus = Literal[
    "proposed", "planned", "in_progress", "partially_implemented", "completed", "unverified"
]
AmbitionOrigin = Literal[
    "readme_roadmap", "documentation", "todo_comment", "issue", "unmerged_pull_request",
    "milestone", "partial_implementation",
]


class AmbitionFinding(_Scored):
    title: str
    description: str
    status: AmbitionStatus
    origin: AmbitionOrigin
    source_evidence_ids: list[str]
    implementation_evidence_ids: list[str]
    contradicting_evidence_ids: list[str]
    related_code_paths: list[str]
    reasoning: str


class AmbitionOutput(BaseModel):
    summary: str
    ambitions: list[AmbitionFinding]


# --- Narrative Curator -------------------------------------------------------

IdentityKey = Literal[
    "original_purpose", "development_philosophy", "architectural_characteristics",
    "development_history", "technical_strengths", "historical_challenges",
    "contributor_relationships", "unfinished_ambitions", "legacy_and_impact",
]
IDENTITY_TITLES: dict[str, str] = {
    "original_purpose": "Original purpose",
    "development_philosophy": "Development philosophy",
    "architectural_characteristics": "Architectural characteristics",
    "development_history": "Development history",
    "technical_strengths": "Technical strengths",
    "historical_challenges": "Historical challenges",
    "contributor_relationships": "Contributor relationships",
    "unfinished_ambitions": "Unfinished ambitions",
    "legacy_and_impact": "Legacy and impact",
}


class IdentityAttribute(_Scored):
    key: IdentityKey
    text: str
    evidence_ids: list[str]
    reasoning: str


class TurningPoint(BaseModel):
    title: str
    date: str | None
    description: str
    evidence_ids: list[str]


class NarrativeOutput(BaseModel):
    identity: str
    biography: str
    development_personality: str
    attributes: list[IdentityAttribute]
    turning_points: list[TurningPoint]


# --- Séance ------------------------------------------------------------------


class ChatCitation(BaseModel):
    key: str
    classification: Classification
    note: str


class ChatAnswer(BaseModel):
    answer: str
    citations: list[ChatCitation]
    uncertainty: str | None
    grounded: bool
    # "conversational": in-character talk that states no history (needs no records);
    # "factual": states history, so every fact needs a citation. Optional for older callers.
    kind: Literal["conversational", "factual"] = "factual"


# --- Persona (the conversational layer) ----------------------------------------
#
# The persona is a creative interpretation of the validated historical identity. It controls
# name, tone and voice; it never adds facts. Every trait carries its basis:
#   documented     - a cited record states the characteristic directly
#   inferred       - it follows from several cited records
#   interpretation - a creative reading of the record (shown as such, never as fact)

TraitBasis = Literal["documented", "inferred", "interpretation"]


class PersonaTrait(BaseModel):
    label: str
    explanation: str
    evidence_ids: list[str]
    basis: TraitBasis


class PersonaFact(BaseModel):
    """A defining fact about the project. `text` is null when the record cannot support one."""

    title: str | None
    text: str | None
    evidence_ids: list[str]
    basis: TraitBasis


class NameCandidate(BaseModel):
    name: str
    reason: str


class PersonaOutput(BaseModel):
    # proposed before choosing, from different angles; optional so earlier personas still load
    name_candidates: list[NameCandidate] = []
    ghost_name: str
    alias: str
    name_meaning: str
    name_rationale: str
    name_evidence_ids: list[str]
    introduction: str
    archetype: str
    temperament: list[PersonaTrait]
    communication_style: str
    humour_style: str
    signature_expression: str
    obsessions: list[PersonaTrait]
    strengths: list[PersonaTrait]
    weaknesses: list[PersonaTrait]
    greatest_achievement: PersonaFact
    significant_challenge: PersonaFact
    surprising_discovery: PersonaFact
    turning_point: PersonaFact
    unfinished_ambition: PersonaFact
    defining_characteristic: PersonaFact
    self_introduction: str
    personality_summary: str
    uncertainties: list[str]


# --- Voice brief (how the persona talks) ---------------------------------------
#
# Composed once per persona version and stored with it (profile["voice"]), so the séance never
# regenerates the character per message. It turns the persona's descriptive fields into
# instructions a conversation can follow, plus material from the repository's own records.


class VoiceLine(BaseModel):
    visitor: str
    ghost: str


class HumourMaterial(BaseModel):
    material: str
    evidence_ids: list[str]


class VoiceBrief(BaseModel):
    speech_rules: list[str]
    sentence_shape: str
    vocabulary: list[str]
    humour_material: list[HumourMaterial]
    casual_register: str
    feelings_register: str
    uncertainty_style: str
    never_says: list[str]
    example_lines: list[VoiceLine]


# --- What If Engine (counterfactual scenarios) ------------------------------------
#
# A scenario keeps four kinds of statement apart, and the UI shows which is which:
#   fact        - established by a cited repository record (historical_basis, kind "fact")
#   inference   - a reasonable reading of cited records (historical_basis, kind "inference")
#   assumption  - a condition introduced to explore the alternative (assumptions)
#   hypothetical - a possible outcome that never happened (stages, benefits, risks, narration)
# Confidence is a word (low | moderate | high) with a reason, never a fabricated number.

Confidence = Literal["low", "moderate", "high"]


class BasisItem(BaseModel):
    statement: str
    evidence_ids: list[str]
    kind: Literal["fact", "inference"]


class ScenarioComponent(BaseModel):
    name: str
    status: Literal["existing", "new"]


class ScenarioStage(BaseModel):
    title: str
    horizon: str
    summary: str
    changes: list[str]
    components: list[ScenarioComponent]
    dependencies: list[str]
    grounded_in: list[str]
    confidence: Confidence


class Assessment(BaseModel):
    text: str
    confidence: Confidence


class BranchPoint(BaseModel):
    title: str
    question: str


class ScenarioOutput(BaseModel):
    title: str
    premise: str
    historical_basis: list[BasisItem]
    assumptions: list[str]
    stages: list[ScenarioStage]
    benefits: list[Assessment]
    tradeoffs: list[str]
    risks: list[Assessment]
    branch_points: list[BranchPoint]
    confidence: Confidence
    confidence_reason: str
    evidence_gaps: list[str]
    narration: str
    ghost_view: str


class ComparisonRow(BaseModel):
    dimension: str
    first: str
    second: str
    leans: Literal["first", "second", "even", "unclear"]
    evidence_ids: list[str]


class ComparisonOutput(BaseModel):
    summary: str
    rows: list[ComparisonRow]
    insufficient_evidence: list[str]
    ghost_take: str


# --- The Last Transmission (the final observed chapter) -----------------------------
#
# The chapters, their records and the final period are chosen deterministically from stored data;
# the model only narrates them, in the ghost's voice, citing those records.


class ChapterNarration(BaseModel):
    key: str
    narration: str


class TransmissionNarration(BaseModel):
    chapters: list[ChapterNarration]
    unanswered: list[str]
    final_transmission: str
