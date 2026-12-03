"""The What If Engine and the Last Transmission.

Both read the investigation already stored for a repository (nothing is re-ingested) and keep
their results, so a scenario or a final chapter can be reopened without being regenerated.
"""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import transmission as last
from app import whatif
from app.api.serializers import evidence_out, get_repository
from app.db import get_db
from app.errors import NotReady
from app.llm import get_llm
from app.models import EvidenceSource, Repository, Scenario
from app.persona import current_persona
from app.schemas import (
    AnchorOut,
    CompareRequest,
    ComparisonOut,
    ErrorResponse,
    EvidenceOut,
    ScenarioOut,
    ScenarioRequest,
    ScenarioSummaryOut,
    TransmissionOut,
    WhatIfOut,
    WhatIfSuggestionOut,
)

router = APIRouter(prefix="/api/repositories", tags=["experiences"])
Db = Annotated[Session, Depends(get_db)]
ERRORS = {code: {"model": ErrorResponse} for code in (404, 409, 422, 503)}


def _ready(db: Session, repository_id: uuid.UUID) -> Repository:
    repo = get_repository(db, repository_id)
    if repo.status != "ready":
        raise NotReady("This repository's history has not been reconstructed yet. Complete the summoning first.")
    return repo


def _evidence(db: Session, repository_id: uuid.UUID, keys: list[str]) -> list[EvidenceOut]:
    if not keys:
        return []
    rows = {e.external_id: e for e in db.execute(select(EvidenceSource).where(
        EvidenceSource.repository_id == repository_id, EvidenceSource.external_id.in_(keys))).scalars()}
    return [evidence_out(rows[k]) for k in keys if k in rows]


def _date(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        return value
    if isinstance(value, str) and value:
        try:
            return datetime.fromisoformat(value)
        except ValueError:
            return None
    return None


def _summary(row: Scenario) -> dict[str, Any]:
    anchor = row.anchor or {}
    return {
        "id": row.id, "parent_id": row.parent_id, "scenario_type": row.scenario_type, "title": row.title,
        "question": row.question, "anchor_id": anchor.get("id"), "anchor_title": anchor.get("title"),
        "anchor_date": _date(anchor.get("date")), "horizon_months": row.horizon_months,
        "confidence": (row.result or {}).get("confidence", "low"), "stages": len((row.result or {}).get("stages", [])),
        "stage_titles": [st.get("title", "") for st in (row.result or {}).get("stages", [])],
        "created_at": row.created_at,
    }


def _scenario_out(db: Session, row: Scenario) -> ScenarioOut:
    return ScenarioOut(**_summary(row), anchor=row.anchor or {}, assumptions=row.assumptions or [], result=row.result or {},
                       evidence=_evidence(db, row.repository_id, whatif.cited_keys(row)), mode=row.mode, model=row.model)


# ------------------------------------------------------------------- What If


@router.get("/{repository_id}/whatif", response_model=WhatIfOut, responses=ERRORS)
def whatif_overview(repository_id: uuid.UUID, db: Db) -> WhatIfOut:
    """Starting points from the real history, repository-specific suggestions, and saved scenarios."""
    repo = _ready(db, repository_id)
    points = whatif.anchors(db, repo)
    persona = current_persona(db, repo.id)
    records = {e.key: e for e in _evidence(db, repo.id, list(dict.fromkeys(k for p in points for k in p["keys"])))}
    return WhatIfOut(
        anchors=[AnchorOut(**p, evidence=[records[k] for k in p["keys"] if k in records]) for p in points],
        suggestions=[WhatIfSuggestionOut(**s) for s in whatif.suggestions(repo, points, persona.ghost_name if persona else None)],
        scenarios=[ScenarioSummaryOut(**_summary(s)) for s in whatif.list_scenarios(db, repo.id)],
        types=whatif.SCENARIO_TYPES,
        llm=get_llm() is not None,
        history={"created": repo.created_at, "last_commit": repo.last_commit_at},
    )


@router.post("/{repository_id}/whatif/scenarios", response_model=ScenarioOut, status_code=status.HTTP_201_CREATED, responses=ERRORS)
def create_scenario(repository_id: uuid.UUID, body: ScenarioRequest, db: Db) -> ScenarioOut:
    """Simulate an alternative future from a real starting point (or a parent scenario, to branch it)."""
    repo = _ready(db, repository_id)
    row = whatif.create_scenario(db, repo, question=body.question, scenario_type=body.scenario_type, anchor_id=body.anchor_id,
                                 horizon_months=body.horizon_months, assumptions=body.assumptions, parent_id=body.parent_id)
    return _scenario_out(db, row)


@router.get("/{repository_id}/whatif/scenarios/{scenario_id}", response_model=ScenarioOut, responses=ERRORS)
def get_scenario(repository_id: uuid.UUID, scenario_id: uuid.UUID, db: Db) -> ScenarioOut:
    repo = get_repository(db, repository_id)
    return _scenario_out(db, whatif.get_scenario(db, repo.id, scenario_id))


@router.post("/{repository_id}/whatif/compare", response_model=ComparisonOut, responses=ERRORS)
def compare_scenarios(repository_id: uuid.UUID, body: CompareRequest, db: Db) -> ComparisonOut:
    """Compare two saved futures along engineering dimensions (kept, so it is computed once)."""
    repo = _ready(db, repository_id)
    row = whatif.compare(db, repo, body.first_id, body.second_id)
    keys = list(dict.fromkeys(k for r in (row.result or {}).get("rows", []) for k in r.get("evidence_ids", [])))
    return ComparisonOut(id=row.id, first_id=row.first_id, second_id=row.second_id, result=row.result or {},
                         evidence=_evidence(db, repo.id, keys), model=row.model, created_at=row.created_at)


# ------------------------------------------------------------------- the Last Transmission


def _transmission_out(db: Session, repo: Repository, row: Any) -> TransmissionOut:
    persona = current_persona(db, repo.id)
    return TransmissionOut(version=row.version, mode=row.mode, model=row.model, created_at=row.created_at,
                           ghost_name=persona.ghost_name if persona else None, data=row.data,
                           evidence=_evidence(db, repo.id, last.all_keys(row.data)))


@router.get("/{repository_id}/transmission", response_model=TransmissionOut, responses=ERRORS)
def get_transmission(repository_id: uuid.UUID, db: Db) -> TransmissionOut:
    """The final observed chapter: built on first visit (and after re-analysis), then kept."""
    repo = _ready(db, repository_id)
    return _transmission_out(db, repo, last.ensure(db, repo))


@router.post("/{repository_id}/transmission/rebuild", response_model=TransmissionOut, responses=ERRORS)
def rebuild_transmission(repository_id: uuid.UUID, db: Db) -> TransmissionOut:
    """Reconstruct and re-narrate the final chapter as a new version (earlier versions are kept)."""
    repo = _ready(db, repository_id)
    return _transmission_out(db, repo, last.build(db, repo))
