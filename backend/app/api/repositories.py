"""Repository endpoints: registration, ingestion, status and the archaeology views."""

from __future__ import annotations

import uuid
from collections import Counter
from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy import func, or_, select, update
from sqlalchemy.orm import Session

from app.api.serializers import (
    claims_by_id,
    claims_by_subject,
    evidence_out,
    excerpt,
    get_repository,
    repository_out,
)
from app.chat import answer_question, seance_prompts
from app.chat import suggested_questions as suggestions_for
from app.config import get_settings
from app.db import get_db
from app.errors import Conflict, NotFound, NotReady
from app.github.client import GitHubClient
from app.github.url import parse_repository_url
from app.ingestion.pipeline import ACTIVE_STATUSES, initial_progress
from app.llm import analysis_mode, get_llm
from app.models import (
    AgentRun,
    Ambition,
    AnalysisClaim,
    ClaimEvidence,
    Contributor,
    Decision,
    EvidenceSource,
    GhostProfile,
    HistoricalEvent,
    Milestone,
    Relationship,
    Repository,
)
from app.persona import (
    compose_in_background,
    current_persona,
    ensure_persona,
    needs_voice,
    persona_keys,
    persona_payload,
    persona_status,
    regenerate_persona,
)
from app.report import build_report
from app.schemas import (
    AgentRunOut,
    AmbitionOut,
    AmbitionsOut,
    ChatRequest,
    ChatResponse,
    ContributorOut,
    DecisionOut,
    DecisionsOut,
    ErrorResponse,
    EventOut,
    EvidenceDetail,
    GhostOut,
    GraphEdge,
    GraphNode,
    GraphOut,
    IdentityAttributeOut,
    IngestRequest,
    MessageOut,
    MilestoneOut,
    PersonaOut,
    PersonaRequest,
    RepositoryCreate,
    RepositoryOut,
    SeancePromptsOut,
    StageOut,
    StatusOut,
    TimelineOut,
)
from app.tasks import enqueue_investigation

router = APIRouter(prefix="/api/repositories", tags=["repositories"])

Db = Annotated[Session, Depends(get_db)]
Limit = Annotated[int, Query(ge=1, le=200)]
Offset = Annotated[int, Query(ge=0)]
ERRORS = {code: {"model": ErrorResponse} for code in (404, 409, 422, 429, 502)}

_CLAIM_EDGE = {
    "supports": "REFERENCES",
    "discussed_in": "DISCUSSED_IN",
    "implements": "IMPLEMENTS",
    "proposes": "PROPOSES",
    "contradicts": "CONTRADICTS",
}


def _require_ready(repo: Repository) -> None:
    if repo.status != "ready":
        raise NotReady(
            "The investigation of this repository has not completed.", details={"status": repo.status}
        )


@router.post("", response_model=RepositoryOut, status_code=status.HTTP_201_CREATED, responses=ERRORS)
def register_repository(body: RepositoryCreate, response: Response, db: Db) -> RepositoryOut:
    """Validate a public GitHub repository and register it. Idempotent per repository."""
    ref = parse_repository_url(body.url)
    with GitHubClient(get_settings()) as gh:
        meta = gh.get_repository(ref)
    existing = db.execute(select(Repository).where(Repository.github_id == meta["id"])).scalar_one_or_none()
    if existing is not None:
        response.status_code = status.HTTP_200_OK
        return repository_out(db, existing, already_registered=True)
    from app.ingestion.normalize import parse_time
    from app.ingestion.pipeline import github_summary

    repo = Repository(
        github_id=meta["id"], owner=meta["owner"]["login"], name=meta["name"],
        description=meta.get("description"), repository_url=meta["html_url"],
        primary_language=meta.get("language"), default_branch=meta.get("default_branch"),
        created_at=parse_time(meta.get("created_at")), status="registered",
        progress=initial_progress(), meta={"github": github_summary(meta)},
    )
    db.add(repo)
    db.flush()
    return repository_out(db, repo)


@router.get("", response_model=list[RepositoryOut])
def list_repositories(db: Db, limit: Limit = 50) -> list[RepositoryOut]:
    rows = db.execute(select(Repository).order_by(Repository.registered_at.desc()).limit(limit)).scalars()
    return [repository_out(db, r) for r in rows]


@router.get("/{repository_id}", response_model=RepositoryOut, responses=ERRORS)
def repository_details(repository_id: uuid.UUID, db: Db) -> RepositoryOut:
    return repository_out(db, get_repository(db, repository_id))


def _status(db: Session, repo: Repository, **extra: Any) -> StatusOut:
    progress = repo.progress or initial_progress()
    runs = db.execute(
        select(AgentRun).where(AgentRun.repository_id == repo.id).order_by(AgentRun.started_at)
    ).scalars()
    return StatusOut(
        id=repo.id, status=repo.status, error=repo.error,
        stages=[StageOut(**s) for s in progress.get("stages", [])],
        warnings=progress.get("warnings", []),
        agents=[AgentRunOut.model_validate(r, from_attributes=True) for r in runs],
        analysis=(repo.meta or {}).get("analysis") or analysis_mode(),
        **extra,
    )


@router.post("/{repository_id}/ingest", response_model=StatusOut, status_code=status.HTTP_202_ACCEPTED,
             responses=ERRORS)
def start_ingestion(repository_id: uuid.UUID, response: Response, db: Db,
                    body: IngestRequest | None = None) -> StatusOut:
    """Start the investigation in the background. Duplicate runs are refused."""
    body = body or IngestRequest()
    repo = get_repository(db, repository_id)
    if repo.status in ACTIVE_STATUSES:
        raise Conflict("An investigation of this repository is already in progress.",
                       details={"status": repo.status})
    if repo.status == "ready" and not (body.force or body.analysis_only):
        response.status_code = status.HTTP_200_OK
        return _status(db, repo, started=False,
                       message="This repository has already been investigated. Pass force=true to re-run.")
    if body.analysis_only and repo.ingested_at is None:
        raise NotReady("There is no stored evidence to re-analyse yet; run a full investigation first.")

    # Compare-and-set so two simultaneous requests cannot both start a run.
    claimed = db.execute(
        update(Repository)
        .where(Repository.id == repository_id, Repository.status.not_in(ACTIVE_STATUSES))
        .values(status="queued", error=None, progress=initial_progress())
    )
    if claimed.rowcount != 1:
        raise Conflict("An investigation of this repository is already in progress.")
    db.commit()
    enqueue_investigation(repository_id, analysis_only=body.analysis_only)
    db.refresh(repo)
    return _status(db, repo, started=True, message="The summoning has begun.")


@router.get("/{repository_id}/status", response_model=StatusOut, responses=ERRORS)
def processing_status(repository_id: uuid.UUID, db: Db) -> StatusOut:
    return _status(db, get_repository(db, repository_id))


@router.get("/{repository_id}/timeline", response_model=TimelineOut, responses=ERRORS)
def timeline(
    repository_id: uuid.UUID, db: Db, limit: Limit = 50, offset: Offset = 0,
    event_type: Annotated[list[str] | None, Query()] = None,
    min_significance: Annotated[float, Query(ge=0, le=1)] = 0.0,
    order: Annotated[str, Query(pattern="^(asc|desc)$")] = "asc",
    q: Annotated[str | None, Query(max_length=120)] = None,
    start: Annotated[datetime | None, Query(description="only events at or after this time")] = None,
    end: Annotated[datetime | None, Query(description="only events before this time")] = None,
    contributor_id: Annotated[uuid.UUID | None, Query()] = None,
) -> TimelineOut:
    """Chronological events (paginated, filterable) plus milestones, activity and density."""
    repo = get_repository(db, repository_id)
    base = select(HistoricalEvent).where(HistoricalEvent.repository_id == repo.id)
    if start:
        base = base.where(HistoricalEvent.event_timestamp >= start)
    if end:
        base = base.where(HistoricalEvent.event_timestamp < end)
    if contributor_id:
        base = base.where(HistoricalEvent.actor_id == contributor_id)
    if event_type:
        base = base.where(HistoricalEvent.event_type.in_(event_type))
    if min_significance > 0:
        base = base.where(HistoricalEvent.significance >= min_significance)
    if q:
        like = f"%{q.strip()}%"
        base = base.where(or_(HistoricalEvent.title.ilike(like), HistoricalEvent.description.ilike(like)))
    total = db.execute(select(func.count()).select_from(base.subquery())).scalar_one()
    ordering = HistoricalEvent.event_timestamp.asc() if order == "asc" else HistoricalEvent.event_timestamp.desc()
    rows = db.execute(base.order_by(ordering, HistoricalEvent.id).limit(limit).offset(offset)).scalars().all()
    items = [
        EventOut(
            id=e.id, event_type=e.event_type, timestamp=e.event_timestamp, title=e.title,
            description=e.description, source_url=e.source_url, significance=e.significance,
            interpretation=e.interpretation,
            actor=e.actor.display_name if e.actor else None,
            actor_login=e.actor.github_login if e.actor else None,
            evidence=evidence_out(e.evidence) if e.evidence else None,
        )
        for e in rows
    ]
    claims = claims_by_subject(db, repo.id, "milestone")
    milestones = [
        MilestoneOut(id=m.id, title=m.title, description=m.description, interpretation=m.interpretation,
                     kind=m.kind, date=m.milestone_date, end_date=m.end_date, confidence=m.confidence,
                     claim=claims.get(m.id))
        for m in db.execute(
            select(Milestone).where(Milestone.repository_id == repo.id).order_by(Milestone.milestone_date)
        ).scalars()
    ]
    type_counts = dict(db.execute(
        select(HistoricalEvent.event_type, func.count()).where(HistoricalEvent.repository_id == repo.id)
        .group_by(HistoricalEvent.event_type)
    ).all())
    first, last = db.execute(
        select(func.min(HistoricalEvent.event_timestamp), func.max(HistoricalEvent.event_timestamp))
        .where(HistoricalEvent.repository_id == repo.id)
    ).one()
    # Events per month and type, for the temporal landscape. Counted from stored events.
    # It spans the whole history (ignoring the range and type filters) but follows the
    # contributor filter, so focusing on one person reshapes the landscape to their activity.
    density: Counter[tuple[str, str]] = Counter()
    density_query = select(HistoricalEvent.event_timestamp, HistoricalEvent.event_type).where(
        HistoricalEvent.repository_id == repo.id
    )
    if contributor_id:
        density_query = density_query.where(HistoricalEvent.actor_id == contributor_id)
    for stamp, kind in db.execute(density_query):
        density[(stamp.strftime("%Y-%m"), kind)] += 1
    history = (repo.meta or {}).get("history", {})
    return TimelineOut(
        items=items, total=total, limit=limit, offset=offset, milestones=milestones,
        activity=history.get("activity", []),
        density=[{"month": m, "event_type": t, "count": n} for (m, t), n in sorted(density.items())],
        gaps=history.get("gaps", []),
        event_types=type_counts, span={"first": first, "last": last},
    )


@router.get("/{repository_id}/ghost", response_model=GhostOut, responses=ERRORS)
def ghost_identity(repository_id: uuid.UUID, db: Db) -> GhostOut:
    repo = get_repository(db, repository_id)
    _require_ready(repo)
    ghost = db.execute(select(GhostProfile).where(GhostProfile.repository_id == repo.id)).scalar_one_or_none()
    if ghost is None:
        raise NotReady("No ghost profile has been generated for this repository.")
    meta = ghost.personality_metadata or {}

    def collect_ids(node: Any) -> list[str]:
        if isinstance(node, dict):
            found = [node["claim_id"]] if "claim_id" in node else []
            return found + [i for v in node.values() for i in collect_ids(v)]
        if isinstance(node, list):
            return [i for v in node for i in collect_ids(v)]
        return []

    claims = claims_by_id(db, repo.id, collect_ids(meta))

    def attach(node: Any) -> Any:
        if isinstance(node, dict):
            out = {k: attach(v) for k, v in node.items()}
            if "claim_id" in node and node["claim_id"] in claims:
                out["claim"] = claims[node["claim_id"]].model_dump(mode="json")
            return out
        if isinstance(node, list):
            return [attach(v) for v in node]
        return node

    # Resolve every inline [citation] in the biography and turning points for the UI.
    import re

    keys = set(re.findall(r"[\w]+:[^\s,\]\[]+", f"{ghost.biography or ''} {ghost.development_personality or ''}"))
    citation = re.compile(r"[\w]+:[^\s,\]\[]+")
    for tp in meta.get("turning_points", []):
        keys.update(tp.get("evidence_ids", []))
        keys.update(citation.findall(tp.get("description", "")))
    keys.update(citation.findall((meta.get("contributors") or {}).get("summary", "")))
    persona_row = current_persona(db, repo.id)
    persona = persona_payload(db, persona_row) if persona_row else None
    status_value, persona_error = "ready", None
    if persona:
        keys.update(persona_keys(persona))
        if needs_voice(persona_row) and persona_status(repo.id)[0] == "idle":
            compose_in_background([repo.id])  # an older persona gains its voice brief; the name is kept
    else:
        # nobody has to ask: a ghost without a name is named by the model now
        state, persona_error = persona_status(repo.id)
        if state == "idle":
            compose_in_background([repo.id])
            state = "composing"
        status_value = state
    citations = {
        row.external_id: evidence_out(row)
        for row in db.execute(
            select(EvidenceSource).where(EvidenceSource.repository_id == repo.id,
                                         EvidenceSource.external_id.in_(keys))
        ).scalars()
    } if keys else {}

    return GhostOut(
        repository=repository_out(db, repo), identity=ghost.identity, biography=ghost.biography,
        original_vision=ghost.original_vision, engineering_philosophy=ghost.engineering_philosophy,
        development_personality=ghost.development_personality, legacy_summary=ghost.legacy_summary,
        attributes=[
            IdentityAttributeOut(key=a["key"], title=a["title"], text=a["text"],
                                 classification=a["classification"], status=a["status"],
                                 confidence=a["confidence"], claim=claims.get(a["claim_id"]))
            for a in meta.get("attributes", [])
        ],
        turning_points=meta.get("turning_points", []),
        architecture=attach(meta.get("architecture", {})),
        contributors=attach(meta.get("contributors", {})),
        chronology_summary=meta.get("chronology_summary", ""),
        ambitions_summary=meta.get("ambitions_summary", ""),
        analysis=meta.get("analysis", {}), citations=citations, generated_at=ghost.generated_at,
        persona=persona, persona_status=status_value, persona_error=persona_error,
    )


@router.post("/{repository_id}/ghost/persona", response_model=PersonaOut, responses=ERRORS)
def ghost_persona(repository_id: uuid.UUID, db: Db, body: PersonaRequest | None = None) -> PersonaOut:
    """Name the ghost if it has no persona yet, or revise its identity (`regenerate`).

    A revision is stored as a new version; earlier names are kept and listed in `revisions`.
    """
    repo = get_repository(db, repository_id)
    _require_ready(repo)
    llm = get_llm()
    existing = current_persona(db, repo.id)
    if existing is not None and not (body and body.regenerate):
        row = existing
    elif existing is None:
        row = ensure_persona(db, repo, llm, get_settings())
    else:
        row = regenerate_persona(db, repo, llm, get_settings())
    db.commit()
    return PersonaOut.model_validate(persona_payload(db, row))


@router.get("/{repository_id}/decisions", response_model=DecisionsOut, responses=ERRORS)
def decisions(
    repository_id: uuid.UUID, db: Db, limit: Limit = 50, offset: Offset = 0,
    decision_type: Annotated[str | None, Query(max_length=40)] = None,
    classification: Annotated[str | None, Query(pattern="^(explicit|inferred)$")] = None,
    q: Annotated[str | None, Query(max_length=120)] = None,
) -> DecisionsOut:
    repo = get_repository(db, repository_id)
    _require_ready(repo)
    base = select(Decision).where(Decision.repository_id == repo.id)
    if decision_type:
        base = base.where(Decision.decision_type == decision_type)
    if classification:
        base = base.where(Decision.explicit_or_inferred == classification)
    if q:
        like = f"%{q.strip()}%"
        base = base.where(or_(Decision.title.ilike(like), Decision.decision_summary.ilike(like),
                              Decision.problem_context.ilike(like)))
    total = db.execute(select(func.count()).select_from(base.subquery())).scalar_one()
    rows = db.execute(
        base.order_by(Decision.decided_at.is_(None), Decision.decided_at, Decision.id).limit(limit).offset(offset)
    ).scalars().all()
    claims = claims_by_subject(db, repo.id, "decision")
    by_type = dict(db.execute(
        select(Decision.decision_type, func.count()).where(Decision.repository_id == repo.id)
        .group_by(Decision.decision_type)
    ).all())
    return DecisionsOut(
        items=[
            DecisionOut(
                id=d.id, title=d.title, decision_type=d.decision_type, problem_context=d.problem_context,
                decision_summary=d.decision_summary, alternatives=d.alternatives or [],
                observed_implementation=d.observed_implementation, outcome=d.outcome,
                explicit_or_inferred=d.explicit_or_inferred, decided_at=d.decided_at,
                confidence=d.confidence, claim=claims.get(d.id),
            )
            for d in rows
        ],
        total=total, limit=limit, offset=offset, by_type=by_type,
    )


@router.get("/{repository_id}/ambitions", response_model=AmbitionsOut, responses=ERRORS)
def ambitions(
    repository_id: uuid.UUID, db: Db, limit: Limit = 100, offset: Offset = 0,
    ambition_status: Annotated[str | None, Query(alias="status", max_length=40)] = None,
    q: Annotated[str | None, Query(max_length=120)] = None,
) -> AmbitionsOut:
    repo = get_repository(db, repository_id)
    _require_ready(repo)
    base = select(Ambition).where(Ambition.repository_id == repo.id)
    if ambition_status:
        base = base.where(Ambition.status == ambition_status)
    if q:
        like = f"%{q.strip()}%"
        base = base.where(or_(Ambition.title.ilike(like), Ambition.description.ilike(like)))
    total = db.execute(select(func.count()).select_from(base.subquery())).scalar_one()
    rows = db.execute(base.order_by(Ambition.confidence.desc(), Ambition.id).limit(limit).offset(offset)).scalars().all()
    claims = claims_by_subject(db, repo.id, "ambition")
    by_status = dict(db.execute(
        select(Ambition.status, func.count()).where(Ambition.repository_id == repo.id).group_by(Ambition.status)
    ).all())
    ghost_meta = db.execute(
        select(GhostProfile.personality_metadata).where(GhostProfile.repository_id == repo.id)
    ).scalar_one_or_none() or {}
    return AmbitionsOut(
        items=[
            AmbitionOut(id=a.id, title=a.title, description=a.description, status=a.status, origin=a.origin,
                        related_code=a.related_code or [], confidence=a.confidence, claim=claims.get(a.id))
            for a in rows
        ],
        total=total, limit=limit, offset=offset, summary=ghost_meta.get("ambitions_summary", ""),
        by_status=by_status,
    )


@router.get("/{repository_id}/contributors", response_model=list[ContributorOut], responses=ERRORS)
def contributors(repository_id: uuid.UUID, db: Db, limit: Limit = 50) -> list[ContributorOut]:
    repo = get_repository(db, repository_id)
    rows = db.execute(
        select(Contributor).where(Contributor.repository_id == repo.id)
        .order_by(Contributor.commit_count.desc(), Contributor.display_name).limit(limit)
    ).scalars()
    return [
        ContributorOut(id=c.id, display_name=c.display_name, github_login=c.github_login,
                       commit_count=c.commit_count, first_activity_at=c.first_activity_at,
                       last_activity_at=c.last_activity_at, metadata=c.meta or {})
        for c in rows
    ]


@router.get("/{repository_id}/graph", response_model=GraphOut, responses=ERRORS)
def evidence_graph(
    repository_id: uuid.UUID, db: Db,
    max_nodes: Annotated[int, Query(ge=10, le=3000)] = 160,
    relationship_type: Annotated[list[str] | None, Query()] = None,
    include: Annotated[list[str] | None, Query(description="decision, ambition, milestone, contributor")] = None,
    focus: Annotated[str | None, Query(max_length=200, description="citation key to centre on")] = None,
) -> GraphOut:
    """Evidence nodes + documented edges, with findings attached through their claims."""
    repo = get_repository(db, repository_id)
    kinds = set(include) if include else {"decision", "ambition", "milestone"}

    edges: list[GraphEdge] = []
    for r in db.execute(select(Relationship).where(Relationship.repository_id == repo.id)).scalars():
        edges.append(GraphEdge(id=f"r:{r.id}", source=f"e:{r.source_evidence_id}",
                               target=f"e:{r.target_evidence_id}", type=r.relationship_type,
                               origin="inferred" if r.origin == "inferred" else "documented", basis=r.basis))

    finding_nodes: dict[str, GraphNode] = {}
    for kind, model in (("decision", Decision), ("ambition", Ambition), ("milestone", Milestone)):
        if kind not in kinds:
            continue
        for row in db.execute(select(model).where(model.repository_id == repo.id)).scalars():
            sub = getattr(row, "decision_type", None) or getattr(row, "status", None) or getattr(row, "kind", "")
            date = getattr(row, "decided_at", None) or getattr(row, "milestone_date", None)
            status_value = (
                getattr(row, "explicit_or_inferred", None) or getattr(row, "status", None) or getattr(row, "kind", None)
            )
            summary = getattr(row, "decision_summary", None) or getattr(row, "description", None) or ""
            finding_nodes[f"{kind[0]}:{row.id}"] = GraphNode(
                id=f"{kind[0]}:{row.id}", kind=kind, type=sub, label=row.title, date=date,  # type: ignore[arg-type]
                end_date=getattr(row, "end_date", None),
                weight=row.confidence, status=status_value, summary=excerpt(summary, 420))
    for claim_id, subject_type, subject_id, classification, evidence_id, rel, evidence_date in db.execute(
        select(AnalysisClaim.id, AnalysisClaim.subject_type, AnalysisClaim.subject_id,
               AnalysisClaim.classification, ClaimEvidence.evidence_id, ClaimEvidence.relationship_type,
               EvidenceSource.occurred_at)
        .join(ClaimEvidence, ClaimEvidence.claim_id == AnalysisClaim.id)
        .join(EvidenceSource, EvidenceSource.id == ClaimEvidence.evidence_id)
        .where(AnalysisClaim.repository_id == repo.id,
               AnalysisClaim.subject_type.in_(("decision", "ambition", "milestone")))
    ):
        node_id = f"{subject_type[0]}:{subject_id}"
        if node_id not in finding_nodes:
            continue
        finding = finding_nodes[node_id]
        finding.classification = classification
        # An ambition has no date of its own: it is dated by the earliest record that states it.
        if subject_type == "ambition" and evidence_date and rel != "contradicts":
            if finding.date is None or evidence_date < finding.date:
                finding.date = evidence_date
        edge_type = _CLAIM_EDGE.get(rel, "REFERENCES")
        from_finding = edge_type in ("REFERENCES", "DISCUSSED_IN")
        edges.append(GraphEdge(
            id=f"c:{claim_id}:{evidence_id}:{rel}",
            source=node_id if from_finding else f"e:{evidence_id}",
            target=f"e:{evidence_id}" if from_finding else node_id,
            type=edge_type, origin="documented" if classification == "EXPLICIT" else "inferred",
            basis=f"cited by the {subject_type} finding ({rel.replace('_', ' ')})",
        ))

    if relationship_type:
        wanted = {t.upper() for t in relationship_type}
        edges = [e for e in edges if e.type in wanted]
    totals = {"edges": len(edges)}

    degree: Counter[str] = Counter()
    for e in edges:
        degree[e.source] += 1
        degree[e.target] += 1
    totals["nodes"] = len(degree)

    # Choose which nodes to show: the focus neighbourhood, then findings, then best-connected evidence.
    chosen: list[str] = []
    if focus:
        focus_id = db.execute(
            select(EvidenceSource.id).where(EvidenceSource.repository_id == repo.id,
                                            EvidenceSource.external_id == focus)
        ).scalar_one_or_none()
        if focus_id is None:
            raise NotFound("No evidence with that citation key exists for this repository.")
        root = f"e:{focus_id}"
        chosen.append(root)
        frontier = {root}
        for _ in range(2):
            nxt = {e.target if e.source in frontier else e.source for e in edges
                   if e.source in frontier or e.target in frontier}
            chosen += [n for n in sorted(nxt, key=lambda n: -degree[n]) if n not in chosen]
            frontier = nxt
    ranked = sorted(degree, key=lambda n: (not n.startswith(("d:", "a:", "m:")) or degree[n] == 0, -degree[n]))
    # Interleave findings with their strongest evidence so findings never appear isolated.
    neighbours: dict[str, list[str]] = {}
    for e in edges:
        neighbours.setdefault(e.source, []).append(e.target)
        neighbours.setdefault(e.target, []).append(e.source)
    for node in ranked:
        if len(chosen) >= max_nodes:
            break
        if node not in chosen:
            chosen.append(node)
        if node.startswith(("d:", "a:", "m:")):
            for n in sorted(neighbours.get(node, []), key=lambda n: -degree[n])[:4]:
                if n not in chosen and len(chosen) < max_nodes:
                    chosen.append(n)
    chosen_set = set(chosen[:max_nodes])

    evidence_ids = [uuid.UUID(n[2:]) for n in chosen_set if n.startswith("e:")]
    nodes: list[GraphNode] = [
        finding_nodes[n].model_copy(update={"degree": degree[n]}) for n in chosen_set if n in finding_nodes
    ]
    for start in range(0, len(evidence_ids), 400):
        for row in db.execute(
            select(EvidenceSource).where(EvidenceSource.id.in_(evidence_ids[start:start + 400]))
        ).scalars():
            nodes.append(GraphNode(id=f"e:{row.id}", kind="evidence", type=row.source_type,
                                   label=row.title, key=row.external_id, url=row.source_url,
                                   date=row.occurred_at, degree=degree[f"e:{row.id}"], actor=row.actor,
                                   weight=_evidence_weight(row)))
    shown = {n.id for n in nodes}
    visible_edges = [e for e in edges if e.source in shown and e.target in shown]

    # Contributors join the graph through recorded authorship of the records already shown.
    authorship_wanted = not relationship_type or "AUTHORED_BY" in {t.upper() for t in relationship_type}
    if "contributor" in kinds and authorship_wanted:
        people = db.execute(
            select(Contributor).where(Contributor.repository_id == repo.id)
            .order_by(Contributor.commit_count.desc()).limit(400)
        ).scalars().all()
        by_name: dict[str, Contributor] = {}
        for person in people:
            by_name.setdefault(person.display_name.lower(), person)
            if person.github_login:
                by_name.setdefault(person.github_login.lower(), person)
        most_commits = max((p.commit_count for p in people), default=0) or 1
        authored: dict[uuid.UUID, GraphNode] = {}
        for node in list(nodes):
            if node.kind != "evidence" or not node.actor:
                continue
            person = by_name.get(node.actor.lower())
            if person is None:
                continue
            if person.id not in authored:
                authored[person.id] = GraphNode(
                    id=f"c:{person.id}", kind="contributor",
                    type="bot" if (person.meta or {}).get("is_bot") else "person",
                    label=person.display_name, date=person.first_activity_at,
                    weight=round(person.commit_count / most_commits, 3),
                    url=f"https://github.com/{person.github_login}" if person.github_login else None,
                    summary=f"{person.commit_count} recorded commits",
                )
            authored[person.id].degree += 1
            node.degree += 1
            visible_edges.append(GraphEdge(
                id=f"u:{node.id[2:]}", source=node.id, target=f"c:{person.id}", type="AUTHORED_BY",
                origin="documented", basis="recorded author of this record",
            ))
        nodes.extend(authored.values())
    return GraphOut(nodes=nodes, edges=visible_edges, totals=totals, truncated=len(degree) > len(shown))


def _evidence_weight(row: EvidenceSource) -> float:
    """0..1 prominence of a record, from what was measured about it at ingestion."""
    meta = row.meta or {}
    kind = row.source_type
    if kind == "commit":
        return float(meta.get("significance", 0.1))
    if kind in ("issue", "pull_request"):
        return round(min(1.0, 0.25 + (meta.get("comments") or 0) / 40), 3)
    if kind == "module":
        return round(min(1.0, 0.3 + (meta.get("file_count") or 0) / 200), 3)
    return {"release": 0.7, "architecture_change": 0.8, "dependency_change": 0.5, "repository": 1.0,
            "milestone": 0.6, "document": 0.45, "manifest": 0.5}.get(kind, 0.25)


@router.get("/{repository_id}/evidence/{evidence_id}", response_model=EvidenceDetail, responses=ERRORS)
def evidence_detail(repository_id: uuid.UUID, evidence_id: uuid.UUID, db: Db) -> EvidenceDetail:
    repo = get_repository(db, repository_id)
    row = db.get(EvidenceSource, evidence_id)
    if row is None or row.repository_id != repo.id:
        raise NotFound("No such evidence exists for this repository.")
    linked: list[dict[str, Any]] = []
    for rel in db.execute(
        select(Relationship).where(Relationship.repository_id == repo.id,
                                   or_(Relationship.source_evidence_id == row.id,
                                       Relationship.target_evidence_id == row.id)).limit(60)
    ).scalars():
        outgoing = rel.source_evidence_id == row.id
        other = db.get(EvidenceSource, rel.target_evidence_id if outgoing else rel.source_evidence_id)
        if other is not None:
            linked.append({"direction": "outgoing" if outgoing else "incoming", "type": rel.relationship_type,
                           "origin": rel.origin, "basis": rel.basis,
                           "evidence": evidence_out(other).model_dump(mode="json")})
    claims = [
        {"id": str(c.id), "claim_type": c.claim_type, "claim_text": c.claim_text,
         "classification": c.classification, "status": c.status, "relationship": rel}
        for c, rel in db.execute(
            select(AnalysisClaim, ClaimEvidence.relationship_type)
            .join(ClaimEvidence, ClaimEvidence.claim_id == AnalysisClaim.id)
            .where(ClaimEvidence.evidence_id == row.id).limit(40)
        ).all()
    ]
    base = evidence_out(row)
    return EvidenceDetail(**base.model_dump(), content=row.content[:20000], metadata=row.meta or {},
                          linked=linked, claims=claims)


@router.post("/{repository_id}/chat", response_model=ChatResponse, responses=ERRORS)
def chat(repository_id: uuid.UUID, body: ChatRequest, db: Db) -> ChatResponse:
    """Ask the ghost a question. Answers cite only evidence stored for this repository."""
    repo = get_repository(db, repository_id)
    context = body.context.model_dump(mode="json") if body.context else None
    conversation_id, reply = answer_question(db, repo, body.message, body.conversation_id, mode=body.mode, context=context)
    return ChatResponse(
        conversation_id=conversation_id,
        message=MessageOut(id=reply.id, role="assistant", content=reply.content, evidence=reply.evidence,
                           metadata=reply.meta or {}, created_at=reply.created_at),
    )


@router.get("/{repository_id}/suggested-questions", response_model=list[str])
def suggested_questions(repository_id: uuid.UUID, db: Db) -> list[str]:
    """Starter questions, built from what this repository's record can answer."""
    return suggestions_for(db, get_repository(db, repository_id))


@router.get("/{repository_id}/seance-prompts", response_model=SeancePromptsOut, responses=ERRORS)
def seance_prompt_categories(repository_id: uuid.UUID, db: Db) -> SeancePromptsOut:
    """Suggested questions grouped by theme (origins, personality, engineering, unfinished work,
    legacy). A question appears only when the record holds something to answer it with."""
    return SeancePromptsOut.model_validate(seance_prompts(db, get_repository(db, repository_id)))


@router.get("/{repository_id}/report", responses={**ERRORS, 200: {"content": {"text/markdown": {}}}})
def archaeological_report(repository_id: uuid.UUID, db: Db) -> Response:
    """Downloadable Markdown report of the whole reconstruction, with source links."""
    repo = get_repository(db, repository_id)
    _require_ready(repo)
    filename = f"aftercode-{repo.owner}-{repo.name}.md".replace('"', "")
    return Response(
        content=build_report(db, repo), media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )
