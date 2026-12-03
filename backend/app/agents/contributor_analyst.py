"""Agent 4 - the Contributor Analyst: who did what, where, and when.

Reports recorded activity only. It never infers motives, feelings or personal
circumstances, and it never speaks *as* a contributor.
"""

from __future__ import annotations

from collections import Counter, defaultdict

from app.agents.base import AgentResult, PromptBuilder, execute, system_prompt
from app.agents.contracts import ContributorFinding, ContributorOutput, Observation
from app.agents.dataset import Dataset, Evidence, Person
from app.config import Settings
from app.llm.base import LLMClient

NAME = "contributor_analyst"

TASK = """\
Reconstruct contributor activity from the records.
- contributors: the people who shaped the project - what they worked on (focus_areas are \
directories or topics), and when they were active. Use the name exactly as given.
- collaboration_patterns: recurring reviewers, pairs who review each other, hand-offs visible in \
the record.
- activity_shifts: changes in who was active over time (arrivals, departures from the record, \
changes in volume).
- concentration: areas where one person authored most of the work.
- summary: 2 to 4 sentences.
Strictly describe recorded activity. Do not speculate about anyone's reasons, feelings, employer, \
skill, or life. "Stopped appearing in the commit record after 2019" is acceptable; "lost \
interest" is not. Automated accounts (bots) should be identified as such, not treated as people."""


def _person_commits(ds: Dataset) -> dict[str, list[Evidence]]:
    by_person: dict[str, list[Evidence]] = defaultdict(list)
    for event in ds.events:
        if event.event_type == "commit" and event.actor_key and event.evidence_key in ds.evidence:
            by_person[event.actor_key].append(ds.evidence[event.evidence_key])
    return by_person


def _citations(commits: list[Evidence], n: int = 4) -> list[str]:
    if not commits:
        return []
    picks = [commits[0], commits[-1]]
    picks += sorted(commits, key=lambda e: -e.meta.get("significance", 0))[: max(0, n - 2)]
    return list(dict.fromkeys(e.key for e in picks))


def _span(p: Person) -> str:
    first = p.first_activity_at.date().isoformat() if p.first_activity_at else "?"
    last = p.last_activity_at.date().isoformat() if p.last_activity_at else "?"
    return f"{first} to {last}"


def build_prompt(ds: Dataset, settings: Settings) -> str:
    pb = PromptBuilder(settings.agent_context_char_budget)
    commits_by = _person_commits(ds)
    total = sum(p.commit_count for p in ds.people) or 1
    lines = []
    for p in ds.people[:40]:
        m = p.meta
        mods = ", ".join(f"{x['module']} ({x['commits']})" for x in m.get("top_modules", [])[:5])
        cites = " ".join(f"[{k}]" for k in _citations(commits_by.get(p.identity_key, [])))
        lines.append(
            f"{p.label}{' [BOT]' if m.get('is_bot') else ''}: {p.commit_count} commits "
            f"({p.commit_count * 100 // total}%), active {_span(p)}, {m.get('active_months', 0)} active "
            f"months, +{m.get('additions', 0)}/-{m.get('deletions', 0)} lines; directories: {mods or 'n/a'}; "
            f"issues opened {m.get('issues_opened', 0)}, PRs opened {m.get('prs_opened', 0)} "
            f"(merged {m.get('prs_merged', 0)}), review comments {m.get('reviews', 0)}. Commits to cite: {cites}"
        )
    pb.section(f"Contributors ({len(ds.people)} identities, {total} commits total)", lines, share=0.55)
    pb.section(
        "Review activity (reviewer -> author, review comments)",
        [f"{p.label} reviewed {r['login']}: {r['comments']} comments"
         for p in ds.people for r in p.meta.get("reviewed_authors", [])][:60],
        share=0.2,
    )
    prs = [e for e in ds.by_type("pull_request") if e.meta.get("reviewers")]
    pb.section("Pull requests with recorded reviewers",
               [f"{e.line(120)} reviewers: {', '.join(e.meta['reviewers'])}" for e in prs[:60]], share=0.4)
    per_year: dict[str, set[str]] = defaultdict(set)
    for event in ds.events:
        if event.event_type == "commit" and event.actor_key:
            per_year[str(event.timestamp.year)].add(event.actor_key)
    pb.section("Distinct commit authors per year",
               [f"{y}: {len(a)}" for y, a in sorted(per_year.items())])
    return (
        f"Repository under investigation: {ds.full_name}\n\n{pb.render()}\n\n"
        "Produce the contributor reconstruction now."
    )


def deterministic(ds: Dataset) -> ContributorOutput:
    commits_by = _person_commits(ds)
    humans = [p for p in ds.people if not p.meta.get("is_bot")]
    total = sum(p.commit_count for p in ds.people) or 1
    authors = [p for p in humans if p.commit_count > 0]

    findings: list[ContributorFinding] = []
    for p in authors[:10]:
        cites = _citations(commits_by.get(p.identity_key, []))
        if not cites:
            continue
        m = p.meta
        extras = []
        if m.get("prs_opened"):
            extras.append(f"opened {m['prs_opened']} pull requests ({m.get('prs_merged', 0)} merged)")
        if m.get("reviews"):
            extras.append(f"left {m['reviews']} review comments")
        findings.append(ContributorFinding(
            contributor=p.label,
            role_summary=(
                f"Authored {p.commit_count} of {total} recorded commits "
                f"({p.commit_count * 100 // total}%) between {_span(p).replace(' to ', ' and ')}"
                + (", and " + ", ".join(extras) if extras else "") + "."
            ),
            focus_areas=[x["module"] for x in m.get("top_modules", [])[:4]],
            active_from=p.first_activity_at.date().isoformat() if p.first_activity_at else None,
            active_to=p.last_activity_at.date().isoformat() if p.last_activity_at else None,
            classification="EXPLICIT", confidence=0.92, evidence_ids=cites, reasoning="",
        ))

    concentration: list[Observation] = []
    if authors:
        lead = authors[0]
        share = lead.commit_count * 100 // total
        concentration.append(Observation(
            title=f"{lead.label} authored {share}% of commits",
            description=f"{lead.commit_count} of {total} recorded commits carry this author's name; "
                        f"{len(authors)} distinct human authors appear in the commit record.",
            classification="INFERRED", confidence=0.9,
            evidence_ids=_citations(commits_by.get(lead.identity_key, [])),
            contradicting_evidence_ids=[],
            reasoning="Computed by counting commits per author identity.",
        ))

    collaboration: list[Observation] = []
    prs = ds.by_type("pull_request")
    pairs: Counter[tuple[str, str]] = Counter()
    pair_prs: dict[tuple[str, str], list[str]] = defaultdict(list)
    for pr in prs:
        for reviewer in pr.meta.get("reviewers", []):
            if pr.actor:
                pairs[(reviewer, pr.actor)] += 1
                pair_prs[(reviewer, pr.actor)].append(pr.key)
    for (reviewer, author), n in pairs.most_common(5):
        collaboration.append(Observation(
            title=f"{reviewer} reviewed pull requests by {author}",
            description=f"{reviewer} left review comments on {n} pull request(s) opened by {author}.",
            classification="EXPLICIT", confidence=0.9, evidence_ids=pair_prs[(reviewer, author)][:5],
            contradicting_evidence_ids=[], reasoning="",
        ))

    shifts: list[Observation] = []
    per_year: dict[int, set[str]] = defaultdict(set)
    year_commit: dict[int, list[str]] = defaultdict(list)
    for event in ds.events:
        if event.event_type == "commit" and event.actor_key and event.evidence_key:
            per_year[event.timestamp.year].add(event.actor_key)
            year_commit[event.timestamp.year].append(event.evidence_key)
    if len(per_year) > 1:
        peak = max(per_year, key=lambda y: len(per_year[y]))
        final = max(per_year)
        shifts.append(Observation(
            title=f"Most authors were active in {peak}",
            description="Distinct commit authors per year: "
                        + ", ".join(f"{y}: {len(a)}" for y, a in sorted(per_year.items())) + ".",
            classification="INFERRED", confidence=0.88,
            evidence_ids=[year_commit[peak][0], year_commit[final][-1]],
            contradicting_evidence_ids=[],
            reasoning="Computed by counting distinct author identities on commits per calendar year.",
        ))

    bots = [p.label for p in ds.people if p.meta.get("is_bot")]
    summary = (
        f"{len(authors)} human author identities appear across {total} commits"
        + (f"; {authors[0].label} is the most frequent author" if authors else "")
        + (f". Automated accounts present: {', '.join(bots[:4])}" if bots else "")
        + "."
    )
    return ContributorOutput(summary=summary, contributors=findings,
                             collaboration_patterns=collaboration, activity_shifts=shifts,
                             concentration=concentration)


def run(ds: Dataset, llm: LLMClient | None, settings: Settings) -> AgentResult[ContributorOutput]:
    return execute(
        NAME, llm=llm,
        system=system_prompt("the Contributor Analyst", TASK),
        user=lambda: build_prompt(ds, settings),
        schema=ContributorOutput,
        deterministic=lambda: deterministic(ds),
    )
