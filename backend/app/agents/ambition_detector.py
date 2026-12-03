"""Agent 5 - the Ambition Detector: what the project meant to become.

Candidates are extracted deterministically from roadmaps, feature requests,
unmerged pull requests, GitHub milestones and TODO/stub markers. With an LLM
those candidates are merged into feature-level ambitions; without one, they are
reported as recorded.
"""

from __future__ import annotations

import re

from app.agents.base import AgentResult, PromptBuilder, clip, execute, system_prompt
from app.agents.contracts import AmbitionFinding, AmbitionOutput
from app.agents.dataset import Dataset, Evidence
from app.config import Settings
from app.llm.base import LLMClient

NAME = "ambition_detector"

TASK = """\
Discover the project's unfinished ambitions: features, directions and plans that were proposed, \
planned, started or only partly built.
- Merge related records into one ambition at the level of a feature or goal (not one per TODO).
- status must reflect the record: `proposed` (suggested, no commitment recorded), `planned` (on a \
roadmap, milestone or stated plan), `in_progress` (open work exists), `partially_implemented` \
(some code exists but markers, stubs or records show it is incomplete), `completed` (the record \
shows it shipped), `unverified` (the record is too thin to tell).
- source_evidence_ids: where the ambition was stated. implementation_evidence_ids: commits, pull \
requests or code markers showing work on it. If records disagree about whether it was finished, \
put the dissenting ones in contradicting_evidence_ids.
- related_code_paths: paths that appear in the evidence, or an empty list.
- Include a few `completed` ambitions only when they show what the project set out to do and did.
- summary: 2 to 4 sentences on what the project was reaching for.
Report historical plans only. Do not propose new features or predict what might have happened."""

_ROADMAP_HEADING = re.compile(
    r"road\s?map|to-?do|future|planned|plans?\b|coming soon|wish\s?list|ideas|not (?:yet )?"
    r"(?:implemented|supported)|upcoming|goals|next steps|missing", re.I)
_FEATURE_LABEL = re.compile(r"enhancement|feature|proposal|idea|rfc|roadmap|wish|improvement", re.I)
_FEATURE_TITLE = re.compile(r"^\s*(?:\[?(?:rfc|feature|proposal|idea)\]?[:\s]|feature request|add support for|support for|implement\b)", re.I)
_BULLET = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+(?:\[( |x|X)\]\s*)?(.+)$")


def roadmap_sections(ds: Dataset) -> list[Evidence]:
    out = []
    for e in ds.by_type("document"):
        heading = e.meta.get("heading")
        path = e.meta.get("path", "").lower()
        whole_doc_is_roadmap = heading is None and re.search(r"roadmap|todo|plan|future", path.rsplit("/", 1)[-1])
        if (heading and _ROADMAP_HEADING.search(heading)) or whole_doc_is_roadmap:
            out.append(e)
    return out


def roadmap_items(section: Evidence) -> list[tuple[str, str]]:
    """(item text, status) for each bullet in a roadmap section."""
    items = []
    for line in section.content.splitlines():
        if m := _BULLET.match(line):
            text = re.sub(r"[*_`]", "", m.group(2)).strip()
            if 8 <= len(text) <= 300:
                check = m.group(1)
                struck = text.startswith("~~")
                status = "completed" if (check in ("x", "X") or struck) else "planned"
                items.append((text.strip("~ "), status))
    return items


def feature_issues(ds: Dataset) -> list[Evidence]:
    rows = [
        e for e in ds.by_type("issue")
        if any(_FEATURE_LABEL.search(l) for l in e.meta.get("labels", [])) or _FEATURE_TITLE.search(e.title)
    ]
    rows.sort(key=lambda e: -e.meta.get("comments", 0))
    return rows


def unmerged_pulls(ds: Dataset) -> list[Evidence]:
    rows = [e for e in ds.by_type("pull_request") if e.meta.get("state") != "merged"]
    rows.sort(key=lambda e: -e.meta.get("comments", 0))
    return rows


def _resolving(ds: Dataset, key: str) -> list[str]:
    """Merged PRs or commits that the record says resolve/implement this item."""
    keys = []
    for edge in ds.edges_to(key, "RESOLVES", "IMPLEMENTS"):
        src = ds.evidence.get(edge.source)
        if src and (src.source_type == "commit" or src.meta.get("state") == "merged"):
            keys.append(edge.source)
    return keys


def issue_status(ds: Dataset, issue: Evidence) -> tuple[str, list[str], str]:
    """(status, implementation evidence, factual note) for a feature request."""
    state, reason = issue.meta.get("state"), issue.meta.get("state_reason")
    resolving = _resolving(ds, issue.key)
    if state == "open":
        if resolving:
            return "in_progress", resolving, "The issue is open, and commits or merged pull requests reference it as resolved."
        return "proposed", [], "The issue is still open."
    if reason == "not_planned":
        return "proposed", [], "The issue was closed as not planned."
    if resolving:
        return "completed", resolving, "The issue is closed and a commit or merged pull request resolves it."
    # GitHub marks every ordinary close as "completed", so the close alone proves nothing.
    return "unverified", [], (
        "The issue is closed, but no commit or merged pull request implementing it was recovered."
    )


def build_prompt(ds: Dataset, settings: Settings) -> str:
    pb = PromptBuilder(settings.agent_context_char_budget)
    pb.section("Roadmap and plan sections from documentation",
               [f"[{e.key}] ({e.title})\n{clip(e.content, 2500)}\n" for e in roadmap_sections(ds)[:12]],
               share=0.3)
    lines = []
    for e in feature_issues(ds)[:40]:
        status, impl, note = issue_status(ds, e)
        lines.append(
            f"{e.line()} [labels: {', '.join(e.meta.get('labels', [])[:5])}; {e.meta.get('comments', 0)} "
            f"comments] {note} {' '.join(f'[{k}]' for k in impl[:3])}\n    {clip(e.meta.get('body', ''), 420)}"
        )
    pb.section("Feature requests and proposals (issues)", lines, share=0.4)
    pb.section(
        "Pull requests that were never merged",
        [f"{e.line()} [state: {e.meta.get('state')}; {e.meta.get('comments', 0)} comments]\n"
         f"    {clip(e.meta.get('body', ''), 380)}" for e in unmerged_pulls(ds)[:25]],
        share=0.35,
    )
    pb.section("GitHub milestones", [f"[{e.key}] {clip(e.content, 400)}" for e in ds.by_type("milestone")[:20]],
               share=0.2)
    markers = ds.by_type("todo")
    stubs = [e for e in markers if e.meta.get("kind") == "stub"]
    others = [e for e in markers if e.meta.get("kind") != "stub"]
    pb.section("Unimplemented code paths (stub markers at HEAD)",
               [f"[{e.key}] {clip(e.meta.get('text', ''), 200)}" for e in stubs[:40]], share=0.3)
    pb.section(f"TODO / FIXME comments at HEAD ({ds.history.get('code', {}).get('todo_total', len(markers))} found in total)",
               [f"[{e.key}] {clip(e.meta.get('text', ''), 200)}" for e in others[:80]], share=0.6)
    readme = ds.evidence.get("doc:README.md")
    if readme:
        pb.section("README (opening) [doc:README.md]", [clip(readme.content, 2000)])
    return (
        f"Repository under investigation: {ds.full_name}\n\n{pb.render()}\n\n"
        "Produce the list of ambitions now."
    )


def _finding(title: str, description: str, status: str, origin: str, sources: list[str], *,
             impl: list[str] | None = None, paths: list[str] | None = None, confidence: float = 0.85,
             classification: str = "EXPLICIT", reasoning: str = "") -> AmbitionFinding:
    return AmbitionFinding(
        title=clip(title, 140), description=description, status=status, origin=origin,  # type: ignore[arg-type]
        classification=classification, confidence=confidence, source_evidence_ids=sources,  # type: ignore[arg-type]
        implementation_evidence_ids=impl or [], contradicting_evidence_ids=[],
        related_code_paths=paths or [], reasoning=reasoning,
    )


def deterministic(ds: Dataset) -> AmbitionOutput:
    ambitions: list[AmbitionFinding] = []

    for section in roadmap_sections(ds):
        path = section.meta.get("path", "")
        origin = "readme_roadmap" if path.lower().startswith("readme") else "documentation"
        for text, status in roadmap_items(section)[:12]:
            ambitions.append(_finding(
                text,
                f"Listed under \"{section.meta.get('heading') or path}\" in {path}"
                + (" and marked as done there." if status == "completed" else "."),
                status, origin, [section.key], confidence=0.85,
            ))
        if len(ambitions) >= 30:
            break

    for issue in feature_issues(ds)[:15]:
        status, impl, note = issue_status(ds, issue)
        ambitions.append(_finding(
            issue.title,
            f"Requested in issue #{issue.meta.get('number')} on {issue.date} "
            f"({issue.meta.get('comments', 0)} comments). {note}",
            status, "issue", [issue.key], impl=impl,
            confidence=0.9 if status != "unverified" else 0.5,
            classification="INFERRED" if impl else "EXPLICIT",
            reasoning="Status derived from the issue state and the commits or pull requests that reference it."
            if impl else "",
        ))

    for pr in unmerged_pulls(ds)[:10]:
        is_open = pr.meta.get("state") == "open"
        ambitions.append(_finding(
            pr.title,
            f"Pull request #{pr.meta.get('number')} opened {pr.date} "
            + ("is still open and unmerged." if is_open else "was closed without being merged."),
            "in_progress" if is_open else "proposed", "unmerged_pull_request", [pr.key],
            impl=[pr.key], confidence=0.88,
        ))

    for ms in ds.by_type("milestone")[:8]:
        open_n, closed_n = ms.meta.get("open_issues", 0), ms.meta.get("closed_issues", 0)
        if ms.meta.get("state") == "closed" and open_n == 0:
            status = "completed"
        elif closed_n and open_n:
            status = "in_progress"
        else:
            status = "planned"
        ambitions.append(_finding(
            f"Milestone: {ms.title}",
            f"GitHub milestone \"{ms.title}\" is {ms.meta.get('state')} with {open_n} open and "
            f"{closed_n} closed items.",
            status, "milestone", [ms.key],
            impl=[e.source for e in ds.edges_to(ms.key, "REFERENCES")][:6], confidence=0.85,
        ))

    markers = ds.by_type("todo")
    for stub in [e for e in markers if e.meta.get("kind") == "stub"][:8]:
        path = stub.meta.get("path", "")
        ambitions.append(_finding(
            f"Unimplemented code path in {path}",
            f"{path} line {stub.meta.get('line')} contains a not-implemented marker: "
            f"`{clip(stub.meta.get('text', ''), 160)}`",
            "partially_implemented", "partial_implementation", [stub.key], paths=[path], confidence=0.8,
            classification="INFERRED",
            reasoning="A not-implemented marker in shipped code shows the surrounding feature was left incomplete.",
        ))
    todos = sorted((e for e in markers if e.meta.get("kind") != "stub"),
                   key=lambda e: -len(e.meta.get("text", "")))
    for todo in todos[:8]:
        path = todo.meta.get("path", "")
        text = re.sub(r"^.*?\b(?:TODO|FIXME|XXX|HACK)\b[\s:(\-]*", "", todo.meta.get("text", "")).strip()
        if len(text) < 12:
            continue
        ambitions.append(_finding(
            text, f"A {todo.meta.get('kind', 'todo').upper()} comment at {path}:{todo.meta.get('line')} records this as outstanding work.",
            "planned", "todo_comment", [todo.key], paths=[path], confidence=0.7,
        ))

    counts: dict[str, int] = {}
    for a in ambitions:
        counts[a.status] = counts.get(a.status, 0) + 1
    unfinished = sum(n for s, n in counts.items() if s != "completed")
    summary = (
        f"{len(ambitions)} recorded plans were recovered"
        + (": " + ", ".join(f"{n} {s.replace('_', ' ')}" for s, n in sorted(counts.items())) if counts else "")
        + f". {unfinished} of them are not recorded as finished."
        if ambitions else "No roadmap, feature request, unmerged pull request or TODO marker was recovered."
    )
    return AmbitionOutput(summary=summary, ambitions=ambitions)


def run(ds: Dataset, llm: LLMClient | None, settings: Settings) -> AgentResult[AmbitionOutput]:
    return execute(
        NAME, llm=llm,
        system=system_prompt("the Ambition Detector", TASK),
        user=lambda: build_prompt(ds, settings),
        schema=AmbitionOutput,
        deterministic=lambda: deterministic(ds),
    )
