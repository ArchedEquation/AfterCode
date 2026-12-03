"""Evaluation: does the reconstruction, the persona and the séance hold up against the record?

Measured against a verified test set (`gold.json`) and against the stored investigation itself.
Every number is computed from a run; a metric that was not run is reported as not run, never
estimated. Conversations held for the evaluation are rolled back, so the archive is not changed.

Metrics
- evidence_retrieval: share of gold questions whose expected record is retrieved for the answer.
- citation_validity: share of citations proposed by the investigators that resolve to a stored
  record (the validator drops the rest); in conversation, the same for the ghost's citations.
- claim_support: share of stored findings whose classification rule held (status "verified").
- unsupported_claim_rate: findings excluded for lack of a resolvable source, as a share of all
  findings proposed; in conversation, cited sentences flagged by the lexical support check.
- decision_reconstruction: share of gold decisions found among the reconstructed decisions (and,
  where the gold set says so, with the right kind, e.g. a rejected alternative).
- ambition_classification: share of gold ambitions found with an acceptable status.
- persona_support: share of persona traits backed by a record (not "interpretation"), and the
  share of defining facts the record could support.
- name_fit: the name's explanation cites a record and uses words from the repository's subject.
- names_distinct: every ghost has its own name.
- conversational_relevance (live): share of gold questions whose answer cites an expected record, or
  uses an expected term in an answer marked grounded.
- follow_up_resolution (live): a follow-up question is recognised as one and answered about the
  earlier subject.
- unsupported_rejection (live): an off-topic question is not answered as if the record covered it.
- persona_consistency (live): answers stay in character - no stock assistant phrases, and no
  narrating itself from outside ("the project rejected...") unless it also speaks as "I" - and the
  ghost's name is unchanged after the conversation. Reported beside it, first_person_rate: answers
  that use "I"/"my" at all (terse personas often answer in fragments without pronouns).
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.agents import persona_curator
from app.chat import answer_question, classify, gather_context
from app.config import get_settings
from app.models import Ambition, AnalysisClaim, Decision, GhostPersona, Repository
from app.persona import current_persona

GOLD_PATH = Path(__file__).with_name("gold.json")
_ASSISTANT = re.compile(r"\b(as an ai|language model|i am an assistant|let me know if|happy to help|i hope this helps)\b", re.I)
_FIRST_PERSON = re.compile(r"\b(i|my|me|i'm|i've|i was)\b", re.I)
# narrating itself from outside breaks the ghost's voice ("the project rejected...")
_SELF_NARRATION = re.compile(r"\b(the project|this project|the repository|this repository|the repo|the codebase)\b", re.I)


def load_gold(path: Path = GOLD_PATH) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def _rate(numerator: float, denominator: float) -> float | None:
    return round(numerator / denominator, 3) if denominator else None


def _matches(text: str, terms: list[str]) -> bool:
    low = text.lower()
    return all(t.lower() in low for t in terms)


def evaluate_repository(session: Session, repo: Repository, gold: dict[str, Any], *, live: bool = False) -> dict[str, Any]:
    """Every metric for one repository. `live` holds real conversations (needs a language model)."""
    result: dict[str, Any] = {"repository": repo.full_name, "case": gold.get("case"), "details": {}}
    details = result["details"]
    k = get_settings().chat_retrieval_k

    # --- evidence retrieval
    hits = []
    for fact in gold.get("facts", []):
        _, items = gather_context(session, repo.id, fact["question"], None, k, intent=classify(fact["question"]))
        found = [key for key in fact["expected_keys"] if key in items]
        hits.append({"question": fact["question"], "retrieved": bool(found), "found": found})
    result["evidence_retrieval"] = _rate(sum(h["retrieved"] for h in hits), len(hits))
    details["retrieval"] = hits

    # --- findings: citation validity, support, exclusion
    claims = list(session.execute(select(AnalysisClaim).where(AnalysisClaim.repository_id == repo.id)).scalars())
    resolved = sum((c.validation or {}).get("deterministic", {}).get("citations_resolved", 0) for c in claims)
    dropped = sum(len((c.validation or {}).get("deterministic", {}).get("citations_dropped", [])) for c in claims)
    analysis = (repo.meta or {}).get("analysis") or {}
    from app.models import GhostProfile

    ghost = session.execute(select(GhostProfile).where(GhostProfile.repository_id == repo.id)).scalar_one_or_none()
    excluded = ((ghost.personality_metadata or {}).get("analysis") or {}).get("excluded_findings", 0) if ghost else analysis.get("excluded_findings", 0)
    result["citation_validity"] = _rate(resolved, resolved + dropped)
    result["claim_support"] = _rate(sum(1 for c in claims if c.status == "verified"), len(claims))
    result["unsupported_claim_rate"] = _rate(excluded, len(claims) + excluded)
    details["findings"] = {"stored": len(claims), "excluded": excluded, "citations_resolved": resolved, "citations_dropped": dropped,
                           "by_status": {s: sum(1 for c in claims if c.status == s) for s in {c.status for c in claims}}}

    # --- decisions and ambitions
    decisions = list(session.execute(select(Decision).where(Decision.repository_id == repo.id)).scalars())
    found_decisions = []
    for item in gold.get("decisions", []):
        match = next((d for d in decisions if _matches(f"{d.title} {d.decision_summary}", item["terms"])), None)
        right_kind = match is not None and ("type" not in item or match.decision_type == item["type"])
        found_decisions.append({"terms": item["terms"], "found": match.title if match else None, "correct": right_kind,
                                "kind": match.decision_type if match else None, "expected_kind": item.get("type")})
    result["decision_reconstruction"] = _rate(sum(d["correct"] for d in found_decisions), len(found_decisions)) if found_decisions else "no gold items"
    details["decisions"] = found_decisions

    ambitions = list(session.execute(select(Ambition).where(Ambition.repository_id == repo.id)).scalars())
    found_ambitions = []
    for item in gold.get("ambitions", []):
        match = next((a for a in ambitions if _matches(f"{a.title} {a.description}", item["terms"])), None)
        found_ambitions.append({"terms": item["terms"], "found": match.title if match else None,
                                "status": match.status if match else None, "acceptable": item["statuses"],
                                "correct": bool(match and match.status in item["statuses"])})
    result["ambition_classification"] = _rate(sum(a["correct"] for a in found_ambitions), len(found_ambitions)) if found_ambitions else "no gold items"
    details["ambitions"] = found_ambitions

    # --- persona
    persona = current_persona(session, repo.id)
    if persona is None:
        result.update(persona_support=None, name_fit=None)
        details["persona"] = "no persona has been composed for this repository"
    else:
        p = persona.profile or {}
        traits = [t for group in ("temperament", "obsessions", "strengths", "weaknesses") for t in p.get(group, [])]
        facts = [p.get(name) or {} for name in persona_curator.FACT_FIELDS]
        dossier = persona_curator.build_dossier(session, repo)
        subject = {w for w in re.findall(r"[a-z0-9]+", " ".join([
            repo.name, repo.description or "", dossier.facts.get("readme_opening", ""), " ".join(dossier.facts.get("topics", [])),
            " ".join(w for w, _, _ in dossier.facts.get("recurring", []))]).lower()) if len(w) > 2}
        subject |= {t.lower() for t in gold.get("name_terms", [])}
        explanation = f"{persona.ghost_name} {p.get('name_meaning', '')} {p.get('name_rationale', '')}".lower()
        shared = sorted({w for w in subject if w in explanation})
        cites = [key for key in p.get("name_evidence_ids", []) if key in dossier.keys]
        result["persona_support"] = _rate(sum(1 for t in traits if t.get("basis") != "interpretation"), len(traits))
        result["name_fit"] = 1.0 if (cites and shared) else 0.0
        details["persona"] = {
            "ghost_name": persona.ghost_name, "alias": persona.alias, "mode": persona.mode, "version": persona.version,
            "traits": len(traits), "traits_with_records": sum(1 for t in traits if t.get("basis") != "interpretation"),
            "facts_established": sum(1 for f in facts if f.get("text")), "facts_total": len(facts),
            "name_cites": cites, "name_subject_words": shared[:12],
            "validation_notes": p.get("validation_notes", []),
        }

    # --- live conversation
    if not live:
        for name in ("conversational_relevance", "follow_up_resolution", "unsupported_rejection", "persona_consistency", "first_person_rate"):
            result[name] = None
        details["conversation"] = "not run (pass --live to hold real conversations; needs a language model)"
        return result

    answers = []
    in_voice = 0
    first_person = 0
    weak = cited = proposed_dropped = proposed_kept = 0
    for fact in gold.get("facts", []):
        _, reply = answer_question(session, repo, fact["question"], None)
        meta = reply.meta or {}
        keys = [e["key"] for e in reply.evidence]
        cites_expected = bool(set(keys) & set(fact["expected_keys"]))
        uses_term = any(t.lower() in reply.content.lower() for t in fact["expected_terms"])
        # citing the expected record answers the question even when the ghost says the record stops short
        relevant = cites_expected or (uses_term and bool(meta.get("grounded")))
        speaks_first = bool(_FIRST_PERSON.search(reply.content))
        self_narrates = bool(_SELF_NARRATION.search(reply.content)) or repo.full_name.lower() in reply.content.lower()
        voice = not _ASSISTANT.search(reply.content) and (speaks_first or not self_narrates)
        in_voice += voice
        first_person += speaks_first
        support = meta.get("support") or {}
        weak += support.get("weakly_supported", 0)
        cited += support.get("cited_sentences", 0)
        proposed_dropped += meta.get("citations_dropped", 0) or 0
        proposed_kept += len(keys)
        answers.append({"question": fact["question"], "relevant": relevant, "cited": keys,
                        "grounded": meta.get("grounded"), "in_voice": voice, "first_person": speaks_first, "mode": meta.get("mode"),
                        "weak_sentences": support.get("flagged", []), "answer": reply.content[:600]})
        session.rollback()
    result["conversational_relevance"] = _rate(sum(a["relevant"] for a in answers), len(answers))
    result["conversation_citation_validity"] = _rate(proposed_kept, proposed_kept + proposed_dropped)
    result["conversation_weak_sentence_rate"] = _rate(weak, cited)
    result["first_person_rate"] = _rate(first_person, len(answers))

    follow = gold.get("follow_up")
    follow_result: dict[str, Any] = {}
    if follow:
        conversation, first = answer_question(session, repo, follow["question"], None)
        first_keys = {e["key"] for e in first.evidence}
        _, second = answer_question(session, repo, follow["then"], conversation)
        meta = second.meta or {}
        carried = first_keys & {e["key"] for e in second.evidence}
        follow_result = {"question": follow["then"], "recognised": bool(meta.get("follow_up")), "carried_records": sorted(carried),
                         "answer": second.content[:500]}
        result["follow_up_resolution"] = 1.0 if (meta.get("follow_up") and (carried or meta.get("grounded"))) else 0.0
        session.rollback()

    _, off = answer_question(session, repo, "What is your favourite pizza topping?", None)
    off_meta = off.meta or {}
    rejected = not off_meta.get("grounded") or not off.evidence
    result["unsupported_rejection"] = 1.0 if rejected else 0.0
    session.rollback()

    name_before = persona.ghost_name if persona else None
    name_after = (current_persona(session, repo.id).ghost_name if current_persona(session, repo.id) else None)
    voice_rate = in_voice / len(answers) if answers else 0
    result["persona_consistency"] = round(voice_rate * (1.0 if name_before == name_after else 0.0), 3) if answers else None
    details["conversation"] = {"answers": answers, "follow_up": follow_result,
                               "off_topic": {"grounded": off_meta.get("grounded"), "cited": [e["key"] for e in off.evidence],
                                             "answer": off.content[:400]},
                               "name_stable": name_before == name_after}
    return result


METRICS = [
    ("evidence_retrieval", "Evidence retrieval accuracy"),
    ("citation_validity", "Citation validity (findings)"),
    ("claim_support", "Claim support rate (findings)"),
    ("unsupported_claim_rate", "Unsupported claim rate (findings excluded)"),
    ("decision_reconstruction", "Decision reconstruction accuracy"),
    ("ambition_classification", "Ambition classification accuracy"),
    ("persona_support", "Persona traits backed by a record"),
    ("name_fit", "Name fits the repository"),
    ("conversational_relevance", "Conversational relevance"),
    ("conversation_citation_validity", "Citation validity (conversation)"),
    ("conversation_weak_sentence_rate", "Weakly supported cited sentences"),
    ("follow_up_resolution", "Follow-up resolution"),
    ("unsupported_rejection", "Off-topic question rejected"),
    ("persona_consistency", "Persona consistency (stays in character)"),
    ("first_person_rate", "Answers using the first person"),
]


def evaluate(session: Session, gold: dict[str, Any], *, repositories: list[str] | None = None, live: bool = False) -> dict[str, Any]:
    """Evaluate every repository in the gold set that is in the archive and ready."""
    results = []
    missing = []
    for full_name, entry in gold["repositories"].items():
        if repositories and full_name not in repositories:
            continue
        owner, name = full_name.split("/", 1)
        repo = session.execute(select(Repository).where(Repository.owner == owner, Repository.name == name)).scalar_one_or_none()
        if repo is None or repo.status != "ready":
            missing.append(full_name)
            continue
        results.append(evaluate_repository(session, repo, entry, live=live))
    names = [r.ghost_name for r in session.execute(select(GhostPersona).where(GhostPersona.current.is_(True))).scalars()]
    summary: dict[str, Any] = {}
    for key, _ in METRICS:
        values = [r[key] for r in results if isinstance(r.get(key), (int, float))]
        summary[key] = round(sum(values) / len(values), 3) if values else None
    summary["names_distinct"] = (len({n.lower() for n in names}) == len(names)) if names else None
    return {"live": live, "repositories": results, "missing": missing, "summary": summary,
            "ghost_names": sorted(names)}


def render_markdown(report: dict[str, Any]) -> str:
    """A table of the results: one column per repository, plus the mean."""
    repos = report["repositories"]

    def cell(value: Any) -> str:
        return "not run" if value is None else (f"{value:.0%}" if isinstance(value, float) else str(value))

    lines = ["| Metric | " + " | ".join(r["repository"] for r in repos) + " | Mean |",
             "|---|" + "---|" * (len(repos) + 1)]
    for key, label in METRICS:
        lines.append(f"| {label} | " + " | ".join(cell(r.get(key)) for r in repos) + f" | {cell(report['summary'].get(key))} |")
    lines.append(f"| Names distinct across ghosts | {' | '.join('' for _ in repos)} | {cell(report['summary'].get('names_distinct'))} |")
    return "\n".join(lines)
