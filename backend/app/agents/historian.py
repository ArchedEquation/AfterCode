"""Agent 1 - the Historian: reconstructs the project's chronology."""

from __future__ import annotations

from collections import Counter

from app.agents.base import AgentResult, PromptBuilder, clip, execute, system_prompt
from app.agents.contracts import HistorianOutput, MilestoneFinding
from app.agents.dataset import Dataset, Evidence
from app.config import Settings
from app.llm.base import LLMClient

NAME = "historian"

TASK = """\
Reconstruct the chronology of this repository.
- Identify the milestones that mattered: the origin, notable releases, turning points, distinct \
development phases, long quiet periods, and the last observed activity.
- A "phase" needs a date and an end_date. An "inactivity" entry is a gap in the record; state its \
length and nothing about its cause unless a record explains it.
- `description` states what the records show. `interpretation` is optional and is your reading of \
why the moment matters to the project's history; it must still be supportable from the evidence.
- chronology_summary: 3 to 6 sentences narrating the arc from first to last record.
Aim for 8 to 20 milestones for an active project, fewer for a small one."""


def _yearly(ds: Dataset) -> list[tuple[str, int, int]]:
    commits: Counter[str] = Counter()
    authors: Counter[str] = Counter()
    for row in ds.history.get("activity", []):
        year = row["month"][:4]
        commits[year] += row["commits"]
        authors[year] = max(authors[year], row["authors"])
    return [(y, commits[y], authors[y]) for y in sorted(commits)]


def build_prompt(ds: Dataset, settings: Settings) -> str:
    pb = PromptBuilder(settings.agent_context_char_budget)
    meta = ds.evidence.get("repo:metadata")
    if meta:
        pb.section("Repository record [repo:metadata]", meta.content.splitlines())
    pb.section(
        "Commits per year (commits, peak authors in a month)",
        [f"{y}: {c} commits, up to {a} authors/month" for y, c, a in _yearly(ds)],
    )
    pb.section(
        "Gaps between consecutive commits (computed)",
        [
            f"{g['days']} days with no commits: {g['start'][:10]} -> {g['end'][:10]} "
            f"(last before: [{g['before']}], first after: [{g['after']}])"
            for g in ds.history.get("gaps", [])
        ],
    )
    releases = sorted(ds.by_type("release"), key=lambda e: e.date)
    pb.section("Releases and tags", [e.line() for e in releases[:60]], share=0.12)
    pb.section("Source tree changes (computed from diffs)",
               [f"{e.line()} - {clip(e.content, 220)}" for e in ds.by_type("architecture_change")[:40]],
               share=0.15)
    deps = sorted(ds.by_type("dependency_change"), key=lambda e: e.date)
    pb.section("Dependency changes (computed from manifest diffs)", [e.line(200) for e in deps[:50]],
               share=0.15)
    threads = sorted(ds.by_type("issue", "pull_request"), key=lambda e: -e.meta.get("comments", 0))
    pb.section(
        "Most discussed issues and pull requests",
        [f"{e.line()} [{e.meta.get('state')}, {e.meta.get('comments', 0)} comments]" for e in threads[:40]],
        share=0.2,
    )
    commits = ds.top_commits(140)
    pb.section(
        "Most prominent commits, chronological (first and last commits are always included)",
        [
            f"{e.line()} ({e.meta.get('files_changed', 0)} files, +{e.meta.get('additions', 0)}"
            f"/-{e.meta.get('deletions', 0)})"
            for e in commits
        ],
    )
    return (
        f"Repository under investigation: {ds.full_name}\n\n{pb.render()}\n\n"
        "Produce the chronology now."
    )


def _milestone(title: str, date: str, kind: str, description: str, evidence: list[str], *,
               classification: str = "EXPLICIT", confidence: float = 0.9, end_date: str | None = None,
               reasoning: str = "") -> MilestoneFinding:
    return MilestoneFinding(
        title=title, date=date, end_date=end_date, kind=kind, description=description,  # type: ignore[arg-type]
        interpretation=None, classification=classification, confidence=confidence,  # type: ignore[arg-type]
        evidence_ids=evidence, contradicting_evidence_ids=[], reasoning=reasoning,
    )


def _spread(items: list[Evidence], limit: int) -> list[Evidence]:
    if len(items) <= limit:
        return items
    step = (len(items) - 1) / (limit - 1)
    return [items[round(i * step)] for i in range(limit)]


def deterministic(ds: Dataset) -> HistorianOutput:
    """Chronology from recorded facts only: no interpretation is added."""
    milestones: list[MilestoneFinding] = []
    commits = ds.commits()
    sentences: list[str] = []

    if commits:
        first, last = commits[0], commits[-1]
        milestones.append(_milestone(
            "First recorded commit", first.date, "origin",
            f"The earliest commit in the recovered history is \"{clip(first.title, 140)}\" by "
            f"{first.actor or 'an unnamed author'} on {first.date}.",
            [first.key, "repo:metadata"], confidence=0.97,
        ))
        sentences.append(
            f"{ds.full_name}'s recorded history runs from {first.date} to {last.date} across "
            f"{len(commits)} commits."
        )

    releases = sorted(ds.by_type("release"), key=lambda e: e.date)
    for rel in _spread(releases, 8):
        notes = "" if rel.meta.get("kind") == "git_tag" else f" {clip(rel.content, 240)}"
        milestones.append(_milestone(
            rel.title, rel.date, "release",
            f"{rel.title} was published on {rel.date}.{notes}".strip(), [rel.key], confidence=0.95,
        ))
    if releases:
        sentences.append(
            f"{len(releases)} releases or tags were found, from {releases[0].title} ({releases[0].date}) "
            f"to {releases[-1].title} ({releases[-1].date})."
        )

    arch = sorted(ds.by_type("architecture_change"), key=lambda e: e.date)
    for change in _spread(arch, 6):
        milestones.append(_milestone(
            change.title, change.date, "turning_point", clip(change.content, 400),
            [change.key] + [e.target for e in ds.edges_from(change.key, "INTRODUCED_BY")][:1],
            confidence=0.85,
        ))

    years = _yearly(ds)
    if len(years) > 1:
        peak_year, peak_commits, _ = max(years, key=lambda y: y[1])
        in_year = [c for c in commits if c.date.startswith(peak_year)]
        if in_year:
            ranked = sorted(in_year, key=lambda e: -e.meta.get("significance", 0))[:3]
            milestones.append(_milestone(
                f"Busiest year: {peak_year}", in_year[0].date, "phase",
                f"{peak_commits} of {len(commits)} recorded commits are dated {peak_year}, more than "
                "any other year.",
                [c.key for c in ranked], classification="INFERRED", confidence=0.8,
                end_date=in_year[-1].date,
                reasoning="Derived by counting commit dates per calendar year.",
            ))
            sentences.append(f"Commit activity peaked in {peak_year} with {peak_commits} commits.")

    gaps = sorted(ds.history.get("gaps", []), key=lambda g: -g["days"])[:3]
    for gap in gaps:
        milestones.append(_milestone(
            f"{gap['days']} days without commits", gap["start"][:10], "inactivity",
            f"No commits are recorded between {gap['start'][:10]} and {gap['end'][:10]} "
            f"({gap['days']} days). The records do not state a reason.",
            [gap["before"], gap["after"]], classification="INFERRED", confidence=0.9,
            end_date=gap["end"][:10],
            reasoning="Computed from the dates of two consecutive commits; the cause is not recorded.",
        ))
    if gaps:
        sentences.append(f"The longest gap between commits lasted {gaps[0]['days']} days.")

    if commits:
        last = commits[-1]
        archived = ds.github.get("archived")
        milestones.append(_milestone(
            "Last recorded commit", last.date, "last_activity",
            f"The most recent commit is \"{clip(last.title, 140)}\" by "
            f"{last.actor or 'an unnamed author'} on {last.date}."
            + (" GitHub marks the repository as archived." if archived else ""),
            [last.key, "repo:metadata"], confidence=0.97,
        ))
        if archived:
            sentences.append("The repository is archived on GitHub.")

    milestones.sort(key=lambda m: m.date)
    return HistorianOutput(chronology_summary=" ".join(sentences), milestones=milestones)


def run(ds: Dataset, llm: LLMClient | None, settings: Settings) -> AgentResult[HistorianOutput]:
    return execute(
        NAME, llm=llm,
        system=system_prompt("the Historian", TASK),
        user=lambda: build_prompt(ds, settings),
        schema=HistorianOutput,
        deterministic=lambda: deterministic(ds),
    )
