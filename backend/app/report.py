"""Downloadable archaeological report (Markdown), assembled from stored findings.

Every finding is printed with its classification and links to the original
sources, so the report can be checked without the application.
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.serializers import claims_by_id, claims_by_subject
from app.models import Ambition, Contributor, Decision, EvidenceSource, GhostProfile, Milestone, Repository, utcnow
from app.persona import current_persona
from app.schemas import ClaimOut


def _sources(claim: ClaimOut | None, limit: int = 6) -> str:
    if claim is None or not claim.evidence:
        return "_no linked evidence_"
    parts = []
    for e in claim.evidence[:limit]:
        marker = " (contradicts)" if e.relationship == "contradicts" else ""
        parts.append(f"[{e.key}]({e.url}){marker}")
    more = f" +{len(claim.evidence) - limit} more" if len(claim.evidence) > limit else ""
    return ", ".join(parts) + more


def _badge(claim: ClaimOut | None) -> str:
    if claim is None:
        return "`UNLINKED`"
    contested = " · contested" if claim.contested else ""
    return f"`{claim.classification}` · {claim.status} · confidence {claim.confidence:.2f}{contested}"


def build_report(session: Session, repo: Repository) -> str:
    ghost = session.execute(select(GhostProfile).where(GhostProfile.repository_id == repo.id)).scalar_one()
    meta = ghost.personality_metadata or {}
    analysis = meta.get("analysis", {})
    stats = (repo.meta or {}).get("history", {}).get("stats", {})
    out: list[str] = []
    add = out.append

    persona = current_persona(session, repo.id)
    profile = (persona.profile or {}) if persona else {}
    add(f"# Digital Legacy Report: {persona.ghost_name + ' — ' if persona else ''}{repo.full_name}")
    add("")
    add(f"> {ghost.identity}")
    add("")
    add(f"- Repository: <{repo.repository_url}>")
    add(f"- Report generated: {utcnow().date().isoformat()} · investigation completed: "
        f"{repo.ingested_at.date().isoformat() if repo.ingested_at else 'n/a'}")
    add(f"- Analysis mode: **{analysis.get('mode', 'unknown')}**"
        + (f" ({analysis.get('provider')}: {analysis.get('model')})" if analysis.get("model") else
           " (no language model; findings are deterministic extractions from the records)"))
    add(f"- Records examined: {stats.get('commits', 0)} commits, {stats.get('issues', 0)} issues, "
        f"{stats.get('pull_requests', 0)} pull requests, {stats.get('releases', 0)} releases, "
        f"{stats.get('evidence', 0)} evidence sources, {stats.get('relationships', 0)} documented links")
    add("")
    add("**How to read this report.** `EXPLICIT` findings are stated directly by a cited record. "
        "`INFERRED` findings are derived from several records, with the reasoning given. "
        "`SPECULATIVE` items are hypotheses and are never presented as fact. A finding is *verified* "
        "when its citations resolve to stored evidence and the classification rules hold; that check "
        "is deterministic. Findings with no resolvable evidence were excluded "
        f"({analysis.get('excluded_findings', 0)} in this run).")
    add("")

    if persona:
        urls = dict(session.execute(
            select(EvidenceSource.external_id, EvidenceSource.source_url).where(EvidenceSource.repository_id == repo.id)
        ).all())

        def linked(ids: list[str]) -> str:
            found = [f"[{k}]({urls[k]})" for k in ids if k in urls]
            return " · sources: " + ", ".join(found) if found else ""

        add("## The ghost")
        add("")
        add(f"**{persona.ghost_name}**" + (f" (“{persona.alias}”)" if persona.alias else "") + f" — {profile.get('archetype', '')}")
        add("")
        add(f"> “{profile.get('introduction', '')}”")
        add("")
        add(f"*The name:* {profile.get('name_meaning', '')} {profile.get('name_rationale', '')}{linked(profile.get('name_evidence_ids', []))}")
        add("")
        add("The ghost's character is a creative interpretation of the record, not a portrait of anyone who worked on "
            "the project. Each trait is marked *documented* (a record states it), *inferred* (it follows from records) "
            f"or *interpretation*. Composed {'with ' + persona.model if persona.mode == 'llm' and persona.model else 'by rule (evidence only)'}, "
            f"version {persona.version}.")
        add("")
        add(profile.get("self_introduction", ""))
        add("")
        for group, title in (("temperament", "Temperament"), ("obsessions", "Recurring obsessions"),
                             ("strengths", "Technical strengths"), ("weaknesses", "Historical weaknesses")):
            traits = profile.get(group) or []
            if not traits:
                continue
            add(f"**{title}**")
            add("")
            for t in traits:
                add(f"- *{t['label']}* ({t['basis']}): {t['explanation']}{linked(t.get('evidence_ids', []))}")
            add("")
        add(f"**How it speaks:** {profile.get('communication_style', '')} **Humour:** {profile.get('humour_style', '')}")
        add("")
        add(f"**Signature expression:** “{profile.get('signature_expression', '')}”")
        add("")
        add("**Defining moments**")
        add("")
        for key, title in (("greatest_achievement", "Greatest achievement"), ("significant_challenge", "Most significant challenge"),
                           ("turning_point", "Most interesting turning point"), ("surprising_discovery", "Most surprising discovery"),
                           ("unfinished_ambition", "Unfinished ambition"), ("defining_characteristic", "Defining characteristic")):
            fact = profile.get(key) or {}
            if fact.get("text"):
                add(f"- *{title}: {fact.get('title') or ''}* — {fact['text']}{linked(fact.get('evidence_ids', []))}")
            else:
                add(f"- *{title}:* not established by the record.")
        add("")
        if profile.get("uncertainties"):
            add("**What the record cannot tell:** " + " ".join(profile["uncertainties"]))
            add("")

    add("## Biography")
    add("")
    add(ghost.biography or "_No biography was generated._")
    add("")
    if ghost.development_personality:
        add(f"**How it was built:** {ghost.development_personality}")
        add("")

    add("## Identity")
    add("")
    attr_claims = claims_by_id(session, repo.id, [a["claim_id"] for a in meta.get("attributes", [])])
    for attr in meta.get("attributes", []):
        claim = attr_claims.get(attr["claim_id"])
        add(f"### {attr['title']}")
        add("")
        add(attr["text"])
        add("")
        add(f"{_badge(claim)}  ")
        add(f"Sources: {_sources(claim)}")
        if claim and claim.reasoning:
            add(f"  \nReasoning: {claim.reasoning}")
        add("")

    add("## Timeline of milestones")
    add("")
    m_claims = claims_by_subject(session, repo.id, "milestone")
    for m in session.execute(
        select(Milestone).where(Milestone.repository_id == repo.id).order_by(Milestone.milestone_date)
    ).scalars():
        date = m.milestone_date.date().isoformat() if m.milestone_date else "undated"
        end = f" → {m.end_date.date().isoformat()}" if m.end_date else ""
        add(f"- **{date}{end} — {m.title}** ({m.kind}). {m.description}")
        if m.interpretation:
            add(f"  - Interpretation: {m.interpretation}")
        add(f"  - {_badge(m_claims.get(m.id))} · Sources: {_sources(m_claims.get(m.id))}")
    add("")

    add("## Engineering decisions")
    add("")
    d_claims = claims_by_subject(session, repo.id, "decision")
    decisions = session.execute(
        select(Decision).where(Decision.repository_id == repo.id).order_by(Decision.decided_at)
    ).scalars().all()
    if not decisions:
        add("_No decisions could be reconstructed from the recovered records._")
        add("")
    for d in decisions:
        claim = d_claims.get(d.id)
        date = d.decided_at.date().isoformat() if d.decided_at else "undated"
        add(f"### {d.title}")
        add("")
        add(f"*{d.decision_type.replace('_', ' ')} · {d.explicit_or_inferred} · {date}*")
        add("")
        add(f"- **Context:** {d.problem_context}")
        add(f"- **Decision:** {d.decision_summary}")
        for alt in d.alternatives or []:
            add(f"- **Alternative ({alt.get('status')}):** {alt.get('name')} — {alt.get('description')}")
        add(f"- **Observed implementation:** {d.observed_implementation}")
        add(f"- **Known outcome:** {d.outcome}")
        add(f"- {_badge(claim)} · Sources: {_sources(claim)}")
        if claim and claim.reasoning:
            add(f"- Reasoning: {claim.reasoning}")
        add("")

    add("## Lost ambitions")
    add("")
    if meta.get("ambitions_summary"):
        add(meta["ambitions_summary"])
        add("")
    a_claims = claims_by_subject(session, repo.id, "ambition")
    for a in session.execute(
        select(Ambition).where(Ambition.repository_id == repo.id).order_by(Ambition.status, Ambition.title)
    ).scalars():
        claim = a_claims.get(a.id)
        add(f"- **{a.title}** — *{a.status.replace('_', ' ')}* (from {a.origin.replace('_', ' ')}). {a.description}")
        add(f"  - {_badge(claim)} · Sources: {_sources(claim)}")
    add("")

    architecture = meta.get("architecture", {})
    if architecture:
        add("## Architecture")
        add("")
        add(architecture.get("summary", ""))
        add("")
        arch_claims = claims_by_id(session, repo.id, [
            item["claim_id"] for group in ("patterns", "evolution", "coupling", "modules")
            for item in architecture.get(group, [])
        ])
        for group, title in (("patterns", "Patterns"), ("evolution", "Evolution"), ("coupling", "Coupling")):
            items = architecture.get(group, [])
            if not items:
                continue
            add(f"### {title}")
            add("")
            for item in items:
                date = f"{item['date']}: " if item.get("date") else ""
                add(f"- {date}**{item['title']}** — {item['description']} "
                    f"(Sources: {_sources(arch_claims.get(item['claim_id']), 3)})")
            add("")

    add("## Contributors")
    add("")
    if meta.get("contributors", {}).get("summary"):
        add(meta["contributors"]["summary"])
        add("")
    add("| Contributor | Commits | First activity | Last activity |")
    add("|---|---:|---|---|")
    for c in session.execute(
        select(Contributor).where(Contributor.repository_id == repo.id, Contributor.commit_count > 0)
        .order_by(Contributor.commit_count.desc()).limit(20)
    ).scalars():
        name = c.display_name.replace("|", "\\|") + (f" (@{c.github_login})" if c.github_login else "")
        first = c.first_activity_at.date().isoformat() if c.first_activity_at else ""
        last = c.last_activity_at.date().isoformat() if c.last_activity_at else ""
        add(f"| {name} | {c.commit_count} | {first} | {last} |")
    add("")
    add("_Contributor entries describe recorded activity only. Aftercode does not infer motives or "
        "personal circumstances._")
    add("")

    conflicts = analysis.get("conflicts", [])
    if conflicts:
        add("## Conflicts resolved against the evidence")
        add("")
        for c in conflicts:
            add(f"- {c.get('subject')}: agent said `{c.get('agent_value')}`, records show "
                f"`{c.get('evidence_value')}` — {c.get('resolution')}")
        add("")

    add("---")
    add("*Generated by Aftercode. Some software disappears. Its history shouldn't.*")
    return "\n".join(out) + "\n"
