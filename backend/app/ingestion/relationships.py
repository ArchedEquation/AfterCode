"""Relationship builder: the edges of the historical evidence graph.

Only links with a concrete textual or structural basis are created here, and
every edge records that basis. All of them are `documented`; inferred edges
come later from agent findings and are stored as claims, never as facts.

Temporal proximity alone never produces an edge.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from app.ingestion.normalize import NormalizedHistory, RawCollection

RELATIONSHIP_TYPES = (
    "INTRODUCED_BY",
    "DISCUSSED_IN",
    "RESOLVES",
    "REFERENCES",
    "MODIFIES",
    "DEPENDS_ON",
    "CONTRADICTS",
    "IMPLEMENTS",
    "PROPOSES",
)

_CLOSING = re.compile(
    r"\b(?:fix(?:e[sd])?|close[sd]?|resolve[sd]?)\s*:?\s+((?:(?:#|GH-)\d+(?:\s*(?:,|and)\s*)?)+)", re.I
)
_NUMBER = re.compile(r"(?:#|GH-)(\d{1,6})\b", re.I)
_MERGE_PR = re.compile(r"^Merge pull request #(\d+)\b")
_SQUASH_PR = re.compile(r"\(#(\d+)\)\s*$")


@dataclass(frozen=True)
class RelationshipDraft:
    source_key: str
    target_key: str
    relationship_type: str
    origin: str
    basis: str
    confidence: float = 1.0


def extract_references(text: str) -> tuple[set[int], set[int]]:
    """Return (numbers closed via a closing keyword, numbers merely mentioned)."""
    closing: set[int] = set()
    for match in _CLOSING.finditer(text or ""):
        closing.update(int(n) for n in _NUMBER.findall(match.group(1)))
    mentioned = {int(n) for n in _NUMBER.findall(text or "")} - closing
    return closing, mentioned


def build_relationships(raw: RawCollection, history: NormalizedHistory) -> list[RelationshipDraft]:
    evidence = history.evidence
    edges: dict[tuple[str, str, str], RelationshipDraft] = {}

    def target_for(number: int) -> str | None:
        for prefix in ("pr", "issue"):
            if f"{prefix}:{number}" in evidence:
                return f"{prefix}:{number}"
        return None

    def add(source: str, target: str | None, kind: str, basis: str) -> None:
        if target is None or source == target or source not in evidence or target not in evidence:
            return  # never create an edge to something we did not actually collect
        edges.setdefault((source, target, kind), RelationshipDraft(source, target, kind, "documented", basis))

    # commits -> issues / pull requests
    for commit in raw.commits:
        source = history.commit_keys.get(commit.sha)
        if source is None:
            continue
        message = f"{commit.subject}\n{commit.body}"
        implemented: set[int] = set()
        if m := _MERGE_PR.match(commit.subject):
            implemented.add(int(m.group(1)))
        elif m := _SQUASH_PR.search(commit.subject):
            implemented.add(int(m.group(1)))
        for number in implemented:
            if f"pr:{number}" in evidence:
                add(source, f"pr:{number}", "IMPLEMENTS", f"commit subject names pull request #{number}")
        closing, mentioned = extract_references(message)
        for number in closing:
            add(source, target_for(number), "RESOLVES", f"closing keyword for #{number} in commit message")
        for number in mentioned - implemented:
            add(source, target_for(number), "REFERENCES", f"#{number} mentioned in commit message")

    # pull requests / issues -> what they close or mention; merge commits
    for key, draft in evidence.items():
        if draft.source_type not in ("pull_request", "issue"):
            continue
        number = draft.meta.get("number")
        closing, mentioned = extract_references(f"{draft.title}\n{draft.meta.get('body', '')}")
        closing.discard(number)
        mentioned.discard(number)
        if draft.source_type == "pull_request":
            for n in closing:
                add(key, target_for(n), "RESOLVES", f"closing keyword for #{n} in pull request description")
            if sha := draft.meta.get("merge_commit_sha"):
                add(history.commit_keys.get(sha, ""), key, "IMPLEMENTS", "GitHub records this as the merge commit")
        else:
            mentioned |= closing
        for n in mentioned:
            add(key, target_for(n), "REFERENCES", f"#{n} mentioned in the description")
        if draft.meta.get("milestone"):
            for ms_key, ms in evidence.items():
                if ms.source_type == "milestone" and ms.title == draft.meta["milestone"]:
                    add(key, ms_key, "REFERENCES", "assigned to this GitHub milestone")

    # releases -> tagged commit
    for key, draft in evidence.items():
        if draft.source_type == "release" and (sha := draft.meta.get("commit_sha")):
            add(key, history.commit_keys.get(sha), "REFERENCES", "the release tag points at this commit")

    # derived change records -> introducing commit / touched manifest
    for change in raw.dependency_changes:
        key = f"dep:{change.commit.short_sha}:{change.path}"
        add(key, history.commit_keys.get(change.commit.sha), "INTRODUCED_BY", "computed from this commit's manifest diff")
        add(key, f"manifest:{change.path}", "MODIFIES", "the change edits this manifest")
    for change in raw.architecture_changes:
        key = f"arch:{change.commit.short_sha}"
        add(key, history.commit_keys.get(change.commit.sha), "INTRODUCED_BY", "computed from this commit's file changes")
        for mod in change.added_modules:
            add(f"module:{mod}", history.commit_keys.get(change.commit.sha), "INTRODUCED_BY", "first files in this directory were added by this commit")

    # module import graph
    for mod in raw.analysis.modules.values():
        for target, count in mod.internal_imports.items():
            add(f"module:{mod.path}", f"module:{target}", "DEPENDS_ON", f"{count} import statement(s) at HEAD")

    return list(edges.values())
