"""Agent 3 - the Decision Archaeologist: recovers engineering decisions.

A decision is *explicit* when a recovered discussion documents it, and
*inferred* when only the change itself survives. Outcomes are reported only
when a later record shows them.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from app.agents.base import AgentResult, PromptBuilder, clip, execute, system_prompt
from app.agents.contracts import (
    Alternative,
    ArchitectOutput,
    DecisionFinding,
    DecisionOutput,
    HistorianOutput,
)
from app.agents.dataset import Dataset, Evidence
from app.config import Settings
from app.llm.base import LLMClient

NAME = "decision_archaeologist"

NO_OUTCOME = "No record of the outcome was recovered."
NO_CONTEXT = "No discussion of this change was recovered, so the problem it addressed is not documented."

TASK = """\
Recover the important engineering decisions in this repository's history.
Each candidate below pairs a recorded change with any discussion linked to it. Use them, merge \
duplicates, and drop candidates that are routine maintenance rather than decisions.
- explicit_or_inferred: `explicit` only if a recovered discussion (issue, pull request, commit \
message or document) states the decision or its rationale; cite it in discussion_evidence_ids. \
Otherwise `inferred`, and say in `reasoning` what the change evidence shows.
- problem_context: the problem as the records describe it. If no record describes it, say so \
plainly - do not reconstruct a plausible-sounding rationale.
- alternatives: only options that appear in the records, with status chosen / rejected / discussed.
- observed_implementation: what was actually changed, citing commits and change records in \
implementation_evidence_ids.
- known_outcome: what later records show (kept, reverted, removed, superseded). If nothing shows \
it, write exactly: "No record of the outcome was recovered." Never claim that a change improved \
performance, reliability or adoption unless a record says so.
- decision_type `rejected_alternative` is for proposals the record shows were declined.
- Put records that conflict with the decision narrative in contradicting_evidence_ids.
Aim for the 5 to 15 decisions that best explain why the codebase looks the way it does."""

_DECISION_WORDS = re.compile(
    r"\brfc\b|proposal|design|discussion|decision|breaking|deprecat|migrat|switch(?:ing)? to|replace|"
    r"rewrite|refactor|drop support|remove support|architecture|redesign", re.I)
_TYPE_RULES = (
    ("security", re.compile(r"secur|vulnerab|\bcve\b|\bauth|xss|csrf|injection|sanitiz", re.I)),
    ("performance", re.compile(r"perf|speed|slow|fast|cache|caching|optimi|memory|latency|benchmark", re.I)),
    ("infrastructure", re.compile(r"\bci\b|docker|build|deploy|travis|github actions|pipeline|packag|release process", re.I)),
    ("api_design", re.compile(r"\bapi\b|interface|breaking|deprecat|signature|endpoint", re.I)),
    ("dependency", re.compile(r"upgrade|bump|dependenc|migrate to|switch to|replace .* with", re.I)),
    ("architecture", re.compile(r"refactor|rewrite|restructur|architecture|redesign|modular|split|extract", re.I)),
)
_INFRA_FILES = (
    (".github/workflows", "GitHub Actions"),
    (".travis.yml", "Travis CI"),
    (".circleci", "CircleCI"),
    (".gitlab-ci.yml", "GitLab CI"),
    ("docker-compose", "Docker Compose"),
    ("Dockerfile", "Docker"),
)


@dataclass
class Candidate:
    kind: str
    title: str
    primary: Evidence
    commits: list[str] = field(default_factory=list)
    discussions: list[Evidence] = field(default_factory=list)
    score: float = 0.0


def guess_type(text: str, default: str = "other") -> str:
    for name, pattern in _TYPE_RULES:
        if pattern.search(text):
            return name
    return default


def linked_discussions(ds: Dataset, commit_keys: list[str]) -> list[Evidence]:
    """Issues and pull requests the record ties to these commits (one hop further for PRs)."""
    found: dict[str, Evidence] = {}
    for commit in commit_keys:
        for edge in ds.edges_from(commit, "RESOLVES", "REFERENCES", "IMPLEMENTS"):
            target = ds.evidence.get(edge.target)
            if target and target.source_type in ("issue", "pull_request"):
                found[target.key] = target
                for hop in ds.edges_from(target.key, "RESOLVES", "REFERENCES"):
                    nxt = ds.evidence.get(hop.target)
                    if nxt and nxt.source_type in ("issue", "pull_request"):
                        found.setdefault(nxt.key, nxt)
    return list(found.values())


def candidates(ds: Dataset) -> list[Candidate]:
    out: list[Candidate] = []
    used: set[str] = set()

    for change in ds.by_type("dependency_change"):
        added, removed = change.meta.get("added", []), change.meta.get("removed", [])
        if not added and not removed:
            continue
        commits = [e.target for e in ds.edges_from(change.key, "INTRODUCED_BY")]
        talks = linked_discussions(ds, commits)
        swap = bool(added and removed and len(added) <= 3 and len(removed) <= 3)
        if swap:
            title = f"Replaced {', '.join(removed)} with {', '.join(added)}"
        elif added and not removed:
            title = f"Adopted {', '.join(added[:4])}" + (f" and {len(added) - 4} more" if len(added) > 4 else "")
        elif removed and not added:
            title = f"Dropped {', '.join(removed[:4])}" + (f" and {len(removed) - 4} more" if len(removed) > 4 else "")
        else:
            title = f"Reworked dependencies in {change.meta.get('path')}"
        bulk = len(added) + len(removed) > 12  # initial manifests and lockfile-style churn
        score = (3.0 if talks else 0) + (2.0 if swap else 0) + (0.5 if not bulk else -1.0)
        out.append(Candidate("dependency", title, change, commits, talks, score))
        used.update(t.key for t in talks)

    for change in ds.by_type("architecture_change"):
        commits = [e.target for e in ds.edges_from(change.key, "INTRODUCED_BY")]
        talks = linked_discussions(ds, commits)
        out.append(Candidate("architecture", change.title, change, commits, talks, 2.5 + (2.0 if talks else 0)))
        used.update(t.key for t in talks)

    for thread in ds.by_type("issue", "pull_request"):
        if thread.key in used or thread.meta.get("state") == "open":
            continue
        labels = " ".join(thread.meta.get("labels", []))
        comments = thread.meta.get("comments", 0)
        worded = bool(_DECISION_WORDS.search(f"{thread.title} {labels}"))
        # A pull request that drew real discussion before being merged or declined is a
        # documented decision even when its title uses no design vocabulary.
        debated_pr = thread.source_type == "pull_request" and comments >= 4
        if not ((worded and comments >= 2) or debated_pr):
            continue
        commits = [e.source for e in ds.edges_to(thread.key, "IMPLEMENTS", "RESOLVES")
                   if e.source.startswith("commit:")]
        out.append(Candidate("discussion", thread.title, thread, commits, [thread],
                             (1.5 if worded else 0.8) + min(3.0, comments / 8)))

    seen_infra: set[str] = set()
    for event in ds.events:
        if event.event_type != "file_created" or not event.evidence_key:
            continue
        for marker, tool in _INFRA_FILES:
            if marker in event.title and tool not in seen_infra and event.evidence_key in ds.evidence:
                seen_infra.add(tool)
                commit = ds.evidence[event.evidence_key]
                out.append(Candidate("infrastructure", f"Adopted {tool}", commit, [commit.key],
                                     linked_discussions(ds, [commit.key]), 1.2))
                break
    out.sort(key=lambda c: (-c.score, c.primary.date))
    return out


def _dependency_outcome(ds: Dataset, change: Evidence) -> tuple[str, list[str]]:
    """What later records show about the packages this change added."""
    added = change.meta.get("added", [])
    path = change.meta.get("path")
    notes, cites = [], []
    later = [e for e in ds.by_type("dependency_change")
             if e.meta.get("path") == path and e.date > change.date]
    for name in added[:4]:
        removal = next((e for e in sorted(later, key=lambda e: e.date) if name in e.meta.get("removed", [])), None)
        if removal:
            notes.append(f"{name} was removed again on {removal.date}")
            cites.append(removal.key)
    manifest = ds.evidence.get(f"manifest:{path}")
    if manifest and not notes and added:
        still = [n for n in added[:4] if re.search(rf"(?<![\w.-]){re.escape(n)}(?![\w-])", manifest.content)]
        if still:
            notes.append(f"{', '.join(still)} {'is' if len(still) == 1 else 'are'} still declared in {path} at the last commit")
            cites.append(manifest.key)
    return ("; ".join(notes) + "." if notes else NO_OUTCOME), cites


def _to_finding(ds: Dataset, c: Candidate) -> DecisionFinding:
    p = c.primary
    talks = [t for t in c.discussions if t.key != p.key or c.kind == "discussion"]
    explicit = bool(talks)
    context = (
        "Linked discussion: " + "; ".join(f"\"{clip(t.title, 110)}\" ({t.key})" for t in talks[:3]) + "."
        if talks else NO_CONTEXT
    )
    alternatives: list[Alternative] = []
    outcome, outcome_cites = NO_OUTCOME, []
    impl = list(dict.fromkeys([p.key, *c.commits])) if c.kind != "discussion" else c.commits
    decision_type = c.kind
    summary = clip(p.content, 500)
    contradicting: list[str] = []

    if c.kind == "dependency":
        outcome, outcome_cites = _dependency_outcome(ds, p)
        for name in p.meta.get("added", [])[:4]:
            alternatives.append(Alternative(name=name, description="Added to the manifest in this change.", status="chosen"))
        if p.meta.get("added"):
            for name in p.meta.get("removed", [])[:4]:
                alternatives.append(Alternative(name=name, description="Removed from the manifest in the same change.", status="rejected"))
    elif c.kind == "discussion":
        state, reason = p.meta.get("state"), p.meta.get("state_reason")
        is_pr = p.source_type == "pull_request"
        decision_type = guess_type(f"{p.title} {' '.join(p.meta.get('labels', []))}")
        context = clip(p.meta.get("body", ""), 420) or "The thread has no description."
        if is_pr and state == "merged":
            summary = f"Pull request #{p.meta.get('number')} was merged on {(p.meta.get('merged_at') or '')[:10]}."
            impl = list(dict.fromkeys([p.key, *c.commits]))
            outcome = "The change was merged into the default branch."
        elif (is_pr and state == "closed") or reason == "not_planned":
            decision_type = "rejected_alternative"
            summary = (
                f"Pull request #{p.meta.get('number')} was closed without being merged." if is_pr
                else f"Issue #{p.meta.get('number')} was closed as not planned."
            )
            outcome = "The proposal was not adopted."
        else:
            summary = f"Issue #{p.meta.get('number')} was closed on {(p.meta.get('closed_at') or '')[:10]}."
            outcome = (
                "Commits reference the issue as resolved." if c.commits else NO_OUTCOME
            )
    elif c.kind == "infrastructure":
        summary = f"The first {c.title.replace('Adopted ', '')} configuration was committed on {p.date}: {clip(p.title, 160)}"

    return DecisionFinding(
        title=clip(c.title, 140),
        decision_type=decision_type,  # type: ignore[arg-type]
        problem_context=context,
        decision_summary=summary,
        alternatives=alternatives,
        observed_implementation=(
            "; ".join(f"{ds.evidence[k].date}: {clip(ds.evidence[k].title, 120)}" for k in impl[:3] if k in ds.evidence)
            or "No implementing commit was linked."
        ),
        known_outcome=outcome,
        explicit_or_inferred="explicit" if explicit else "inferred",
        decided_on=p.date if p.occurred_at else None,
        confidence=0.85 if explicit else 0.6,
        discussion_evidence_ids=[t.key for t in talks[:5]],
        implementation_evidence_ids=list(dict.fromkeys(impl + outcome_cites))[:8],
        contradicting_evidence_ids=contradicting,
        reasoning="" if explicit else "Inferred from the recorded change alone; no discussion of it was recovered.",
    )


def deterministic(ds: Dataset) -> DecisionOutput:
    picked: list[Candidate] = []
    quota = {"dependency": 6, "architecture": 5, "discussion": 6, "infrastructure": 3}
    for c in candidates(ds):
        if quota.get(c.kind, 0) > 0 and c.score > 0:
            quota[c.kind] -= 1
            picked.append(c)
    decisions = [_to_finding(ds, c) for c in picked]
    decisions.sort(key=lambda d: d.decided_on or "")
    return DecisionOutput(decisions=decisions)


def build_prompt(ds: Dataset, settings: Settings, historian: HistorianOutput | None,
                 architect: ArchitectOutput | None) -> str:
    pb = PromptBuilder(settings.agent_context_char_budget)
    blocks: list[str] = []
    for i, c in enumerate(candidates(ds)[:45], 1):
        lines = [f"Candidate {i} ({c.kind}): {c.title}", f"  change record: {c.primary.line()}",
                 f"    {clip(c.primary.content, 700)}"]
        for key in c.commits[:3]:
            if key in ds.evidence and key != c.primary.key:
                lines.append(f"  commit: {ds.evidence[key].line()}\n    {clip(ds.evidence[key].content, 500)}")
        for t in c.discussions[:3]:
            if t.key != c.primary.key:
                lines.append(f"  linked discussion: {t.line()} [{t.meta.get('state')}]\n    {clip(t.content, 1400)}")
        blocks.append("\n".join(lines) + "\n")
    pb.section("Decision candidates (change records with linked discussion)", blocks, share=0.75)
    if historian:
        pb.section("Chronology from the Historian (already evidence-linked)",
                   [f"{m.date} {m.kind}: {m.title} [{', '.join(m.evidence_ids[:3])}]" for m in historian.milestones[:25]],
                   share=0.4)
    if architect:
        pb.section("Structural evolution from the Architect (already evidence-linked)",
                   [f"{o.date or 'undated'}: {o.title} [{', '.join(o.evidence_ids[:3])}]" for o in architect.evolution[:25]],
                   share=0.6)
    pb.section("Documentation that may record rationale",
               [f"[{e.key}]\n{clip(e.content, 1200)}" for e in ds.by_type("document")
                if e.meta.get("heading") and re.search(r"design|architect|why|philosoph|principle|migration|breaking|alternativ|comparison", e.meta["heading"], re.I)][:6])
    return (
        f"Repository under investigation: {ds.full_name}\n\n{pb.render()}\n\n"
        "Produce the reconstructed decisions now."
    )


def run(ds: Dataset, llm: LLMClient | None, settings: Settings, *, historian: HistorianOutput | None = None,
        architect: ArchitectOutput | None = None) -> AgentResult[DecisionOutput]:
    return execute(
        NAME, llm=llm,
        system=system_prompt("the Decision Archaeologist", TASK),
        user=lambda: build_prompt(ds, settings, historian, architect),
        schema=DecisionOutput,
        deterministic=lambda: deterministic(ds),
    )
