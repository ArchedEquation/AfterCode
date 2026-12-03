"""The Chief Archaeologist: a LangGraph workflow that coordinates the agents.

    START ──┬─> historian ───────────┐
            ├─> architect ───────────┤
            ├─> contributor_analyst ─┼─> decision_archaeologist ─> reconcile
            └─> ambition_detector ───┘        ─> narrative_curator ─> validate ─> persist ─> persona ─> END

The four independent agents run in parallel. The Decision Archaeologist then
uses the Historian's and Architect's findings; `reconcile` checks agent
interpretations against the stored evidence (evidence wins, the conflict is
recorded); the Narrative Curator synthesises; every claim passes deterministic
validation; and the results are written in one transaction.
"""

from __future__ import annotations

import logging
import operator
import re
import uuid
from datetime import timedelta
from typing import Annotated, Any, Callable, TypedDict

from langgraph.graph import END, START, StateGraph

from app.agents import (
    ambition_detector,
    architect,
    contributor_analyst,
    decision_archaeologist,
    historian,
    narrative_curator,
)
from app.agents.base import AgentResult
from app.agents.contracts import (
    AmbitionOutput,
    ArchitectOutput,
    ContributorOutput,
    DecisionOutput,
    HistorianOutput,
    NarrativeOutput,
)
from app.agents.dataset import Dataset
from app.agents.findings_store import parse_date, persist_findings
from app.config import Settings
from app.db import session_scope
from app.evidence.validator import ClaimDraft, EvidenceValidator, ValidatedClaim
from app.llm.base import LLMClient
from app.llm.embeddings import Embedder, cosine
from app.models import AgentRun, Repository, utcnow

logger = logging.getLogger(__name__)

PARALLEL_AGENTS = ("historian", "architect", "contributor_analyst", "ambition_detector")
_CITATION = re.compile(r"\[([^\[\]\n]{3,400})\]")


def _merge(left: dict, right: dict) -> dict:
    return {**left, **right}


class InvestigationState(TypedDict, total=False):
    outputs: Annotated[dict[str, Any], _merge]
    results: Annotated[dict[str, Any], _merge]
    conflicts: Annotated[list[dict[str, Any]], operator.add]
    claims: list[ValidatedClaim]
    report: dict[str, Any]


# ---------------------------------------------------------------- reconcile


def reconcile(ds: Dataset, outputs: dict[str, Any]) -> list[dict[str, Any]]:
    """Check agent interpretations against stored evidence. Mutates `outputs`.

    Where an agent's reading conflicts with what the records state, the record
    wins and the disagreement is kept as a conflict entry (and, where relevant,
    as contradicting evidence on the finding).
    """
    conflicts: list[dict[str, Any]] = []

    hist: HistorianOutput | None = outputs.get("historian")
    if hist:
        kept = []
        for m in hist.milestones:
            # The repository record is dated by the repository's creation, which says nothing
            # about when a later event happened, so it never overrides a milestone's date.
            dates = [ds.evidence[k].occurred_at for k in m.evidence_ids
                     if k in ds.evidence and ds.evidence[k].occurred_at
                     and ds.evidence[k].source_type != "repository"]
            claimed = parse_date(m.date)
            if claimed is None and not dates:
                conflicts.append({"type": "milestone_undated", "subject": m.title,
                                  "resolution": "dropped: no valid date and no dated evidence"})
                continue
            if dates and (claimed is None or min(abs(claimed - d) for d in dates) > timedelta(days=45)):
                nearest = min(dates, key=lambda d: abs((claimed or d) - d)) if claimed else min(dates)
                conflicts.append({
                    "type": "milestone_date", "subject": m.title, "agent_value": m.date,
                    "evidence_value": nearest.date().isoformat(),
                    "resolution": "date replaced with the date of the cited evidence",
                })
                m.date = nearest.date().isoformat()
            if m.end_date and parse_date(m.end_date) is None:
                m.end_date = None
            kept.append(m)
        hist.milestones = sorted(kept, key=lambda m: m.date)

    amb: AmbitionOutput | None = outputs.get("ambition_detector")
    if amb:
        for a in amb.ambitions:
            issue = next((ds.evidence[k] for k in a.source_evidence_ids
                          if k in ds.evidence and ds.evidence[k].source_type == "issue"), None)
            if issue is not None:
                recorded, impl, note = ambition_detector.issue_status(ds, issue)
                unfinished = ("proposed", "planned", "in_progress", "unverified")
                if recorded == "completed" and impl and a.status in unfinished:
                    conflicts.append({
                        "type": "ambition_status", "subject": a.title, "agent_value": a.status,
                        "evidence_value": "completed", "resolution": f"status set from the record: {note}",
                    })
                    a.status = "completed"
                    a.implementation_evidence_ids = list(dict.fromkeys(a.implementation_evidence_ids + impl))
                elif a.status == "completed" and recorded in ("proposed", "in_progress") and not impl:
                    conflicts.append({
                        "type": "ambition_status", "subject": a.title, "agent_value": "completed",
                        "evidence_value": recorded,
                        "resolution": f"marked unverified; the issue record disagrees: {note}",
                    })
                    a.status = "unverified"
                    if issue.key not in a.contradicting_evidence_ids:
                        a.contradicting_evidence_ids.append(issue.key)
            pull = next((ds.evidence[k] for k in a.source_evidence_ids + a.implementation_evidence_ids
                         if k in ds.evidence and ds.evidence[k].source_type == "pull_request"), None)
            if pull is not None and a.status == "completed" and pull.meta.get("state") != "merged" and issue is None:
                conflicts.append({
                    "type": "ambition_status", "subject": a.title, "agent_value": "completed",
                    "evidence_value": f"pull request {pull.meta.get('state')}",
                    "resolution": "marked unverified; the cited pull request was never merged",
                })
                a.status = "unverified"
                if pull.key not in a.contradicting_evidence_ids:
                    a.contradicting_evidence_ids.append(pull.key)

    dec: DecisionOutput | None = outputs.get("decision_archaeologist")
    if dec:
        for d in dec.decisions:
            documented = [k for k in d.discussion_evidence_ids if k in ds.evidence]
            if d.explicit_or_inferred == "explicit" and not documented:
                conflicts.append({
                    "type": "decision_classification", "subject": d.title, "agent_value": "explicit",
                    "evidence_value": "inferred",
                    "resolution": "downgraded: no cited discussion resolves to stored evidence",
                })
                d.explicit_or_inferred = "inferred"
                if not d.reasoning.strip():
                    d.reasoning = "Inferred from the recorded change; no discussion evidence was cited."
            if d.decided_on and parse_date(d.decided_on) is None:
                d.decided_on = None
    return conflicts


# ------------------------------------------------------------------ claims


def build_claims(outputs: dict[str, Any]) -> list[ClaimDraft]:
    drafts: list[ClaimDraft] = []

    def add(claim_type: str, text: str, classification: str, confidence: float, evidence: dict[str, list[str]],
            reasoning: str, agent: str, subject_type: str, ref: Any, attribute: str | None = None) -> None:
        drafts.append(ClaimDraft(claim_type, text.strip(), classification, confidence, evidence, reasoning,
                                 agent, subject_type, ref, attribute))

    hist: HistorianOutput | None = outputs.get("historian")
    for m in hist.milestones if hist else []:
        add("milestone", f"{m.title}: {m.description}", m.classification, m.confidence,
            {"supports": m.evidence_ids, "contradicts": m.contradicting_evidence_ids},
            m.reasoning, "historian", "milestone", m)

    arch: ArchitectOutput | None = outputs.get("architect")
    if arch:
        for attribute, group in (("pattern", arch.patterns), ("evolution", arch.evolution), ("coupling", arch.coupling)):
            for o in group:
                add("architecture", f"{o.title}: {o.description}", o.classification, o.confidence,
                    {"supports": o.evidence_ids, "contradicts": o.contradicting_evidence_ids},
                    o.reasoning, "architect", "architecture", o, attribute)
        for mod in arch.modules:
            add("architecture", f"{mod.path}/: {mod.responsibility}", mod.classification, mod.confidence,
                {"supports": mod.evidence_ids}, mod.reasoning, "architect", "architecture", mod, "module")

    dec: DecisionOutput | None = outputs.get("decision_archaeologist")
    for d in dec.decisions if dec else []:
        add("decision", f"{d.title}: {d.decision_summary}",
            "EXPLICIT" if d.explicit_or_inferred == "explicit" else "INFERRED", d.confidence,
            {"discussed_in": d.discussion_evidence_ids, "implements": d.implementation_evidence_ids,
             "contradicts": d.contradicting_evidence_ids},
            d.reasoning, "decision_archaeologist", "decision", d)

    amb: AmbitionOutput | None = outputs.get("ambition_detector")
    for a in amb.ambitions if amb else []:
        add("ambition", f"{a.title}: {a.description}", a.classification, a.confidence,
            {"proposes": a.source_evidence_ids, "implements": a.implementation_evidence_ids,
             "contradicts": a.contradicting_evidence_ids},
            a.reasoning, "ambition_detector", "ambition", a)

    con: ContributorOutput | None = outputs.get("contributor_analyst")
    if con:
        for c in con.contributors:
            add("contributor", f"{c.contributor}: {c.role_summary}", c.classification, c.confidence,
                {"supports": c.evidence_ids}, c.reasoning, "contributor_analyst", "contributor", c, "contributor")
        for attribute, group in (("collaboration", con.collaboration_patterns),
                                 ("activity_shift", con.activity_shifts), ("concentration", con.concentration)):
            for o in group:
                add("contributor", f"{o.title}: {o.description}", o.classification, o.confidence,
                    {"supports": o.evidence_ids, "contradicts": o.contradicting_evidence_ids},
                    o.reasoning, "contributor_analyst", "contributor", o, attribute)
    return drafts


def identity_claims(narrative: NarrativeOutput) -> list[ClaimDraft]:
    return [
        ClaimDraft("identity", attr.text.strip(), attr.classification, attr.confidence,
                   {"supports": attr.evidence_ids}, attr.reasoning, "narrative_curator", "ghost", attr, attr.key)
        for attr in narrative.attributes
    ]


_LABELS = {"EXPLICIT", "INFERRED", "SPECULATIVE", "VERIFIED", "UNVERIFIED", "CONTESTED"}


def scrub_citations(text: str, resolve: Callable[[str], Any]) -> tuple[str, list[str]]:
    """Keep only inline [citation] markers that resolve to stored evidence."""
    kept: list[str] = []

    def _sub(match: re.Match[str]) -> str:
        parts = [p.strip() for p in re.split(r"[,;]\s*", match.group(1))]
        if all(p.upper() in _LABELS for p in parts):
            return ""  # a model echoing a classification label where a citation belongs
        # "[INFERRED, commit:1a2b3c4d5e]": a label mixed in with keys - keep the keys, drop the label
        parts = [p for p in parts if p.upper() not in _LABELS]
        if not all(":" in p for p in parts):
            return match.group(0)  # ordinary bracketed prose, not a citation
        valid = [p for p in parts if resolve(p) is not None]
        kept.extend(valid)
        return f"[{', '.join(valid)}]" if valid else ""

    cleaned = _CITATION.sub(_sub, text)
    return re.sub(r"[ \t]+([.,;])", r"\1", cleaned).strip(), list(dict.fromkeys(kept))


# -------------------------------------------------------------- agent runs


def _start_run(repository_id: uuid.UUID, name: str, llm: LLMClient | None) -> uuid.UUID:
    with session_scope() as session:
        run = AgentRun(repository_id=repository_id, agent_name=name, status="running",
                       mode="llm" if llm else "deterministic", model=llm.model if llm else None)
        session.add(run)
        session.flush()
        return run.id


def _finish_run(run_id: uuid.UUID, *, status: str, mode: str | None = None, model: str | None = None,
                usage: dict | None = None, output: dict | None = None, error: str | None = None) -> None:
    with session_scope() as session:
        run = session.get(AgentRun, run_id)
        if run is None:
            return
        run.status, run.finished_at = status, utcnow()
        if mode:
            run.mode = mode
        run.model = model
        run.usage = usage or {}
        run.output = output or {}
        run.error = error[:2000] if error else None


# ------------------------------------------------------------------- graph


def build_graph(ds: Dataset, llm: LLMClient | None, settings: Settings, embedder: Embedder,
                on_stage: Callable[[str, str], None] | None = None):
    repo_id = ds.repository_id
    notify = on_stage or (lambda stage, detail: None)

    def agent_node(name: str, fn: Callable[[InvestigationState], AgentResult]):
        def node(state: InvestigationState) -> dict[str, Any]:
            run_id = _start_run(repo_id, name, llm)
            try:
                result = fn(state)
            except Exception as exc:
                _finish_run(run_id, status="failed", error=f"{type(exc).__name__}: {exc}")
                raise
            _finish_run(
                run_id, status="degraded" if result.degraded else "completed", mode=result.mode,
                model=result.model, usage=result.usage, output=result.output.model_dump(), error=result.error,
            )
            return {
                "outputs": {name: result.output},
                "results": {name: {"mode": result.mode, "model": result.model, "error": result.error,
                                   "usage": result.usage}},
            }
        return node

    def decision_fn(state: InvestigationState) -> AgentResult:
        notify("manifest", "Decision Archaeologist is tracing engineering decisions")
        out = state["outputs"]
        return decision_archaeologist.run(ds, llm, settings, historian=out.get("historian"),
                                          architect=out.get("architect"))

    def reconcile_node(state: InvestigationState) -> dict[str, Any]:
        notify("manifest", "Reconciling agent findings against the original evidence")
        return {"conflicts": reconcile(ds, state["outputs"])}

    def narrative_fn(state: InvestigationState) -> AgentResult:
        notify("manifest", "Narrative Curator is composing the ghost's identity")
        return narrative_curator.run(ds, llm, settings, state["outputs"])

    def validate_node(state: InvestigationState) -> dict[str, Any]:
        notify("manifest", "Validating every claim against stored evidence")
        run_id = _start_run(repo_id, "evidence_validator", None)
        ids = ds.evidence_ids()

        def similarity(text: str, evidence_texts: list[str]) -> float:
            vectors = embedder.embed([text, *evidence_texts])
            return max((cosine(vectors[0], v) for v in vectors[1:]), default=0.0)

        def evidence_text(key: str) -> str:
            e = ds.evidence.get(key)
            return f"{e.title}\n{e.content[:1500]}" if e else ""

        outputs = state["outputs"]
        general = EvidenceValidator(ids, evidence_text=evidence_text, similarity=similarity)
        claims = general.validate_all(build_claims(outputs))
        narrative: NarrativeOutput | None = outputs.get("narrative_curator")
        if narrative:
            curated = EvidenceValidator(ids, allowed_keys=narrative_curator.allowed_keys(ds, outputs),
                                        evidence_text=evidence_text, similarity=similarity)
            claims += curated.validate_all(identity_claims(narrative))
            narrative.biography, _ = scrub_citations(narrative.biography, curated.resolve)
            narrative.development_personality, _ = scrub_citations(narrative.development_personality, curated.resolve)
            for tp in narrative.turning_points:
                tp.evidence_ids = [k for k in tp.evidence_ids if curated.resolve(k) is not None]
            narrative.turning_points = [tp for tp in narrative.turning_points if tp.evidence_ids]
        by_status: dict[str, int] = {}
        for c in claims:
            by_status[c.status] = by_status.get(c.status, 0) + 1
        dropped = sum(len(c.validation["deterministic"]["citations_dropped"]) for c in claims)
        _finish_run(run_id, status="completed", mode="deterministic",
                    output={"claims": len(claims), "by_status": by_status, "citations_dropped": dropped})
        return {"claims": claims}

    def persist_node(state: InvestigationState) -> dict[str, Any]:
        notify("manifest", "Committing the reconstruction to the archive")
        report = persist_findings(
            repo_id, state["outputs"], state.get("claims", []), results=state.get("results", {}),
            conflicts=state.get("conflicts", []), llm=llm, embedder=embedder,
        )
        return {"report": report}

    def persona_node(state: InvestigationState) -> dict[str, Any]:
        # The persona is built from the stored, validated identity, so it runs after persistence.
        # It may never fail the investigation: a ghost without a persona is still a ghost.
        notify("manifest", "Persona Curator is giving the ghost a name and a voice")
        from app.persona import ensure_persona

        run_id = _start_run(repo_id, "persona_curator", llm)
        try:
            with session_scope() as session:
                repo = session.get(Repository, repo_id)
                if repo is None:
                    raise RuntimeError("repository disappeared before its persona was composed")
                row = ensure_persona(session, repo, llm, settings)
                name, mode, model, version = row.ghost_name, row.mode, row.model, row.version
            expected = "llm" if llm else "deterministic"
            _finish_run(run_id, status="completed" if mode == expected else "degraded", mode=mode, model=model,
                        output={"ghost_name": name, "version": version})
        except Exception as exc:  # noqa: BLE001 - recorded on the agent run, never fatal
            logger.exception("persona curator failed for %s", repo_id)
            _finish_run(run_id, status="failed", error=str(exc))
        return {}

    graph = StateGraph(InvestigationState)
    graph.add_node("historian", agent_node("historian", lambda s: historian.run(ds, llm, settings)))
    graph.add_node("architect", agent_node("architect", lambda s: architect.run(ds, llm, settings)))
    graph.add_node("contributor_analyst",
                   agent_node("contributor_analyst", lambda s: contributor_analyst.run(ds, llm, settings)))
    graph.add_node("ambition_detector",
                   agent_node("ambition_detector", lambda s: ambition_detector.run(ds, llm, settings)))
    graph.add_node("decision_archaeologist", agent_node("decision_archaeologist", decision_fn))
    graph.add_node("reconcile", reconcile_node)
    graph.add_node("narrative_curator", agent_node("narrative_curator", narrative_fn))
    graph.add_node("validate", validate_node)
    graph.add_node("persist", persist_node)
    graph.add_node("persona", persona_node)

    for name in PARALLEL_AGENTS:
        graph.add_edge(START, name)
    graph.add_edge(list(PARALLEL_AGENTS), "decision_archaeologist")
    graph.add_edge("decision_archaeologist", "reconcile")
    graph.add_edge("reconcile", "narrative_curator")
    graph.add_edge("narrative_curator", "validate")
    graph.add_edge("validate", "persist")
    graph.add_edge("persist", "persona")
    graph.add_edge("persona", END)
    return graph.compile()


def run_investigation(ds: Dataset, llm: LLMClient | None, settings: Settings, embedder: Embedder,
                      on_stage: Callable[[str, str], None] | None = None) -> dict[str, Any]:
    graph = build_graph(ds, llm, settings, embedder, on_stage)
    final = graph.invoke({"outputs": {}, "results": {}, "conflicts": []})
    return final.get("report", {})
