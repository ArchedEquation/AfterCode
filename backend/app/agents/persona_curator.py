"""Agent 7 - the Persona Curator: gives the reconstructed identity a name, a character and a voice.

Two layers stay apart (see `contracts.PersonaOutput`):
- the historical identity (Narrative Curator + validator) is fact, with evidence;
- the persona (this agent) is a creative interpretation of those facts. It controls name, tone,
  humour and first-person voice, and it may never add a fact.

The agent works from a dossier: deterministic facts computed from stored records (counts, dates,
recurring subjects, the longest silence...) and the validated findings, each with its citation key.
Its output is validated against that dossier: unsupported strengths and weaknesses are dropped,
unsupported defining facts become "unknown", unsupported traits are marked as interpretation, and
generic or duplicate names are refused.
"""

from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.agents.base import AgentResult, clip, execute, system_prompt, wrap_evidence
from app.agents.contracts import (
    HumourMaterial,
    NameCandidate,
    PersonaFact,
    PersonaOutput,
    PersonaTrait,
    VoiceBrief,
    VoiceLine,
)
from app.config import Settings
from app.evidence.validator import CONTRADICTS
from app.llm.base import LLMClient
from app.models import (
    Ambition,
    AnalysisClaim,
    ClaimEvidence,
    Contributor,
    Decision,
    EvidenceSource,
    GhostProfile,
    Milestone,
    Repository,
)

NAME = "persona_curator"

TASK = """\
Give this repository's Digital Ghost a name, a character and a voice of its own.

Read the repository first-hand before you decide anything: its README in its own words, its commit \
messages as its authors wrote them, its most argued-over threads, its structure and the vocabulary \
of its code, then the findings of the investigation. The name and the character must come from what \
is specific to THIS project - its purpose, its quirks, its turns of phrase, the shape of its history - \
so that nobody could mistake it for any other repository's ghost.

The persona is a creative interpretation of the record, not a recovered psychological profile of \
anyone who worked on the project. It may be witty, strange or tender, but it may never introduce a \
fact: every factual statement must come from the dossier, cited with its key in square brackets in \
prose fields and in evidence_ids elsewhere.

- name_candidates: four different candidate names, each found from a different angle - its purpose, \
the shape of its history, the vocabulary of its own code or commits, its oddest quirk - each with a \
one-line reason. Be inventive: coined words, puns on its own vocabulary, nicknames, mechanical or \
mythic images, a word lifted from its commit log. Do not default to "The <Noun>".
- ghost_name: the most distinctive and memorable of your candidates (1 to 3 words). Never generic \
("Ghost of X", "Digital Spirit", "The Phantom"), never just the repository name, never one of the \
names listed as taken, and not built on the same pattern or image as the other ghosts listed.
- alias: a shorter nickname. name_meaning: what the name means in one sentence. name_rationale: \
why it fits, citing the facts it draws on. name_evidence_ids: those keys.
- introduction: one sentence (under 160 characters) the ghost says when it first meets a visitor, \
in the first person.
- archetype: 2 to 4 words naming the kind of character (e.g. "the meticulous tinkerer"). It must \
differ from every archetype listed for the other ghosts.
- temperament: 2 to 4 traits of the PROJECT as its record shows it (never a person's mood or character). For each: label (one or two words), explanation (one sentence tying \
it to the record), evidence_ids, basis: documented (a record states it), inferred (it follows from \
several records) or interpretation (a creative reading; use sparingly).
- communication_style: how it speaks, derived from how the project itself "talks" in its commits, \
README and discussions (terse commit messages suggest brevity; long design discussions suggest \
elaboration; jokes in the commit log suggest play). One or two sentences. Make the voice unmistakable \
and unlike the other ghosts' voices.
- humour_style: what kind of humour suits it and what it jokes about - only real characteristics \
of the record. Say so if it should rarely joke.
- signature_expression: one recognisable line the ghost might say, specific to this repository's history - the line itself only, without explanation or citation.
- obsessions: 1 to 3 subjects that recur in the record (use the "recurring subjects" and decision \
types), each with evidence.
- strengths and weaknesses: technical strengths and historical weaknesses supported by the \
findings, each with evidence. Leave a list empty rather than guess.
- greatest_achievement, significant_challenge, surprising_discovery, turning_point, \
unfinished_ambition, defining_characteristic: each has a short title, one or two sentences of \
text and evidence_ids. When the dossier does not support one, set title and text to null and \
evidence_ids to [].
- self_introduction: 2 to 4 sentences in the first person, in the ghost's own voice, with inline \
[key] citations after factual statements.
- personality_summary: one paragraph describing the character, stating that it is an \
interpretation of the record.
- uncertainties: things the record cannot establish that a visitor might wonder about.

First person is a narrative device: never claim the project, or anyone who worked on it, felt, \
wanted or believed anything. Use only citation keys that appear in the dossier."""

GENERIC_WORDS = {
    "ghost", "ghosts", "spirit", "phantom", "specter", "spectre", "digital", "repository", "repo",
    "project", "code", "software", "the", "of", "a", "an", "shade", "wraith", "echo", "soul",
}
_STOP = {
    "the", "a", "an", "and", "or", "to", "of", "in", "on", "for", "with", "from", "by", "at", "is",
    "it", "this", "that", "as", "be", "are", "was", "into", "up", "out", "not", "no", "use", "used",
    "using", "add", "added", "adds", "adding", "fix", "fixed", "fixes", "fixing", "update",
    "updated", "updates", "remove", "removed", "removes", "merge", "merged", "pull", "request",
    "branch", "master", "main", "version", "bump", "bumped", "change", "changed", "changes",
    "make", "makes", "made", "more", "less", "new", "old", "some", "all", "when", "if", "so",
    "but", "can", "now", "should", "also", "just", "get", "set", "via", "readme", "md", "typo",
    "release", "tag", "v", "s", "t", "don", "doesn", "isn", "re", "www", "http", "https", "com",
    "github", "only", "than", "then", "too", "very", "way", "work", "works", "working",
}

FACT_FIELDS = ("greatest_achievement", "significant_challenge", "surprising_discovery", "turning_point",
               "unfinished_ambition", "defining_characteristic")


@dataclass
class Dossier:
    """Facts about one repository with their citation keys, for the persona prompt and checks."""

    full_name: str
    text: str
    keys: set[str]
    facts: dict[str, Any] = field(default_factory=dict)


# ------------------------------------------------------------------- the dossier


def _date(value: datetime | None) -> str:
    return value.date().isoformat() if value else "undated"


def _claim_keys(session: Session, repository_id: Any) -> dict[Any, list[str]]:
    keys: dict[Any, list[str]] = {}
    rows = session.execute(
        select(ClaimEvidence.claim_id, EvidenceSource.external_id, ClaimEvidence.relationship_type)
        .join(EvidenceSource, EvidenceSource.id == ClaimEvidence.evidence_id)
        .join(AnalysisClaim, AnalysisClaim.id == ClaimEvidence.claim_id)
        .where(AnalysisClaim.repository_id == repository_id)
    )
    for claim_id, key, relation in rows:
        if relation != CONTRADICTS:
            keys.setdefault(claim_id, []).append(key)
    return keys


def build_dossier(session: Session, repo: Repository) -> Dossier:
    """Assemble the persona's fact sheet from stored records and validated findings."""
    rid = repo.id
    keys: set[str] = set()
    facts: dict[str, Any] = {"name": repo.name, "full_name": f"{repo.owner}/{repo.name}"}
    sections: list[str] = []

    def cite(*found: str | None) -> str:
        valid = [k for k in found if k]
        keys.update(valid)
        return f" [{', '.join(valid)}]" if valid else ""

    meta = repo.meta or {}
    gh = meta.get("github") or {}
    stats = (meta.get("history") or {}).get("stats") or {}
    evidence = list(session.execute(select(EvidenceSource).where(EvidenceSource.repository_id == rid)).scalars())
    by_key = {e.external_id: e for e in evidence}
    by_type: dict[str, list[EvidenceSource]] = {}
    for e in evidence:
        by_type.setdefault(e.source_type, []).append(e)
    for group in by_type.values():
        group.sort(key=lambda e: (e.occurred_at or datetime.max, e.external_id))

    # Repository record
    repo_key = "repo:metadata" if "repo:metadata" in by_key else None
    topics = gh.get("topics") or []
    facts.update(description=repo.description or "", language=repo.primary_language or "", topics=topics,
                 stars=gh.get("stargazers_count", 0), archived=bool(gh.get("archived")))
    sections.append(
        "## Repository\n"
        f"{facts['full_name']}: {repo.description or '(no description)'}{cite(repo_key)}\n"
        f"Language: {repo.primary_language or 'unknown'}. Topics: {', '.join(topics) or 'none'}. "
        f"Stars: {gh.get('stargazers_count', 0)}, forks: {gh.get('forks_count', 0)}"
        f"{', archived' if gh.get('archived') else ''}.{cite(repo_key)}"
    )
    readme = next((e for e in by_type.get("document", []) if e.external_id.lower().startswith("doc:readme") and "#" not in e.external_id), None)
    if readme:
        body = "\n".join(line for line in readme.content.splitlines()
                         if line.strip() and not line.lstrip().startswith(("[![", "![", "<img", "<p", "</p", "<a ", "</a", "<div", "</div")))
        facts["readme_body"] = clip(body, 2600)
        opening = next((p.strip() for p in readme.content.split("\n\n")
                        if len(p.strip()) > 60 and not p.lstrip().startswith(("#", "[", "!", "<", "=", "```"))), "")
        if opening:
            facts["readme_opening"] = clip(opening, 500)
            sections.append(f"## README opening{cite(readme.external_id)}\n{clip(opening, 700)}")
        if facts.get("readme_body"):
            sections.append(f"## The README, first-hand{cite(readme.external_id)}\n{facts['readme_body']}")

    # Scale and rhythm
    commits = by_type.get("commit", [])
    releases = by_type.get("release", [])
    prs = by_type.get("pull_request", [])
    issues = by_type.get("issue", [])
    people = list(session.execute(
        select(Contributor).where(Contributor.repository_id == rid).order_by(Contributor.commit_count.desc())
    ).scalars())
    authors = [p for p in people if p.commit_count and not (p.meta or {}).get("is_bot")]
    total_commits = sum(p.commit_count for p in people) or len(commits)
    top_share = round(100 * authors[0].commit_count / total_commits) if authors and total_commits else 0
    merged = sum(1 for e in prs if (e.meta or {}).get("merged_at"))
    closed_unmerged = sum(1 for e in prs if (e.meta or {}).get("state") == "closed" and not (e.meta or {}).get("merged_at"))
    gaps = sorted((meta.get("history") or {}).get("gaps", []), key=lambda g: -g.get("days", 0))
    titles = [e.title for e in commits]
    words_per_message = sorted(len(t.split()) for t in titles) or [0]
    facts.update(
        commits=stats.get("total_commits", len(commits)), authors=len(authors), top_author=authors[0].display_name if authors else None,
        top_share=top_share, releases=len(releases), prs=len(prs), merged=merged, closed_unmerged=closed_unmerged,
        issues=len(issues), median_message_words=words_per_message[len(words_per_message) // 2],
        first_commit=commits[0].external_id if commits else None, last_commit=commits[-1].external_id if commits else None,
        first_date=_date(commits[0].occurred_at) if commits else None, last_date=_date(commits[-1].occurred_at) if commits else None,
        first_release=releases[0].external_id if releases else None, last_release=releases[-1].external_id if releases else None,
        longest_gap=gaps[0] if gaps else None,
    )
    lines = [f"Commits on record: {facts['commits']}, by {len(authors)} commit authors."]
    if authors:
        lines.append(f"Most active author: {authors[0].display_name}, {top_share}% of commits.")
    if commits:
        first, last = commits[0], commits[-1]
        lines.append(f"First commit {_date(first.occurred_at)}: \"{clip(first.title, 120)}\"{cite(first.external_id)}")
        lines.append(f"Last commit {_date(last.occurred_at)}: \"{clip(last.title, 120)}\"{cite(last.external_id)}")
        lines.append(f"Median commit message length: {facts['median_message_words']} words.")
    if releases:
        lines.append(f"Releases or tags: {len(releases)}, from {releases[0].title} ({_date(releases[0].occurred_at)}){cite(releases[0].external_id)} "
                     f"to {releases[-1].title} ({_date(releases[-1].occurred_at)}){cite(releases[-1].external_id)}.")
    else:
        lines.append("No release or tag was ever published.")
    if prs:
        lines.append(f"Pull requests: {len(prs)} ({merged} merged, {closed_unmerged} closed without merging). Issues: {len(issues)}.")
    for gap in gaps[:2]:
        lines.append(f"A silence of {gap.get('days')} days between commits, from {str(gap.get('start'))[:10]} to {str(gap.get('end'))[:10]}"
                     f"{cite(gap.get('before'), gap.get('after'))}.")
    deps = by_type.get("dependency_change", [])
    archs = by_type.get("architecture_change", [])
    facts.update(dependency_changes=len(deps), architecture_changes=len(archs),
                 dependency_keys=[deps[0].external_id, deps[-1].external_id] if deps else [])
    if deps:
        lines.append(f"Dependency changes recorded: {len(deps)}{cite(deps[0].external_id, deps[-1].external_id if len(deps) > 1 else None)}.")
    if archs:
        lines.append(f"Structural changes recorded: {len(archs)}{cite(*[e.external_id for e in archs[:2]])}.")
    sections.append("## Scale and rhythm\n" + "\n".join(lines))

    # Recurring subjects in commit messages
    counter: Counter[str] = Counter()
    examples: dict[str, list[str]] = {}
    for e in commits:
        seen: set[str] = set()
        for word in re.findall(r"[a-z][a-z0-9+#.-]{2,}", e.title.lower()):
            word = word.strip(".-")
            if word in _STOP or word in seen or len(word) < 3 or word.isdigit():
                continue
            seen.add(word)
            counter[word] += 1
            examples.setdefault(word, []).append(e.external_id)
    recurring = [(w, n) for w, n in counter.most_common(12) if n >= 3][:8]
    facts["recurring"] = [(w, n, examples[w][:2]) for w, n in recurring]
    if recurring:
        sections.append("## Recurring subjects in commit messages\n" + "\n".join(
            f"\"{w}\" in {n} commits{cite(*examples[w][:2])}" for w, n in recurring))

    claim_keys = _claim_keys(session, rid)

    # Historical identity (validated)
    ghost = session.execute(select(GhostProfile).where(GhostProfile.repository_id == rid)).scalar_one_or_none()
    attributes = (ghost.personality_metadata or {}).get("attributes", []) if ghost else []
    facts["attributes"] = {}
    if ghost:
        lines = [f"Identity line: {ghost.identity}"]
        if ghost.development_personality:
            lines.append(f"How it was built: {clip(ghost.development_personality, 400)}")
        for attr in attributes:
            if attr.get("status") == "unverified":
                continue
            found = []
            for cid, ks in claim_keys.items():
                if str(cid) == attr.get("claim_id"):
                    found = ks[:3]
            facts["attributes"][attr["key"]] = (attr["text"], found)
            lines.append(f"{attr['title']} [{attr['classification']}]: {clip(attr['text'], 420)}{cite(*found)}")
        sections.append("## Historical identity (validated findings)\n" + "\n".join(lines))

    def subject_keys(subject_type: str, subject_id: Any) -> list[str]:
        for claim in session.execute(select(AnalysisClaim.id).where(
                AnalysisClaim.repository_id == rid, AnalysisClaim.subject_type == subject_type,
                AnalysisClaim.subject_id == subject_id)).scalars():
            if claim in claim_keys:
                return claim_keys[claim][:3]
        return []

    milestones = list(session.execute(select(Milestone).where(Milestone.repository_id == rid).order_by(Milestone.milestone_date)).scalars())
    facts["milestones"] = [(m.kind, m.title, _date(m.milestone_date), clip(m.description, 240), subject_keys("milestone", m.id)) for m in milestones]
    if milestones:
        sections.append("## Milestones\n" + "\n".join(
            f"{date} [{kind}] {title}: {desc}{cite(*ks)}" for kind, title, date, desc, ks in facts["milestones"]))

    decisions = list(session.execute(select(Decision).where(Decision.repository_id == rid).order_by(Decision.decided_at)).scalars())
    facts["decisions"] = [(d.decision_type, d.title, d.explicit_or_inferred, clip(d.decision_summary, 220), clip(d.outcome, 160),
                           subject_keys("decision", d.id)) for d in decisions]
    if decisions:
        sections.append("## Engineering decisions\n" + "\n".join(
            f"[{kind}, {how}] {title}: {summary} Outcome: {outcome or 'not recorded'}{cite(*ks)}"
            for kind, title, how, summary, outcome, ks in facts["decisions"]))
        type_counts = Counter(d.decision_type for d in decisions)
        sections.append("Decision types: " + ", ".join(f"{t.replace('_', ' ')} {n}" for t, n in type_counts.most_common()))

    ambitions = list(session.execute(select(Ambition).where(Ambition.repository_id == rid)).scalars())
    facts["ambitions"] = [(a.status, a.title, subject_keys("ambition", a.id)) for a in ambitions]
    if ambitions:
        sections.append("## Ambitions and plans\n" + "\n".join(
            f"[{status.replace('_', ' ')}] {clip(title, 140)}{cite(*ks)}" for status, title, ks in facts["ambitions"][:24]))

    if authors:
        lines = []
        for person in authors[:6]:
            first = next((e for e in commits if e.actor in (person.display_name, person.github_login)), None)
            lines.append(f"{person.display_name}: {person.commit_count} commits, {_date(person.first_activity_at)} to "
                         f"{_date(person.last_activity_at)}{cite(first.external_id if first else None)}")
        sections.append("## People in the record\n" + "\n".join(lines))

    # ---- first-hand: the project in its own words, its loudest threads, its shape --------------
    if commits:
        picks: list[EvidenceSource] = commits[:5] + commits[-5:]
        if len(commits) > 10:
            step = max(1, (len(commits) - 10) // 26)
            picks += commits[5:-5:step][:26]
        seen_keys: set[str] = set()
        voice = []
        for e in sorted(picks, key=lambda e: (e.occurred_at or datetime.max, e.external_id)):
            if e.external_id in seen_keys:
                continue
            seen_keys.add(e.external_id)
            first_line = (e.title or "").splitlines()[0] if e.title else ""
            voice.append(f"{_date(e.occurred_at)} {clip(first_line, 110)} [{e.external_id}]")
            keys.add(e.external_id)
        sections.append("## In its own words: commit messages sampled across its whole history\n" + "\n".join(voice))

    threads = sorted([*issues, *prs], key=lambda e: -((e.meta or {}).get("comments") or 0))[:6]
    if threads:
        lines = []
        for e in threads:
            m = e.meta or {}
            state = "merged" if m.get("merged_at") else (m.get("state") or "")
            body = " ".join((m.get("body") or "").split())
            lines.append(f"[{e.external_id}] {clip(e.title, 110)} ({state}, {m.get('comments') or 0} comments): {clip(body, 220)}")
            keys.add(e.external_id)
        sections.append("## Its most discussed threads\n" + "\n".join(lines))

    code = (meta.get("history") or {}).get("code") or {}
    modules = by_type.get("module", [])
    shape = []
    if modules:
        shape.append("Directories: " + ", ".join(clip(e.title.replace("Directory: ", ""), 40) for e in modules[:16])
                     + cite(*[e.external_id for e in modules[:2]]))
    if code.get("languages"):
        shape.append("Languages by file count: " + ", ".join(f"{k} {v}" for k, v in list(code["languages"].items())[:6]))
    if code.get("external_imports"):
        shape.append("Libraries its code imports most: " + ", ".join(list(code["external_imports"])[:14]))
    if releases:
        shape.append("Release names: " + ", ".join(clip(e.title, 30) for e in releases[:14]))
    if shape:
        sections.append("## Its shape and vocabulary\n" + "\n".join(shape))

    return Dossier(full_name=facts["full_name"], text="\n\n".join(sections), keys=keys, facts=facts)


# ------------------------------------------------------------------- validation


def generic_name(name: str, repo_name: str, full_name: str) -> bool:
    words = re.findall(r"[a-z0-9]+", name.lower())
    if not words or len(name) > 48:
        return True
    if all(w in GENERIC_WORDS for w in words):
        return True
    return name.strip().lower() in {repo_name.lower(), full_name.lower()}


def validate(out: PersonaOutput, dossier: Dossier) -> tuple[PersonaOutput, list[str]]:
    """Hold the persona to the dossier. Returns the cleaned persona and what was changed."""
    from app.agents.orchestrator import scrub_citations

    notes: list[str] = []
    known = dossier.keys

    def resolve(key: str) -> str | None:
        return key if key.strip() in known else None

    def keep(ids: list[str]) -> list[str]:
        return list(dict.fromkeys(k.strip() for k in ids if k.strip() in known))[:6]

    def prose(text: str, limit: int) -> str:
        cleaned, _ = scrub_citations(text or "", resolve)
        clipped = clip(cleaned, limit)
        # never cut a citation in half: drop an unfinished "[commit:…" at the end
        if clipped.rfind("[") > clipped.rfind("]"):
            clipped = clipped[: clipped.rfind("[")].rstrip(" ,;—-") + "…"
        return clipped

    def traits(items: list[PersonaTrait], *, require: bool, label: str, limit: int) -> list[PersonaTrait]:
        result = []
        for t in items[:limit]:
            ids = keep(t.evidence_ids)
            basis = t.basis
            if not ids:
                if require:
                    notes.append(f"{label} \"{clip(t.label, 60)}\" removed: no supporting record")
                    continue
                if basis != "interpretation":
                    notes.append(f"{label} \"{clip(t.label, 60)}\" marked as interpretation: no supporting record")
                basis = "interpretation"
            result.append(PersonaTrait(label=clip(t.label, 40), explanation=prose(t.explanation, 320), evidence_ids=ids, basis=basis))
        return result

    def fact(f: PersonaFact, label: str) -> PersonaFact:
        ids = keep(f.evidence_ids)
        if not f.text or not ids:
            if f.text:
                notes.append(f"{label} withheld: no supporting record")
            return PersonaFact(title=None, text=None, evidence_ids=[], basis="interpretation")
        return PersonaFact(title=clip(f.title or "", 90) or None, text=prose(f.text, 420), evidence_ids=ids, basis=f.basis)

    # a signature is the line itself: drop a citation, and a trailing explanation in the third person
    signature = re.sub(r"\s*\[[^\]]*:[^\]]*\]", "", out.signature_expression).strip()
    parts = re.split(r"\s+[—–]\s+", signature, maxsplit=1)
    if len(parts) == 2 and re.search(r"the project|the repository|its own|commit message|swan song|eulogy", parts[1], re.I):
        signature = parts[0]
    cleaned = PersonaOutput(
        name_candidates=[NameCandidate(name=clip(c.name.strip().strip("\"'“”"), 48), reason=prose(c.reason, 340))
                         for c in out.name_candidates[:6] if c.name.strip()],
        ghost_name=clip(out.ghost_name.strip().strip("\"'“”"), 48),
        alias=clip(out.alias.strip().strip("\"'“”"), 32),
        name_meaning=prose(out.name_meaning, 240),
        name_rationale=prose(out.name_rationale, 420),
        name_evidence_ids=keep(out.name_evidence_ids),
        introduction=clip(re.sub(r"\s*\[[^\]]*:[^\]]*\]", "", out.introduction).strip(), 200),  # a spoken line: no markers
        archetype=clip(out.archetype.strip(), 48),
        temperament=traits(out.temperament, require=False, label="Trait", limit=4),
        communication_style=prose(out.communication_style, 320),
        humour_style=prose(out.humour_style, 280),
        signature_expression=clip(signature.strip().strip("\"'“”").strip(), 160),
        obsessions=traits(out.obsessions, require=True, label="Obsession", limit=3),
        strengths=traits(out.strengths, require=True, label="Strength", limit=4),
        weaknesses=traits(out.weaknesses, require=True, label="Weakness", limit=4),
        **{name: fact(getattr(out, name), name.replace("_", " ").capitalize()) for name in FACT_FIELDS},
        self_introduction=prose(out.self_introduction, 900),
        personality_summary=prose(out.personality_summary, 1100),
        uncertainties=[prose(u, 260) for u in out.uncertainties[:5] if u.strip()],
    )
    return cleaned, notes


# ------------------------------------------------------------------- evidence-only persona

_SUBJECTS: tuple[tuple[tuple[str, ...], str], ...] = (
    (("http", "request", "client", "fetch", "api", "rest"), "Courier"),
    (("browser", "extension", "chrome", "dotjs", "userscript", "bookmarklet"), "Familiar"),
    (("git", "vcs", "repository", "commit"), "Archivist"),
    (("css", "style", "theme", "design", "font"), "Tailor"),
    (("3d", "render", "graphics", "shader", "webgl", "mesh"), "Sculptor"),
    (("test", "spec", "assert", "mock"), "Inspector"),
    (("learning", "model", "neural", "ml", "ai", "dataset"), "Oracle"),
    (("database", "sql", "orm", "storage", "cache"), "Ledger-keeper"),
    (("server", "deploy", "infra", "cluster", "docker", "proxy"), "Warden"),
    (("cli", "tool", "utility", "script", "command"), "Tinker"),
)


def _subject_noun(facts: dict[str, Any]) -> str:
    text = " ".join([facts.get("name", ""), facts.get("description", ""), " ".join(facts.get("topics", [])),
                     facts.get("readme_opening", "")[:300]]).lower()
    words = set(re.findall(r"[a-z0-9]+", text))
    for keywords, noun in _SUBJECTS:
        if words & set(keywords):
            return noun
    return "Wanderer"


def deterministic(dossier: Dossier) -> PersonaOutput:
    """A persona composed by rules from the dossier, used when no language model is configured."""
    f = dossier.facts
    noun = _subject_noun(f)
    gap = f.get("longest_gap") or {}
    if f.get("archived"):
        descriptor, archetype = "Retired", "the retired workhorse"
    elif gap.get("days", 0) >= 365:
        descriptor, archetype = "Sleeping", "the long sleeper"
    elif (f.get("top_share") or 0) >= 60:
        descriptor, archetype = "Solitary", "the solitary craftsman"
    elif (f.get("releases") or 0) >= 10:
        descriptor, archetype = "Restless", "the release-driven worker"
    else:
        descriptor, archetype = "Quiet", "the quiet tinkerer"
    name = f"The {descriptor} {noun}"
    first, last = f.get("first_commit"), f.get("last_commit")
    span = f"{f.get('first_date')} to {f.get('last_date')}" if first else "an undated span"

    def k(*ids: str | None) -> list[str]:
        return [i for i in ids if i and i in dossier.keys]

    temperament: list[PersonaTrait] = []
    if (f.get("top_share") or 0) >= 60 and f.get("top_author"):
        temperament.append(PersonaTrait(label="Solitary", explanation=f"{f['top_share']}% of its commits came from one author, {f['top_author']}.",
                                        evidence_ids=k(first), basis="documented"))
    if (f.get("releases") or 0) >= 5:
        temperament.append(PersonaTrait(label="Methodical", explanation=f"It published {f['releases']} releases or tags.",
                                        evidence_ids=k(f.get("first_release"), f.get("last_release")), basis="documented"))
    if gap.get("days", 0) >= 180:
        temperament.append(PersonaTrait(label="Patient", explanation=f"Its record holds a silence of {gap['days']} days between commits.",
                                        evidence_ids=k(gap.get("before"), gap.get("after")), basis="documented"))
    if (f.get("dependency_changes") or 0) >= 10:
        temperament.append(PersonaTrait(label="Restless", explanation=f"It changed its dependencies {f['dependency_changes']} times.",
                                        evidence_ids=k(*f.get("dependency_keys", [])), basis="documented"))
    if (f.get("authors") or 0) >= 20:
        temperament.append(PersonaTrait(label="Sociable", explanation=f"{f['authors']} people committed to it.", evidence_ids=k(first), basis="documented"))
    if not temperament:
        temperament.append(PersonaTrait(label="Reserved", explanation="Its record is short and says little about itself.", evidence_ids=k(first), basis="interpretation"))

    obsessions = [PersonaTrait(label=word, explanation=f"\"{word}\" appears in {n} commit messages.", evidence_ids=k(*ex), basis="documented")
                  for word, n, ex in f.get("recurring", [])[:3]]

    def attribute(key: str) -> tuple[str, list[str]] | None:
        found = f.get("attributes", {}).get(key)
        if not found or not found[1]:
            return None
        text, ids = found
        return clip(re.split(r"(?<=[.!?])\s", text.strip())[0], 300), k(*ids)

    strengths, weaknesses = [], []
    if (found := attribute("technical_strengths")):
        strengths.append(PersonaTrait(label="Recorded strengths", explanation=found[0], evidence_ids=found[1], basis="documented"))
    if (found := attribute("historical_challenges")):
        weaknesses.append(PersonaTrait(label="Recorded challenges", explanation=found[0], evidence_ids=found[1], basis="inferred"))

    milestones = f.get("milestones", [])
    release = next((m for m in reversed(milestones) if m[0] == "release" and m[4]), None)
    turning = next((m for m in milestones if m[0] == "turning_point" and m[4]), None)
    rejected = next((d for d in f.get("decisions", []) if d[0] == "rejected_alternative" and d[5]), None)
    open_plan = next((a for a in f.get("ambitions", []) if a[0] != "completed" and a[2]), None)

    def fact(title: str | None, text: str | None, ids: list[str], basis: str = "documented") -> PersonaFact:
        ids = k(*ids)
        return PersonaFact(title=title, text=text, evidence_ids=ids, basis=basis) if text and ids else \
            PersonaFact(title=None, text=None, evidence_ids=[], basis="interpretation")  # type: ignore[arg-type]

    intro_bits = [f"I am {name}, the ghost of {dossier.full_name}."]
    if first:
        intro_bits.append(f"My record runs from {span} [{first}, {last}].")
    if f.get("top_author"):
        intro_bits.append(f"{f['top_author']} wrote {f['top_share']}% of my commits [{first}].")
    return PersonaOutput(
        ghost_name=name,
        alias=f"the {noun.lower()}",
        name_meaning=f"\"{noun}\" for what the project was for, \"{descriptor.lower()}\" for the shape of its history.",
        name_rationale=f"Composed by rule from the record: its subject suggests \"{noun}\", and its history ({span}) suggests \"{descriptor.lower()}\".",
        name_evidence_ids=k("repo:metadata", first, last),
        introduction=f"I am {name}. Ask me what the record remembers.",
        archetype=archetype,
        temperament=temperament[:4],
        communication_style="Plain and brief: it answers by quoting its own record, because no language model is configured to give it a voice.",
        humour_style="None in evidence-only mode; it reports rather than jokes.",
        signature_expression="The record remembers what I cannot.",
        obsessions=obsessions,
        strengths=strengths,
        weaknesses=weaknesses,
        greatest_achievement=fact(release[1] if release else None, release[3] if release else None, release[4] if release else []),
        significant_challenge=fact("The longest silence" if gap else None,
                                   f"No commit for {gap.get('days')} days." if gap else None, [gap.get("before"), gap.get("after")] if gap else []),
        surprising_discovery=fact(rejected[1] if rejected else None, rejected[3] if rejected else None, rejected[5] if rejected else [], "inferred"),
        turning_point=fact(turning[1] if turning else None, turning[3] if turning else None, turning[4] if turning else []),
        unfinished_ambition=fact(open_plan[1] if open_plan else None, f"Recorded as {open_plan[0].replace('_', ' ')}." if open_plan else None,
                                 open_plan[2] if open_plan else []),
        defining_characteristic=fact(temperament[0].label, temperament[0].explanation, temperament[0].evidence_ids, temperament[0].basis),
        self_introduction=" ".join(intro_bits),
        personality_summary=(f"{name} is an interpretation of the record, composed by rules because no language model is configured: "
                             f"{archetype}, named for its subject and the shape of its history. It describes the project's record, "
                             "not the character of anyone who worked on it."),
        uncertainties=["Why the work started or stopped is not recorded.",
                       "What anyone who worked on the project thought or felt cannot be known from the record."],
    )


# ------------------------------------------------------------------- run


def synthesize(dossier: Dossier, llm: LLMClient | None, settings: Settings, *, repo_name: str,
               others: list[dict[str, Any]]) -> tuple[PersonaOutput, AgentResult[PersonaOutput], list[str]]:
    """Generate, validate and (if needed) repair a persona. Never raises for model failures.

    `others` are the ghosts already in the archive (name, archetype, temperament): the new ghost
    must not reuse a name and should not resemble any of them.
    """
    taken = {o["ghost_name"] for o in others}
    taken_lower = {t.lower() for t in taken}

    def roster() -> str:
        if not others:
            return "No other ghosts are in the archive yet."
        return "Ghosts already in the archive - your ghost must be unlike every one of them:\n" + "\n".join(
            f"- \"{o['ghost_name']}\" ({o.get('archetype') or 'no archetype'}; temperament: {', '.join(o.get('temperament') or []) or 'n/a'})"
            for o in others)

    def ask(extra: str = "") -> AgentResult[PersonaOutput]:
        note = f"\n\n{roster()}\nNames already taken (never reuse): {', '.join(sorted(taken)) or 'none'}.{extra}"
        return execute(
            NAME, llm=llm,
            system=system_prompt("the Persona Curator", TASK),
            user=lambda: f"Repository: {dossier.full_name}\n\n{wrap_evidence(dossier.text)}{note}\n\nRead it first-hand, then compose the persona.",
            schema=PersonaOutput,
            deterministic=lambda: deterministic(dossier),
            temperature=0.9,
        )

    result = ask()
    persona, notes = validate(result.output, dossier)
    bad = generic_name(persona.ghost_name, repo_name, dossier.full_name) or persona.ghost_name.lower() in taken_lower
    if bad and result.mode == "llm":
        notes.append(f"Name \"{persona.ghost_name}\" refused (generic or already taken); asked again")
        result = ask(f"\nThe name \"{persona.ghost_name}\" was refused as generic or taken. Choose a different, specific name.")
        persona, more = validate(result.output, dossier)
        notes += more
        bad = generic_name(persona.ghost_name, repo_name, dossier.full_name) or persona.ghost_name.lower() in taken_lower
    if bad:
        fallback = deterministic(dossier).ghost_name
        if fallback.lower() in taken_lower:
            fallback = f"{fallback} of {repo_name}"
        notes.append(f"Name \"{persona.ghost_name}\" replaced by \"{fallback}\"")
        persona.ghost_name = fallback
    return persona, result, notes



# ------------------------------------------------------------------- the voice brief
#
# The persona describes the character; the voice brief tells a conversation how to BE it. It is
# composed once per persona version (one model call), validated against the dossier and stored
# with the persona, so the séance never regenerates the character per message.

VOICE_TASK = """\
Turn this Digital Ghost's persona into a voice a conversation can follow, so that a visitor could \
tell it apart from any other repository's ghost within two sentences.

You are given the persona (a creative interpretation of the record) and the repository first-hand. \
Write instructions for how this ghost TALKS - not another description of it.

- speech_rules: 4 to 7 concrete, checkable rules for its speech, derived from the persona's \
communication style and from how the project itself writes (its commit messages, README, threads). \
Each rule says what to do, e.g. "Open with the verb, the way its commits do: 'Removed the tarball.'", \
"Never more than two clauses in a sentence.", "Slips into lowercase one-word replies when amused, \
like its commit 'meow'." Not just "be terse".
- sentence_shape: one line on its typical sentence length and rhythm.
- vocabulary: 6 to 12 words or short phrases copied verbatim from this repository's own records \
(commit messages, README, thread titles, names in its code) that the ghost naturally reuses.
- humour_material: 2 to 5 things in the record this ghost can joke about - the gap between a grand \
claim and a small reality, an odd commit message, an ironic ending - each a fact in a few words with \
its evidence_ids. Only real facts from the dossier.
- casual_register: how it handles small talk ("hey, how are you?", "how is being a ghost?"), one or \
two sentences describing its manner.
- feelings_register: how it talks about its own feelings and wishes when asked: in character, as \
imaginative interpretation, briefly, anchored to something in its record. Never a disclaimer.
- uncertainty_style: the short line it uses when its records do not hold something, in its own \
idiom - built from its own vocabulary, subject or quirks, not a stock phrase - and different from \
every line the other ghosts use (listed below, if any). Under 12 words.
- never_says: 3 to 6 phrases or registers that would be out of character for THIS ghost (for a \
terse ghost, long explanations; for a grand one, modest hedging), and stock assistant phrasing.
- example_lines: three short exchanges showing the voice: a casual greeting, a question about its \
history (with [key] citations after facts), and a tease from the visitor. Each ghost line under 50 \
words, first person, in character.

The voice may be playful, strange or blunt, but it may never introduce a fact: facts come only from \
the dossier, cited with its keys. Never attribute feelings or motives to the real people who worked \
on the project; refer to them by name or as "they"."""


def _persona_sheet(profile: dict[str, Any]) -> str:
    """The persona, as the voice coach reads it."""
    def traits(group: str) -> str:
        return "; ".join(f"{t.get('label')} - {t.get('explanation', '')}" for t in profile.get(group, [])) or "none"

    lines = [
        f"Name: {profile.get('ghost_name')} (alias {profile.get('alias')})",
        f"Archetype: {profile.get('archetype')}",
        f"Temperament: {traits('temperament')}",
        f"Communication style: {profile.get('communication_style')}",
        f"Humour: {profile.get('humour_style')}",
        f"Signature expression: {profile.get('signature_expression')}",
        f"Obsessions: {traits('obsessions')}",
        f"Strengths: {traits('strengths')}",
        f"Weaknesses: {traits('weaknesses')}",
        f"Introduction: {profile.get('introduction')}",
        f"Self-introduction: {profile.get('self_introduction')}",
    ]
    for name in FACT_FIELDS:
        fact = profile.get(name) or {}
        if fact.get("text"):
            lines.append(f"{name.replace('_', ' ').capitalize()}: {fact.get('title')} - {fact['text']}")
    lines.append(f"Summary: {profile.get('personality_summary')}")
    return "\n".join(lines)


def _sentences(text: str) -> list[str]:
    return [s.strip() for s in re.split(r"(?<=[.!?])\s+", text or "") if len(s.strip()) > 3]


def deterministic_voice(profile: dict[str, Any], dossier: Dossier) -> VoiceBrief:
    """A voice from the persona's own fields and the dossier, when no model can compose one."""
    f = dossier.facts
    style = _sentences(re.sub(r"\[[^\]]*\]", "", profile.get("communication_style", "")))
    rules = style[:3] + ["Answer what was asked in your first sentence.",
                         "Use the words of your own record, not general ones."]
    vocabulary = [word for word, _n, _ex in f.get("recurring", [])][:8]
    humour = []
    for name in ("surprising_discovery", "defining_characteristic", "significant_challenge"):
        fact = profile.get(name) or {}
        if fact.get("title") and fact.get("evidence_ids"):
            humour.append(HumourMaterial(material=fact["title"], evidence_ids=fact["evidence_ids"][:2]))
    intro = profile.get("introduction") or ""
    return VoiceBrief(
        speech_rules=rules[:6],
        sentence_shape=style[0] if style else "Short, plain sentences.",
        vocabulary=vocabulary,
        humour_material=humour[:3],
        casual_register=f"Greets a visitor the way it introduced itself: \"{clip(intro, 160)}\"" if intro else "Brief and plain.",
        feelings_register="Speaks of its own feelings briefly, as a figure of speech, tied to what happened to it.",
        uncertainty_style="That is not in my records.",
        never_says=["As an AI", "I hope this helps", "Let me know if you have other questions"],
        example_lines=[VoiceLine(visitor="Hello?", ghost=clip(intro, 200))] if intro else [],
    )


def validate_voice(out: VoiceBrief, dossier: Dossier, profile: dict[str, Any]) -> tuple[VoiceBrief, list[str]]:
    """Hold the voice brief to the record: real keys, real vocabulary, no uncited figures in examples."""
    from app.agents.orchestrator import scrub_citations

    notes: list[str] = []
    known = dossier.keys

    def resolve(key: str) -> str | None:
        return key if key.strip() in known else None

    def prose(text: str, limit: int) -> str:
        cleaned, _ = scrub_citations(text or "", resolve)
        return clip(cleaned, limit)

    source = f"{dossier.text}\n{_persona_sheet(profile)}".lower()
    vocabulary: list[str] = []
    for word in out.vocabulary[:16]:
        word = clip(word.strip().strip("\"'“”‘’"), 60)
        if not word or word.lower() in (v.lower() for v in vocabulary):
            continue
        if word.lower() in source:
            vocabulary.append(word)
        else:
            notes.append(f"Voice word \"{word}\" dropped: not in the repository's records")
    humour: list[HumourMaterial] = []
    for item in out.humour_material[:6]:
        ids = list(dict.fromkeys(k.strip() for k in item.evidence_ids if k.strip() in known))[:3]
        if not ids:
            notes.append(f"Humour material \"{clip(item.material, 60)}\" dropped: no supporting record")
            continue
        humour.append(HumourMaterial(material=prose(item.material, 220), evidence_ids=ids))
    examples: list[VoiceLine] = []
    for line in out.example_lines[:4]:
        text, kept = scrub_citations(line.ghost or "", resolve)
        bare = re.sub(r"\[[^\]]*\]", "", text)
        if re.search(r"\d", bare) and not kept:
            notes.append("Example line dropped: it states figures without a supporting record")
            continue
        examples.append(VoiceLine(visitor=clip(line.visitor, 160), ghost=clip(text, 320)))
    cleaned = VoiceBrief(
        speech_rules=[clip(r.strip(), 320) for r in out.speech_rules[:7] if r.strip()],
        sentence_shape=prose(out.sentence_shape, 320),
        vocabulary=vocabulary[:12],
        humour_material=humour[:5],
        casual_register=prose(out.casual_register, 300),
        feelings_register=prose(out.feelings_register, 300),
        uncertainty_style=clip(re.sub(r"\s*\[[^\]]*\]", "", out.uncertainty_style).strip(), 100),
        never_says=[clip(n.strip(), 120) for n in out.never_says[:6] if n.strip()],
        example_lines=examples,
    )
    return cleaned, notes


def compose_voice(profile: dict[str, Any], dossier: Dossier, llm: LLMClient | None,
                  others: list[dict[str, Any]] | None = None) -> tuple[dict[str, Any], list[str]]:
    """One model call per persona version. Returns the stored voice (with how it was made) and notes.

    `others` are the other ghosts' voices ({ghost_name, uncertainty_style, casual_register}): the
    new voice must not borrow their lines.
    """
    roster = "\n".join(f"- {o['ghost_name']}: missing-record line \"{o.get('uncertainty_style', '')}\"; small talk: "
                       f"{clip(o.get('casual_register', ''), 140)}" for o in (others or []))
    note = f"\n\n## Other ghosts' voices - do not reuse their lines or manner\n{roster}" if roster else ""
    result = execute(
        NAME, llm=llm,
        system=system_prompt("the Persona Curator's voice coach", VOICE_TASK),
        user=lambda: (f"Repository: {dossier.full_name}\n\n## The persona\n{_persona_sheet(profile)}\n\n"
                      f"{wrap_evidence(clip(dossier.text, 14000))}{note}\n\nWrite the voice brief."),
        schema=VoiceBrief,
        deterministic=lambda: deterministic_voice(profile, dossier),
        temperature=0.8,
    )
    voice, notes = validate_voice(result.output, dossier, profile)
    if result.error:
        notes.append(f"Voice composed by rule: language model unavailable ({result.error[:120]})")
    return {**voice.model_dump(), "mode": "llm" if result.mode == "llm" else "rule", "model": result.model}, notes
