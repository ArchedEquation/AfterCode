"""Persists validated findings: milestones, decisions, ambitions, the ghost
profile, and one `analysis_claims` row (with `claim_evidence` links) per claim.

Each finding travels with its claim (`draft.subject_ref`), so nothing here
depends on object identity between graph nodes.
"""

from __future__ import annotations

import re
import uuid
from datetime import datetime, timezone
from typing import Any, Callable

from sqlalchemy import select

from app.agents.contracts import (
    IDENTITY_TITLES,
    AmbitionOutput,
    ArchitectOutput,
    ContributorOutput,
    HistorianOutput,
    NarrativeOutput,
)
from app.db import session_scope
from app.evidence.retrieval import index_claims
from app.evidence.validator import ValidatedClaim
from app.llm.base import LLMClient
from app.llm.embeddings import Embedder
from app.models import (
    Ambition,
    AnalysisClaim,
    ClaimEvidence,
    Decision,
    GhostProfile,
    HistoricalEvent,
    Milestone,
)

_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def parse_date(value: str | None) -> datetime | None:
    if not value or not _DATE.match(value.strip()):
        return None
    try:
        return datetime.strptime(value.strip(), "%Y-%m-%d").replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def persist_findings(
    repo_id: uuid.UUID,
    outputs: dict[str, Any],
    claims: list[ValidatedClaim],
    *,
    results: dict[str, Any],
    conflicts: list[dict[str, Any]],
    llm: LLMClient | None,
    embedder: Embedder,
) -> dict[str, Any]:
    counts = {"milestones": 0, "decisions": 0, "ambitions": 0, "claims": 0}

    # A finding is stored only if at least one of its citations resolved to real evidence.
    usable = [c for c in claims if c.links and c.draft.claim_text]
    excluded = len(claims) - len(usable)

    def of(subject_type: str, attribute: str | None = None) -> list[ValidatedClaim]:
        return [
            c for c in usable
            if c.draft.subject_type == subject_type
            and (attribute is None or c.draft.attribute_key == attribute)
        ]

    with session_scope() as session:

        def store_claim(c: ValidatedClaim, subject_id: uuid.UUID | None) -> uuid.UUID:
            claim = AnalysisClaim(
                repository_id=repo_id, claim_type=c.draft.claim_type, claim_text=c.draft.claim_text,
                classification=c.classification, confidence=c.confidence, status=c.status,
                reasoning=c.draft.reasoning or "", agent_name=c.draft.agent_name,
                subject_type=c.draft.subject_type, subject_id=subject_id,
                attribute_key=c.draft.attribute_key, validation=c.validation,
            )
            session.add(claim)
            session.flush()
            session.add_all(
                ClaimEvidence(claim_id=claim.id, evidence_id=eid, relationship_type=rel)
                for eid, rel in c.links
            )
            counts["claims"] += 1
            return claim.id

        for c in of("milestone"):
            m = c.draft.subject_ref
            row = Milestone(
                repository_id=repo_id, title=m.title, description=m.description,
                interpretation=m.interpretation, kind=m.kind, milestone_date=parse_date(m.date),
                end_date=parse_date(m.end_date), confidence=c.confidence,
            )
            session.add(row)
            session.flush()
            store_claim(c, row.id)
            counts["milestones"] += 1
            if m.interpretation:
                event = session.execute(
                    select(HistoricalEvent)
                    .where(HistoricalEvent.repository_id == repo_id,
                           HistoricalEvent.evidence_id == c.links[0][0])
                    .limit(1)
                ).scalar_one_or_none()
                if event is not None:
                    event.interpretation = m.interpretation

        for c in of("decision"):
            d = c.draft.subject_ref
            row = Decision(
                repository_id=repo_id, title=d.title, problem_context=d.problem_context,
                decision_summary=d.decision_summary,
                alternatives=[a.model_dump() for a in d.alternatives],
                observed_implementation=d.observed_implementation, outcome=d.known_outcome,
                decision_type=d.decision_type, explicit_or_inferred=d.explicit_or_inferred,
                decided_at=parse_date(d.decided_on), confidence=c.confidence,
            )
            session.add(row)
            session.flush()
            store_claim(c, row.id)
            counts["decisions"] += 1

        for c in of("ambition"):
            a = c.draft.subject_ref
            row = Ambition(
                repository_id=repo_id, title=a.title, description=a.description, status=a.status,
                origin=a.origin, related_code=a.related_code_paths[:20], confidence=c.confidence,
            )
            session.add(row)
            session.flush()
            store_claim(c, row.id)
            counts["ambitions"] += 1

        def store_group(
            group: list[ValidatedClaim], render: Callable[[Any], dict[str, Any]]
        ) -> list[dict[str, Any]]:
            return [
                {
                    **render(c.draft.subject_ref),
                    "claim_id": str(store_claim(c, None)),
                    "classification": c.classification,
                    "status": c.status,
                    "confidence": c.confidence,
                }
                for c in group
            ]

        def obs(o: Any) -> dict[str, Any]:
            return {"title": o.title, "description": o.description, "date": getattr(o, "date", None)}

        arch: ArchitectOutput | None = outputs.get("architect")
        architecture: dict[str, Any] = {}
        if arch:
            architecture = {
                "summary": arch.summary,
                "patterns": store_group(of("architecture", "pattern"), obs),
                "evolution": store_group(of("architecture", "evolution"), obs),
                "coupling": store_group(of("architecture", "coupling"), obs),
                "modules": store_group(
                    of("architecture", "module"),
                    lambda m: {"path": m.path, "responsibility": m.responsibility},
                ),
            }
        con: ContributorOutput | None = outputs.get("contributor_analyst")
        contributors: dict[str, Any] = {}
        if con:
            contributors = {
                "summary": con.summary,
                "contributors": store_group(
                    of("contributor", "contributor"),
                    lambda x: {
                        "contributor": x.contributor, "role_summary": x.role_summary,
                        "focus_areas": x.focus_areas, "active_from": x.active_from,
                        "active_to": x.active_to,
                    },
                ),
                "collaboration_patterns": store_group(of("contributor", "collaboration"), obs),
                "activity_shifts": store_group(of("contributor", "activity_shift"), obs),
                "concentration": store_group(of("contributor", "concentration"), obs),
            }

        narrative: NarrativeOutput | None = outputs.get("narrative_curator")
        hist: HistorianOutput | None = outputs.get("historian")
        amb: AmbitionOutput | None = outputs.get("ambition_detector")
        modes = {r.get("mode") for r in results.values()}
        analysis = {
            "mode": "llm" if modes == {"llm"} else ("deterministic" if modes <= {"deterministic"} else "mixed"),
            "provider": llm.provider if llm else None,
            "model": llm.model if llm else None,
            "agents": {n: {"mode": r.get("mode"), "error": r.get("error")} for n, r in results.items()},
            "conflicts": conflicts,
            "excluded_findings": excluded,
        }
        ghost = GhostProfile(repository_id=repo_id)
        session.add(ghost)
        session.flush()
        attributes: list[dict[str, Any]] = []
        texts: dict[str, str] = {}
        for c in of("ghost"):
            attr = c.draft.subject_ref
            if attr.key in texts:
                continue
            claim_id = store_claim(c, ghost.id)
            texts[attr.key] = attr.text
            attributes.append({
                "key": attr.key, "title": IDENTITY_TITLES.get(attr.key, attr.key), "text": attr.text,
                "claim_id": str(claim_id), "classification": c.classification, "status": c.status,
                "confidence": c.confidence,
            })
        if narrative:
            ghost.identity = narrative.identity.strip()
            ghost.biography = narrative.biography
            ghost.development_personality = narrative.development_personality.strip()
        ghost.original_vision = texts.get("original_purpose", "")
        ghost.engineering_philosophy = texts.get("development_philosophy", "")
        ghost.legacy_summary = texts.get("legacy_and_impact", "")
        ghost.personality_metadata = {
            "attributes": attributes,
            "turning_points": [tp.model_dump() for tp in narrative.turning_points] if narrative else [],
            "architecture": architecture,
            "contributors": contributors,
            "chronology_summary": hist.chronology_summary if hist else "",
            "ambitions_summary": amb.summary if amb else "",
            "analysis": analysis,
        }
        session.flush()
        index_claims(session, repo_id, embedder)

    return {**counts, "excluded_findings": excluded, "conflicts": len(conflicts), "analysis": analysis}
