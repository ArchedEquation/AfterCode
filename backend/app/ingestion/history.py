"""Deterministic facts derived from commit history.

Nothing here interprets intent. Each function reports what the diff data shows:
which dependencies changed, which directories appeared or vanished, how busy
the project was, and how long it went quiet.
"""

from __future__ import annotations

import math
import re
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from app.ingestion.code_analysis import is_vendored, module_of
from app.ingestion.dependencies import (
    DependencyDiff,
    diff_dependencies,
    ecosystem,
    is_manifest,
    parse_manifest,
)
from app.ingestion.git_repo import BlobReader, Commit

_KEYWORDS = re.compile(
    r"\b(refactor|rewrite|rewrote|migrat\w+|introduc\w+|deprecat\w+|breaking|redesign\w*|"
    r"replace[sd]?|switch(?:ed)? to|drop(?:ped)? support|remove[sd]? support|initial|"
    r"restructur\w+|overhaul\w*|port(?:ed)? to|upgrade[sd]? to|architecture)\b",
    re.I,
)
_ISSUE_REF = re.compile(r"(?:#|GH-)(\d+)", re.I)


@dataclass
class DependencyChange:
    commit: Commit
    path: str
    ecosystem: str
    diff: DependencyDiff


@dataclass
class ArchitectureChange:
    commit: Commit
    added_modules: dict[str, int] = field(default_factory=dict)
    removed_modules: dict[str, int] = field(default_factory=dict)
    moves: dict[tuple[str, str], int] = field(default_factory=dict)
    rename_count: int = 0

    def describe(self) -> str:
        parts: list[str] = []
        for mod, n in sorted(self.added_modules.items()):
            parts.append(f"added directory `{mod}/` ({n} files)")
        for mod, n in sorted(self.removed_modules.items()):
            parts.append(f"removed directory `{mod}/` ({n} files)")
        for (src, dst), n in sorted(self.moves.items(), key=lambda kv: -kv[1])[:4]:
            parts.append(f"moved {n} files from `{src}/` to `{dst}/`")
        if not parts and self.rename_count:
            parts.append(f"renamed {self.rename_count} files")
        return "; ".join(parts)

    def title(self) -> str:
        if self.added_modules and not self.removed_modules and not self.moves:
            return "New directory: " + ", ".join(f"{m}/" for m in sorted(self.added_modules))
        if self.removed_modules and not self.added_modules and not self.moves:
            return "Directory removed: " + ", ".join(f"{m}/" for m in sorted(self.removed_modules))
        return "Source tree restructured"


@dataclass
class InactivityGap:
    start: datetime
    end: datetime
    before_sha: str
    after_sha: str

    @property
    def days(self) -> int:
        return (self.end - self.start).days


def collect_dependency_history(
    commits: list[Commit],
    reader: BlobReader,
    *,
    max_manifests: int = 8,
    max_per_manifest: int = 150,
) -> list[DependencyChange]:
    """Diff each manifest across the commits that touched it."""
    touches: dict[str, list[tuple[Commit, str | None, str]]] = defaultdict(list)
    for commit in commits:
        if commit.is_merge:
            continue
        for change in commit.files:
            if is_manifest(change.path) and len(change.path.split("/")) <= 3 and not is_vendored(change.path):
                touches[change.path].append((commit, change.old_path, change.status))

    cache: dict[str, dict[str, str]] = {}

    def deps_at(sha: str, path: str) -> dict[str, str]:
        spec = f"{sha}:{path}"
        if spec not in cache:
            cache[spec] = parse_manifest(path, reader.read_text(spec, max_bytes=500_000))
        return cache[spec]

    changes: list[DependencyChange] = []
    ranked = sorted(touches.items(), key=lambda kv: (len(kv[0].split("/")), -len(kv[1])))
    for path, entries in ranked[:max_manifests]:
        if len(entries) > max_per_manifest:
            half = max_per_manifest // 2
            entries = entries[:half] + entries[-half:]
        for commit, old_path, status in entries:
            new = {} if status == "D" else deps_at(commit.sha, path)
            if status == "A" or not commit.parents:
                old: dict[str, str] = {}
            else:
                old = deps_at(commit.parents[0], old_path or path)
            diff = diff_dependencies(old, new)
            if diff:
                changes.append(DependencyChange(commit, path, ecosystem(path) or "", diff))
    changes.sort(key=lambda c: c.commit.authored_at)
    return changes


def detect_architecture_changes(commits: list[Commit]) -> list[ArchitectureChange]:
    """Find commits where directories appear, disappear, or files move between them."""
    live: Counter[str] = Counter()
    peak: Counter[str] = Counter()
    per_commit: list[tuple[Commit, Counter, Counter, Counter, int, dict, dict]] = []

    for commit in commits:
        if commit.is_merge:
            continue
        created: Counter[str] = Counter()
        deleted: Counter[str] = Counter()
        moves: Counter[tuple[str, str]] = Counter()
        renames = 0
        for change in commit.files:
            if is_vendored(change.path):
                continue
            mod = module_of(change.path)
            if change.status == "A":
                created[mod] += 1
            elif change.status == "D":
                deleted[mod] += 1
            elif change.status == "R" and change.old_path:
                renames += 1
                old_mod = module_of(change.old_path)
                if old_mod != mod:
                    moves[(old_mod, mod)] += 1
                    created[mod] += 1
                    deleted[old_mod] += 1
        before = {m: live[m] for m in set(created) | set(deleted)}
        for mod, n in created.items():
            live[mod] += n
            peak[mod] = max(peak[mod], live[mod])
        for mod, n in deleted.items():
            live[mod] = max(0, live[mod] - n)
        after = {m: live[m] for m in before}
        per_commit.append((commit, created, deleted, moves, renames, before, after))

    results: list[ArchitectureChange] = []
    first = True
    for commit, created, deleted, moves, renames, before, after in per_commit:
        if first:
            first = False  # the initial import is the project's origin, not a change
            continue
        change = ArchitectureChange(commit=commit, rename_count=renames)
        for mod, n in created.items():
            if mod != "(root)" and before.get(mod, 0) == 0 and peak[mod] >= 3:
                change.added_modules[mod] = n
        for mod in deleted:
            if mod != "(root)" and before.get(mod, 0) > 0 and after.get(mod, 0) == 0 and peak[mod] >= 3:
                change.removed_modules[mod] = before[mod]
        significant_moves = {k: v for k, v in moves.items() if v >= 3}
        if significant_moves:
            change.moves = significant_moves
        if change.added_modules or change.removed_modules or change.moves or renames >= 10:
            results.append(change)
    return results


def issue_references(text: str) -> set[int]:
    return {int(n) for n in _ISSUE_REF.findall(text or "") if len(n) < 7}


def score_commit(
    commit: Commit,
    *,
    is_first: bool,
    is_last: bool,
    tagged: bool,
    dependency_changed: bool,
    architecture_changed: bool,
) -> float:
    """Heuristic 0..1 prominence used to rank commits for timelines and prompts."""
    if is_first:
        return 1.0
    score = 0.08
    churn = commit.churn
    if churn:
        score += min(0.28, math.log10(1 + churn) / 14)
    if len(commit.files) >= 15:
        score += 0.06
    if dependency_changed:
        score += 0.16
    if architecture_changed:
        score += 0.28
    if tagged:
        score += 0.2
    message = f"{commit.subject}\n{commit.body}"
    if _KEYWORDS.search(message):
        score += 0.12
    if issue_references(message):
        score += 0.06
    if len(commit.body) > 200:
        score += 0.05
    if commit.is_merge:
        score = min(score, 0.3)
    if is_last:
        score = max(score, 0.75)
    return round(min(score, 0.98), 3)


def monthly_activity(commits: list[Commit]) -> list[dict[str, object]]:
    """Commits and distinct authors per calendar month, including empty months."""
    if not commits:
        return []
    counts: Counter[str] = Counter()
    authors: dict[str, set[str]] = defaultdict(set)
    for c in commits:
        key = c.authored_at.strftime("%Y-%m")
        counts[key] += 1
        authors[key].add(c.author_email or c.author_name)
    start, end = commits[0].authored_at, commits[-1].authored_at
    months: list[dict[str, object]] = []
    year, month = start.year, start.month
    while (year, month) <= (end.year, end.month):
        key = f"{year:04d}-{month:02d}"
        months.append({"month": key, "commits": counts.get(key, 0), "authors": len(authors.get(key, ()))})
        month += 1
        if month > 12:
            year, month = year + 1, 1
    return months


def inactivity_gaps(commits: list[Commit], *, min_days: int = 120, limit: int = 6) -> list[InactivityGap]:
    gaps: list[InactivityGap] = []
    for prev, cur in zip(commits, commits[1:]):
        if cur.authored_at - prev.authored_at >= timedelta(days=min_days):
            gaps.append(InactivityGap(prev.authored_at, cur.authored_at, prev.sha, cur.sha))
    gaps.sort(key=lambda g: -g.days)
    return sorted(gaps[:limit], key=lambda g: g.start)
