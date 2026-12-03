"""Agent 6 - the Narrative Curator: turns the investigators' findings into the
Digital Ghost's identity.

It may only restate what the other agents established. Its citations are
restricted to evidence those agents (or the repository record and README)
already cited; anything else is dropped by the validator.
"""

from __future__ import annotations

from collections import Counter

from app.agents.base import AgentResult, PromptBuilder, clip, execute, system_prompt
from app.agents.contracts import (
    AmbitionOutput,
    ArchitectOutput,
    ContributorOutput,
    DecisionOutput,
    HistorianOutput,
    IdentityAttribute,
    NarrativeOutput,
    TurningPoint,
)
from app.agents.dataset import Dataset
from app.config import Settings
from app.llm.base import LLMClient

NAME = "narrative_curator"

TASK = """\
Compose the Digital Ghost: the reconstructed identity of this repository, written from the \
findings of the other investigators.
- identity: one evocative line (under 110 characters) naming what this project was. Evocative, \
but true to the findings.
- biography: 3 to 5 paragraphs telling the project's story from origin to last record. After each \
factual sentence put the supporting citation key(s) in square brackets, e.g. [commit:1a2b3c4d5e].
- development_personality: 1 to 2 sentences on how the project was built, as observable habits \
(release rhythm, review practice, who did the work) - a description of the project's record, not \
of any person's character.
- attributes: one entry for each identity dimension you can support: original_purpose, \
development_philosophy, architectural_characteristics, development_history, technical_strengths, \
historical_challenges, contributor_relationships, unfinished_ambitions, legacy_and_impact. Each is \
2 to 4 sentences with evidence_ids. Omit a dimension rather than fill it with guesses.
- turning_points: the 3 to 6 moments that changed the project's course.
You may only use what the findings and the quoted records establish. Introduce no new facts. The \
ghost is the repository itself - never write in the voice of, or attribute thoughts to, any \
contributor. Do not claim an impact or reputation the records do not show."""


def allowed_keys(ds: Dataset, outputs: dict) -> set[str]:
    """Citation keys the curator may use: only those already vetted upstream."""
    keys = {"repo:metadata"}
    keys.update(k for k in ds.evidence if k.startswith("doc:README"))
    h: HistorianOutput | None = outputs.get("historian")
    a: ArchitectOutput | None = outputs.get("architect")
    c: ContributorOutput | None = outputs.get("contributor_analyst")
    m: AmbitionOutput | None = outputs.get("ambition_detector")
    d: DecisionOutput | None = outputs.get("decision_archaeologist")
    if h:
        for x in h.milestones:
            keys.update(x.evidence_ids + x.contradicting_evidence_ids)
    if a:
        for group in (a.patterns, a.evolution, a.coupling):
            for x in group:
                keys.update(x.evidence_ids + x.contradicting_evidence_ids)
        for x in a.modules:
            keys.update(x.evidence_ids)
    if c:
        for x in c.contributors:
            keys.update(x.evidence_ids)
        for group in (c.collaboration_patterns, c.activity_shifts, c.concentration):
            for x in group:
                keys.update(x.evidence_ids)
    if m:
        for x in m.ambitions:
            keys.update(x.source_evidence_ids + x.implementation_evidence_ids + x.contradicting_evidence_ids)
    if d:
        for x in d.decisions:
            keys.update(x.discussion_evidence_ids + x.implementation_evidence_ids + x.contradicting_evidence_ids)
    return keys


def _cite(keys: list[str], n: int = 3) -> str:
    return "[" + ", ".join(keys[:n]) + "]" if keys else ""


def build_prompt(ds: Dataset, settings: Settings, outputs: dict) -> str:
    pb = PromptBuilder(settings.agent_context_char_budget)
    meta = ds.evidence.get("repo:metadata")
    if meta:
        pb.section("Repository record [repo:metadata]", meta.content.splitlines())
    readme = ds.evidence.get("doc:README.md")
    if readme:
        pb.section("README (opening) [doc:README.md]", [clip(readme.content, 3000)], share=0.15)
    h, a = outputs.get("historian"), outputs.get("architect")
    c, m, d = outputs.get("contributor_analyst"), outputs.get("ambition_detector"), outputs.get("decision_archaeologist")
    if h:
        pb.section("Historian - summary", [h.chronology_summary])
        pb.section("Historian - milestones", [
            f"{x.date} [{x.kind}, {x.classification}] {x.title}: {clip(x.description, 300)}"
            + (f" Reading: {clip(x.interpretation, 200)}" if x.interpretation else "") + f" {_cite(x.evidence_ids)}"
            for x in h.milestones], share=0.3)
    if a:
        pb.section("Architect - summary", [a.summary])
        pb.section("Architect - patterns, evolution, coupling", [
            f"[{x.classification}] {x.title}: {clip(x.description, 260)} {_cite(x.evidence_ids)}"
            for x in [*a.patterns, *a.evolution, *a.coupling]], share=0.3)
        pb.section("Architect - modules", [
            f"{x.path}: {clip(x.responsibility, 200)} {_cite(x.evidence_ids, 1)}" for x in a.modules[:20]], share=0.2)
    if d:
        pb.section("Decision Archaeologist - decisions", [
            f"{x.decided_on or 'undated'} [{x.explicit_or_inferred}] {x.title}: {clip(x.decision_summary, 260)} "
            f"Outcome: {clip(x.known_outcome, 160)} {_cite(x.discussion_evidence_ids + x.implementation_evidence_ids)}"
            for x in d.decisions], share=0.4)
    if c:
        pb.section("Contributor Analyst", [c.summary] + [
            f"{x.contributor}: {clip(x.role_summary, 240)} {_cite(x.evidence_ids, 2)}" for x in c.contributors[:12]] + [
            f"[{x.classification}] {x.title}: {clip(x.description, 220)} {_cite(x.evidence_ids, 2)}"
            for x in [*c.collaboration_patterns, *c.activity_shifts, *c.concentration]], share=0.5)
    if m:
        pb.section("Ambition Detector", [m.summary] + [
            f"[{x.status}] {x.title}: {clip(x.description, 220)} {_cite(x.source_evidence_ids, 2)}"
            for x in m.ambitions[:30]], share=0.9)
    return (
        f"Repository under investigation: {ds.full_name}\n\n{pb.render()}\n\n"
        "Compose the Digital Ghost now."
    )


def _attr(key: str, text: str, evidence: list[str], *, classification: str = "EXPLICIT",
          confidence: float = 0.85, reasoning: str = "") -> IdentityAttribute:
    return IdentityAttribute(key=key, text=text, classification=classification,  # type: ignore[arg-type]
                             confidence=confidence, evidence_ids=list(dict.fromkeys(evidence))[:8],
                             reasoning=reasoning)


def deterministic(ds: Dataset, outputs: dict) -> NarrativeOutput:
    """An identity assembled only from recorded facts and upstream findings."""
    h: HistorianOutput | None = outputs.get("historian")
    a: ArchitectOutput | None = outputs.get("architect")
    c: ContributorOutput | None = outputs.get("contributor_analyst")
    m: AmbitionOutput | None = outputs.get("ambition_detector")
    d: DecisionOutput | None = outputs.get("decision_archaeologist")
    gh = ds.github
    commits = ds.commits()
    first_year = commits[0].date[:4] if commits else None
    last_year = commits[-1].date[:4] if commits else None
    span = f"{first_year}–{last_year}" if first_year and first_year != last_year else (first_year or "undated")
    language = ds.language or "software"
    attrs: list[IdentityAttribute] = []
    paragraphs: list[str] = []

    readme_key = "doc:README.md" if "doc:README.md" in ds.evidence else None
    purpose_sources = ["repo:metadata"] + ([readme_key] if readme_key else [])
    if ds.description:
        text = f"The repository describes itself as: \"{clip(ds.description, 300)}\"."
        if gh.get("topics"):
            text += f" Its GitHub topics are {', '.join(gh['topics'][:8])}."
        attrs.append(_attr("original_purpose", text, purpose_sources, confidence=0.95))
        paragraphs.append(f"{ds.full_name} describes itself as \"{clip(ds.description, 300)}\" [repo:metadata].")
    elif readme_key:
        opening = next((p.strip() for p in ds.evidence[readme_key].content.split("\n\n")
                        if len(p.strip()) > 60 and not p.lstrip().startswith(("#", "[", "!", "<", "="))), "")
        if opening:
            attrs.append(_attr("original_purpose", f"Its README opens: \"{clip(opening, 320)}\"", [readme_key], confidence=0.9))
            paragraphs.append(f"Its README opens: \"{clip(opening, 320)}\" [{readme_key}].")

    if h and h.milestones:
        keys = [k for x in h.milestones if x.kind in ("origin", "last_activity", "release") for k in x.evidence_ids]
        attrs.append(_attr("development_history", h.chronology_summary, keys, classification="INFERRED",
                           confidence=0.85, reasoning="Summarised from the dated records behind the Historian's milestones."))
        origin = next((x for x in h.milestones if x.kind == "origin"), None)
        last = next((x for x in reversed(h.milestones) if x.kind == "last_activity"), None)
        story = []
        if origin:
            story.append(f"{origin.description} {_cite(origin.evidence_ids, 1)}")
        for x in [x for x in h.milestones if x.kind == "turning_point"][:3]:
            story.append(f"On {x.date}: {clip(x.description, 220)} {_cite(x.evidence_ids, 1)}")
        tagged = [x for x in h.milestones if x.kind == "release"]
        if tagged:
            story.append(
                f"{len(ds.by_type('release'))} releases or tags are on record, from {tagged[0].title} "
                f"({tagged[0].date}) {_cite(tagged[0].evidence_ids, 1)} to {tagged[-1].title} "
                f"({tagged[-1].date}) {_cite(tagged[-1].evidence_ids, 1)}."
            )
        if last:
            story.append(f"{last.description} {_cite(last.evidence_ids, 1)}")
        paragraphs.append(" ".join(story))

    if a:
        keys = [k for x in [*a.patterns, *a.coupling] for k in x.evidence_ids] + [k for x in a.modules[:3] for k in x.evidence_ids]
        text = a.summary + (" " + " ".join(f"{x.title}." for x in a.patterns[:3]) if a.patterns else "")
        if keys:
            attrs.append(_attr("architectural_characteristics", text, keys, classification="INFERRED", confidence=0.85,
                               reasoning="Measured from the file tree, manifests and import statements at the last commit."))
            paragraphs.append(f"{a.summary} {_cite(keys, 2)}")
        practices = [x for x in a.patterns if any(w in x.title.lower() for w in ("test", "build", "declared"))]
        if practices:
            attrs.append(_attr(
                "development_philosophy",
                "The record shows these working practices: " + "; ".join(x.title.lower() for x in practices[:4]) + ". "
                "No document stating the project's philosophy in its own words was interpreted in evidence-only mode.",
                [k for x in practices for k in x.evidence_ids], classification="INFERRED", confidence=0.6,
                reasoning="Derived from which practices are visible in the repository structure.",
            ))

    releases = ds.by_type("release")
    strengths, strength_keys = [], []
    if releases:
        ordered = sorted(releases, key=lambda e: e.date)
        strengths.append(f"{len(releases)} tagged releases between {ordered[0].date} and {ordered[-1].date}")
        strength_keys += [ordered[0].key, ordered[-1].key]
    if a:
        for x in a.patterns:
            if "test" in x.title.lower():
                strengths.append(x.description.rstrip("."))
                strength_keys += x.evidence_ids
    docs = [e for e in ds.by_type("document") if not e.meta.get("heading")]
    if len(docs) > 1:
        strengths.append(f"{len(docs)} documentation files")
        strength_keys += [e.key for e in docs[:2]]
    if strengths:
        attrs.append(_attr("technical_strengths", "Assets visible in the record: " + "; ".join(strengths) + ".",
                           strength_keys, confidence=0.85))

    challenges, challenge_keys = [], []
    if h:
        for x in [x for x in h.milestones if x.kind == "inactivity"][:2]:
            challenges.append(x.description)
            challenge_keys += x.evidence_ids
    bugs = sorted((e for e in ds.by_type("issue") if any("bug" in l.lower() for l in e.meta.get("labels", []))),
                  key=lambda e: -e.meta.get("comments", 0))[:3]
    if bugs:
        challenges.append("The most discussed bug reports were " + "; ".join(f"\"{clip(b.title, 90)}\"" for b in bugs) + ".")
        challenge_keys += [b.key for b in bugs]
    if challenges:
        attrs.append(_attr("historical_challenges", " ".join(challenges), challenge_keys, classification="INFERRED",
                           confidence=0.75, reasoning="Selected from gaps in the commit record and the most discussed bug reports."))

    if c and c.contributors:
        keys = [k for x in c.contributors[:4] for k in x.evidence_ids[:2]]
        text = c.summary + " " + " ".join(f"{x.contributor}: {x.role_summary}" for x in c.contributors[:3])
        attrs.append(_attr("contributor_relationships", text, keys, confidence=0.9))
        paragraphs.append(f"{c.summary} {_cite(keys, 2)}")

    if m and m.ambitions:
        open_items = [x for x in m.ambitions if x.status != "completed"]
        keys = [k for x in open_items[:5] for k in x.source_evidence_ids[:1]]
        text = m.summary + (" Among them: " + "; ".join(f"\"{clip(x.title, 90)}\" ({x.status.replace('_', ' ')})" for x in open_items[:4]) + "." if open_items else "")
        if keys:
            attrs.append(_attr("unfinished_ambitions", text, keys, classification="INFERRED", confidence=0.8,
                               reasoning="Collected from roadmap entries, feature requests, unmerged pull requests and code markers."))
            paragraphs.append(f"{text} {_cite(keys, 3)}")

    legacy = [f"GitHub records {gh.get('stargazers_count', 0)} stars and {gh.get('forks_count', 0)} forks."]
    if gh.get("archived"):
        legacy.append("The repository is archived.")
    if commits:
        legacy.append(f"Its last recorded commit is dated {commits[-1].date}.")
    attrs.append(_attr("legacy_and_impact", " ".join(legacy), ["repo:metadata"] + ([commits[-1].key] if commits else []),
                       confidence=0.95))

    personality = []
    authors = [p for p in ds.people if p.commit_count and not p.meta.get("is_bot")]
    total = sum(p.commit_count for p in ds.people) or 1
    if authors:
        share = authors[0].commit_count * 100 // total
        personality.append(
            f"largely the work of one author ({share}% of commits)" if share >= 60
            else f"built by {len(authors)} commit authors, the most active with {share}% of commits"
        )
    if len(releases) >= 5:
        personality.append(f"release-driven ({len(releases)} tags)")
    elif not releases:
        personality.append("never formally released")
    gaps = ds.history.get("gaps", [])
    if gaps:
        personality.append(f"marked by {len(gaps)} long quiet period(s)")
    reviewed = Counter(bool(e.meta.get("reviewers")) for e in ds.by_type("pull_request"))
    if reviewed[True]:
        personality.append(f"with recorded code review on {reviewed[True]} pull requests")

    turning: list[TurningPoint] = []
    if h:
        for x in [x for x in h.milestones if x.kind in ("origin", "turning_point", "last_activity")][:6]:
            turning.append(TurningPoint(title=x.title, date=x.date, description=x.description, evidence_ids=x.evidence_ids[:3]))
    if d:
        for x in [x for x in d.decisions if x.explicit_or_inferred == "explicit"][:2]:
            turning.append(TurningPoint(title=x.title, date=x.decided_on, description=clip(x.decision_summary, 280),
                                        evidence_ids=(x.discussion_evidence_ids + x.implementation_evidence_ids)[:3]))
    turning.sort(key=lambda t: t.date or "")

    kind = f"{'archived ' if gh.get('archived') else ''}{language} project"
    article = "an" if kind[0].lower() in "aeiou" else "a"
    return NarrativeOutput(
        identity=f"{ds.full_name.split('/')[-1]} — {article} {kind}, in the record {span}",
        biography="\n\n".join(p for p in paragraphs if p.strip()),
        development_personality=("A project " + ", ".join(personality) + ".") if personality else "",
        attributes=attrs,
        turning_points=turning[:8],
    )


def run(ds: Dataset, llm: LLMClient | None, settings: Settings, outputs: dict) -> AgentResult[NarrativeOutput]:
    return execute(
        NAME, llm=llm,
        system=system_prompt("the Narrative Curator", TASK),
        user=lambda: build_prompt(ds, settings, outputs),
        schema=NarrativeOutput,
        deterministic=lambda: deterministic(ds, outputs),
    )
