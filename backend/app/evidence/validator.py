"""Evidence validation: the gate every AI-generated claim passes through.

Two kinds of checking, kept visibly separate in the output:

* **Deterministic verification** - citation keys resolve to stored evidence for
  this repository, classification rules hold, schema integrity. This decides
  `status`.
* **Semantic support** - a similarity score between the claim and what it cites.
  It is a heuristic signal only: reported, never used to mark a claim verified.

Rules (spec section 10):
1. EXPLICIT claims need direct source evidence.
2. INFERRED claims need supporting evidence and a stated reasoning.
3. SPECULATIVE claims are never presented as fact (status `speculative`).
4. Contradicting evidence is preserved, and marks the claim `contested`.
5. Claims without adequate evidence are `unverified`.
6. Every citation must resolve to an actual source; unresolved ones are dropped.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from typing import Any, Callable

CLASSIFICATIONS = ("EXPLICIT", "INFERRED", "SPECULATIVE")
SUPPORT_RELATIONS = ("supports", "discussed_in", "implements", "proposes")
CONTRADICTS = "contradicts"

Similarity = Callable[[str, list[str]], float]


@dataclass
class ClaimDraft:
    claim_type: str
    claim_text: str
    classification: str
    confidence: float
    evidence: dict[str, list[str]] = field(default_factory=dict)  # relation -> citation keys
    reasoning: str = ""
    agent_name: str | None = None
    subject_type: str | None = None
    subject_ref: Any = None  # opaque handle the caller uses to attach the claim
    attribute_key: str | None = None


@dataclass
class ValidatedClaim:
    draft: ClaimDraft
    classification: str
    confidence: float
    status: str  # verified | unverified | speculative
    links: list[tuple[uuid.UUID, str]]  # (evidence id, relation)
    validation: dict[str, Any]

    @property
    def contested(self) -> bool:
        return any(rel == CONTRADICTS for _, rel in self.links)


class EvidenceValidator:
    """Stateless apart from the evidence index it validates against."""

    def __init__(
        self,
        evidence_ids: dict[str, uuid.UUID],
        *,
        allowed_keys: set[str] | None = None,
        evidence_text: Callable[[str], str] | None = None,
        similarity: Similarity | None = None,
    ):
        self._ids = evidence_ids
        self._allowed = allowed_keys
        self._text = evidence_text
        self._similarity = similarity

    def resolve(self, key: str) -> uuid.UUID | None:
        key = (key or "").strip().strip("[]`")
        if self._allowed is not None and key not in self._allowed:
            return None
        return self._ids.get(key)

    def validate(self, draft: ClaimDraft) -> ValidatedClaim:
        issues: list[str] = []
        dropped: list[str] = []
        links: list[tuple[uuid.UUID, str]] = []
        seen: set[tuple[uuid.UUID, str]] = set()
        supporting_keys: list[str] = []

        for relation, keys in draft.evidence.items():
            for key in keys or []:
                eid = self.resolve(key)
                if eid is None:
                    dropped.append(key)
                    continue
                if (eid, relation) not in seen:
                    seen.add((eid, relation))
                    links.append((eid, relation))
                    if relation != CONTRADICTS:
                        supporting_keys.append(key.strip().strip("[]`"))
        if dropped:
            issues.append("unresolved_citations")

        classification = (draft.classification or "").upper()
        if classification not in CLASSIFICATIONS:
            issues.append("invalid_classification")
            classification = "SPECULATIVE"
        confidence = draft.confidence if isinstance(draft.confidence, (int, float)) else 0.0
        if not 0.0 <= confidence <= 1.0:
            issues.append("confidence_out_of_range")
            confidence = min(1.0, max(0.0, confidence))

        supports = len(supporting_keys)
        contradictions = sum(1 for _, rel in links if rel == CONTRADICTS)
        text = (draft.claim_text or "").strip()

        if not text:
            issues.append("empty_claim")
            status = "unverified"
        elif classification == "SPECULATIVE":
            status = "speculative"
            confidence = min(confidence, 0.5)
        elif classification == "EXPLICIT":
            status = "verified" if supports >= 1 else "unverified"
            if supports == 0:
                issues.append("explicit_claim_without_source")
        else:  # INFERRED
            if supports == 0:
                status = "unverified"
                issues.append("inferred_claim_without_support")
            elif not (draft.reasoning or "").strip():
                status = "unverified"
                issues.append("inferred_claim_without_reasoning")
            else:
                status = "verified"
        if status == "unverified":
            confidence = min(confidence, 0.3)
        if contradictions:
            issues.append("contested")

        validation: dict[str, Any] = {
            "deterministic": {
                "citations_resolved": len(links),
                "citations_dropped": dropped,
                "supporting": supports,
                "contradicting": contradictions,
                "issues": issues,
            }
        }
        if self._similarity and self._text and supporting_keys and text:
            score = self._similarity(text, [self._text(k) for k in supporting_keys[:6]])
            validation["semantic"] = {
                "method": "embedding-similarity (heuristic, not verification)",
                "score": round(float(score), 3),
                "weak": score < 0.08,
            }
        return ValidatedClaim(
            draft=draft,
            classification=classification,
            confidence=round(confidence, 3),
            status=status,
            links=links,
            validation=validation,
        )

    def validate_all(self, drafts: list[ClaimDraft]) -> list[ValidatedClaim]:
        return [self.validate(d) for d in drafts]
