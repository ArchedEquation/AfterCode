"""Normalization: raw git + GitHub records -> one common historical event model.

Pure functions, no database and no network, so the whole transformation is
testable from fixtures. Output is a `NormalizedHistory` of drafts that
`persist.py` writes in one transaction.

Every evidence draft carries a stable citation key (`external_id`) such as
`commit:1a2b3c4d5e`, `issue:42`, `pr:51`, `doc:README.md#roadmap`. Agents cite
those keys; the validator resolves them. Source URLs are either copied from
GitHub's API responses or built from the verified owner/name/sha - never guessed.
"""

from __future__ import annotations

import hashlib
import re
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import PurePosixPath
from typing import Any
from urllib.parse import quote

from app.github.url import RepoRef
from app.ingestion.code_analysis import (
    CodeAnalysis,
    is_notable_path,
    is_roadmap_path,
    is_vendored,
    module_of,
)
from app.ingestion.git_repo import Commit, Tag
from app.ingestion.history import (
    ArchitectureChange,
    DependencyChange,
    score_commit,
)

EVENT_TYPES = (
    "commit",
    "issue_opened",
    "issue_closed",
    "pull_request_created",
    "pull_request_merged",
    "release_published",
    "file_created",
    "file_deleted",
    "dependency_changed",
    "architecture_changed",
    "roadmap_updated",
)

_NOREPLY = re.compile(r"^(?:\d+\+)?([A-Za-z0-9-]+)@users\.noreply\.github\.com$")
_BOT_NAMES = ("dependabot", "renovate", "greenkeeper", "github-actions", "snyk-bot", "codecov")
_HEADING = re.compile(r"^(#{1,4})\s+(.+?)\s*#*\s*$")
_INTERESTING_HEADING = re.compile(
    r"road\s?map|to-?do|future|planned|plans?\b|goals?|vision|motivation|\bwhy\b|about|overview|"
    r"introduction|features|status|limitations|known issues|not (?:yet )?(?:implemented|supported)|"
    r"coming soon|wish\s?list|ideas|deprecat|unmaintained|maintenance|architecture|design|"
    r"philosophy|principles|how it works|breaking|migration|alternatives|comparison|non-goals|"
    r"what is|background|history|changelog",
    re.I,
)


def clean(text: str | None) -> str:
    return (text or "").replace("\x00", "").strip()


def clip(text: str | None, limit: int) -> str:
    text = clean(text)
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def parse_time(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(timezone.utc)
    except ValueError:
        return None


def github_slug(heading: str) -> str:
    slug = re.sub(r"[^\w\- ]", "", heading.strip().lower())
    return slug.replace(" ", "-")


@dataclass
class EvidenceDraft:
    source_type: str
    external_id: str
    title: str
    source_url: str
    content: str
    occurred_at: datetime | None = None
    actor: str | None = None
    meta: dict[str, Any] = field(default_factory=dict)

    @property
    def content_hash(self) -> str:
        return hashlib.sha256(f"{self.title}\n{self.content}".encode("utf-8", "replace")).hexdigest()


@dataclass
class EventDraft:
    """The common historical event model (spec section 8)."""

    event_type: str
    timestamp: datetime
    title: str
    description: str
    source_url: str
    evidence_key: str
    actor: str | None = None
    references: list[str] = field(default_factory=list)
    significance: float = 0.0
    raw: dict[str, Any] = field(default_factory=dict)

    def to_common_model(self, event_id: str, repository_id: str) -> dict[str, Any]:
        return {
            "event_id": event_id,
            "repository_id": repository_id,
            "event_type": self.event_type,
            "timestamp": self.timestamp.isoformat().replace("+00:00", "Z"),
            "actor": self.actor,
            "title": self.title,
            "description": self.description,
            "references": [self.evidence_key, *self.references],
            "source_url": self.source_url,
        }


@dataclass
class ContributorDraft:
    identity_key: str
    display_name: str
    github_login: str | None = None
    commit_count: int = 0
    first_activity_at: datetime | None = None
    last_activity_at: datetime | None = None
    additions: int = 0
    deletions: int = 0
    modules: Counter = field(default_factory=Counter)
    months: set[str] = field(default_factory=set)
    issues_opened: int = 0
    prs_opened: int = 0
    prs_merged: int = 0
    comments: int = 0
    reviews: int = 0
    reviewed_authors: Counter = field(default_factory=Counter)
    is_bot: bool = False

    def touch(self, when: datetime | None) -> None:
        if when is None:
            return
        if self.first_activity_at is None or when < self.first_activity_at:
            self.first_activity_at = when
        if self.last_activity_at is None or when > self.last_activity_at:
            self.last_activity_at = when

    def meta(self) -> dict[str, Any]:
        return {
            "additions": self.additions,
            "deletions": self.deletions,
            "top_modules": [{"module": m, "commits": n} for m, n in self.modules.most_common(6)],
            "active_months": len(self.months),
            "issues_opened": self.issues_opened,
            "prs_opened": self.prs_opened,
            "prs_merged": self.prs_merged,
            "comments": self.comments,
            "reviews": self.reviews,
            "reviewed_authors": [
                {"login": a, "comments": n} for a, n in self.reviewed_authors.most_common(5)
            ],
            "is_bot": self.is_bot,
        }


@dataclass
class ArtifactDraft:
    path: str
    artifact_type: str
    language: str | None
    size_bytes: int
    evidence_key: str | None
    meta: dict[str, Any] = field(default_factory=dict)


@dataclass
class RawCollection:
    ref: RepoRef
    repo_meta: dict[str, Any]
    head_sha: str
    commits: list[Commit]
    tags: list[Tag] = field(default_factory=list)
    issues: list[dict[str, Any]] = field(default_factory=list)
    pulls: list[dict[str, Any]] = field(default_factory=list)
    releases: list[dict[str, Any]] = field(default_factory=list)
    milestones: list[dict[str, Any]] = field(default_factory=list)
    issue_comments: list[dict[str, Any]] = field(default_factory=list)
    review_comments: list[dict[str, Any]] = field(default_factory=list)
    email_logins: dict[str, str] = field(default_factory=dict)
    analysis: CodeAnalysis = field(default_factory=CodeAnalysis)
    dependency_changes: list[DependencyChange] = field(default_factory=list)
    architecture_changes: list[ArchitectureChange] = field(default_factory=list)


@dataclass
class NormalizedHistory:
    evidence: dict[str, EvidenceDraft] = field(default_factory=dict)
    events: list[EventDraft] = field(default_factory=list)
    contributors: dict[str, ContributorDraft] = field(default_factory=dict)
    artifacts: list[ArtifactDraft] = field(default_factory=list)
    commit_keys: dict[str, str] = field(default_factory=dict)  # full sha -> evidence key
    stats: dict[str, Any] = field(default_factory=dict)

    def add_evidence(self, draft: EvidenceDraft) -> EvidenceDraft:
        self.evidence.setdefault(draft.external_id, draft)
        return self.evidence[draft.external_id]


def _is_bot(name: str | None) -> bool:
    lowered = (name or "").lower()
    return lowered.endswith("[bot]") or any(b in lowered for b in _BOT_NAMES)


def _login(user: dict[str, Any] | None) -> str | None:
    return user.get("login") if isinstance(user, dict) else None


class _Contributors:
    def __init__(self, email_logins: dict[str, str]):
        self.by_key: dict[str, ContributorDraft] = {}
        self.email_logins = {k.lower(): v for k, v in email_logins.items()}

    def for_login(self, login: str) -> ContributorDraft:
        key = f"gh:{login.lower()}"
        if key not in self.by_key:
            self.by_key[key] = ContributorDraft(key, login, github_login=login, is_bot=_is_bot(login))
        return self.by_key[key]

    def _login_for(self, commit: Commit) -> str | None:
        login = self.email_logins.get(commit.author_email)
        if login is None and (m := _NOREPLY.match(commit.author_email)):
            login = m.group(1)
        return login

    def learn(self, commits: list[Commit]) -> None:
        """Remember which author names are tied to a GitHub login by any of their emails."""
        self.name_logins: dict[str, str] = {}
        for commit in commits:
            if commit.author_name and (login := self._login_for(commit)):
                self.name_logins.setdefault(commit.author_name.lower(), login)

    def for_commit(self, commit: Commit) -> ContributorDraft:
        login = self._login_for(commit) or getattr(self, "name_logins", {}).get(commit.author_name.lower())
        if login:
            contributor = self.for_login(login)
            if contributor.display_name == login and commit.author_name:
                contributor.display_name = commit.author_name
            return contributor
        # Without a login, commits are grouped by exact author name (one person often commits
        # under several emails). Only a hash is kept: emails are never stored or exposed.
        identity = commit.author_name.lower() or commit.author_email
        digest = hashlib.sha256(identity.encode("utf-8", "replace")).hexdigest()
        key = f"git:{digest[:16]}"
        if key not in self.by_key:
            name = commit.author_name or "unknown author"
            self.by_key[key] = ContributorDraft(key, name, is_bot=_is_bot(name))
        return self.by_key[key]


def _commit_content(commit: Commit) -> str:
    lines = [commit.subject]
    if commit.body:
        lines += ["", clip(commit.body, 2000)]
    if commit.files:
        added = sum(f.added for f in commit.files)
        deleted = sum(f.deleted for f in commit.files)
        lines += ["", f"Files changed: {len(commit.files)} (+{added} / -{deleted})"]
        ranked = sorted(commit.files, key=lambda f: -(f.added + f.deleted))[:12]
        for f in ranked:
            label = {"A": "added", "D": "deleted", "R": "renamed", "M": "modified"}.get(f.status, "modified")
            origin = f" (from {f.old_path})" if f.old_path else ""
            lines.append(f"- {label}: {f.path}{origin} (+{f.added}/-{f.deleted})")
        if len(commit.files) > 12:
            lines.append(f"- ... and {len(commit.files) - 12} more files")
    elif commit.is_merge:
        lines += ["", "Merge commit."]
    return clean("\n".join(lines))


def split_markdown_sections(text: str) -> list[tuple[str, int, str]]:
    """Return (heading, level, body) for ATX and setext headings, skipping code fences."""
    sections: list[tuple[str, int, list[str]]] = []
    in_fence = False
    lines = text.splitlines()
    for i, line in enumerate(lines):
        stripped = line.strip()
        if stripped.startswith(("```", "~~~")):
            in_fence = not in_fence
        heading: tuple[str, int] | None = None
        if not in_fence:
            if m := _HEADING.match(line):
                heading = (m.group(2).strip(), len(m.group(1)))
            elif (
                i + 1 < len(lines)
                and stripped
                and re.fullmatch(r"(=+|-{3,})", lines[i + 1].strip())
                and not re.fullmatch(r"(=+|-+)", stripped)
            ):
                heading = (stripped, 1 if lines[i + 1].strip().startswith("=") else 2)
        if heading:
            sections.append((heading[0], heading[1], []))
        elif sections:
            if not (not in_fence and re.fullmatch(r"(=+|-{3,})", stripped) and not sections[-1][2]):
                sections[-1][2].append(line)
    return [(h, lvl, "\n".join(body).strip()) for h, lvl, body in sections]


def normalize(raw: RawCollection) -> NormalizedHistory:
    out = NormalizedHistory()
    base = raw.ref.html_url
    head = raw.head_sha
    people = _Contributors(raw.email_logins)

    def blob_url(path: str, anchor: str = "") -> str:
        return f"{base}/blob/{head}/{quote(path)}{anchor}"

    # ---- repository record ------------------------------------------------
    meta = raw.repo_meta
    repo_lines = [
        f"Repository: {raw.ref.full_name}",
        f"Description: {meta.get('description') or '(none)'}",
        f"Created on GitHub: {meta.get('created_at')}",
        f"Last push: {meta.get('pushed_at')}",
        f"Primary language: {meta.get('language') or 'unknown'}",
        f"Archived: {bool(meta.get('archived'))}",
        f"Stars: {meta.get('stargazers_count', 0)}, forks: {meta.get('forks_count', 0)}, "
        f"open issues and PRs: {meta.get('open_issues_count', 0)}",
    ]
    if meta.get("topics"):
        repo_lines.append("Topics: " + ", ".join(meta["topics"][:20]))
    if isinstance(meta.get("license"), dict) and meta["license"].get("spdx_id"):
        repo_lines.append(f"License: {meta['license']['spdx_id']}")
    if meta.get("homepage"):
        repo_lines.append(f"Homepage: {clip(meta['homepage'], 200)}")
    if meta.get("fork") and isinstance(meta.get("parent"), dict):
        repo_lines.append(f"Fork of: {meta['parent'].get('full_name')}")
    out.add_evidence(
        EvidenceDraft(
            "repository", "repo:metadata", f"{raw.ref.full_name} repository record", base,
            "\n".join(repo_lines), occurred_at=parse_time(meta.get("created_at")),
            actor=_login(meta.get("owner")),
            meta={"archived": bool(meta.get("archived")), "fork": bool(meta.get("fork"))},
        )
    )

    # ---- commits -----------------------------------------------------------
    dep_by_sha: dict[str, list[DependencyChange]] = defaultdict(list)
    for change in raw.dependency_changes:
        dep_by_sha[change.commit.sha].append(change)
    arch_by_sha = {c.commit.sha: c for c in raw.architecture_changes}
    tagged = {t.commit_sha for t in raw.tags}
    commits = raw.commits
    people.learn(commits)

    for i, commit in enumerate(commits):
        key = f"commit:{commit.short_sha}"
        url = f"{base}/commit/{commit.sha}"
        person = people.for_commit(commit)
        person.commit_count += 1
        person.touch(commit.authored_at)
        person.months.add(commit.authored_at.strftime("%Y-%m"))
        if not commit.is_merge:
            person.additions += sum(f.added for f in commit.files)
            person.deletions += sum(f.deleted for f in commit.files)
            for mod in {module_of(f.path) for f in commit.files if not is_vendored(f.path)}:
                person.modules[mod] += 1

        significance = score_commit(
            commit,
            is_first=i == 0,
            is_last=i == len(commits) - 1,
            tagged=commit.sha in tagged,
            dependency_changed=commit.sha in dep_by_sha,
            architecture_changed=commit.sha in arch_by_sha,
        )
        out.commit_keys[commit.sha] = key
        out.add_evidence(
            EvidenceDraft(
                "commit", key, clip(commit.subject, 200) or "(no commit message)", url,
                _commit_content(commit), occurred_at=commit.authored_at, actor=person.display_name,
                meta={
                    "sha": commit.sha,
                    "files_changed": len(commit.files),
                    "additions": sum(f.added for f in commit.files),
                    "deletions": sum(f.deleted for f in commit.files),
                    "is_merge": commit.is_merge,
                    "significance": significance,
                },
            )
        )
        out.events.append(
            EventDraft(
                "commit", commit.authored_at, clip(commit.subject, 200) or "(no commit message)",
                clip(commit.body, 1500), url, key, actor=person.identity_key,
                significance=significance,
                raw={"sha": commit.sha, "parents": commit.parents, "files_changed": len(commit.files)},
            )
        )

        if commit.is_merge:
            continue
        for f in commit.files:
            if is_vendored(f.path):
                continue
            if f.status in ("A", "D") and is_notable_path(f.path):
                created = f.status == "A"
                out.events.append(
                    EventDraft(
                        "file_created" if created else "file_deleted", commit.authored_at,
                        f"{'Added' if created else 'Deleted'} {f.path}",
                        f"{f.path} was {'added' if created else 'deleted'} in commit "
                        f"{commit.short_sha}: {clip(commit.subject, 160)}",
                        url, key, actor=person.identity_key,
                        significance=0.4 if created else 0.45,
                        raw={"path": f.path, "sha": commit.sha},
                    )
                )
            if f.status != "D" and is_roadmap_path(f.path):
                out.events.append(
                    EventDraft(
                        "roadmap_updated", commit.authored_at, f"Roadmap document updated: {f.path}",
                        f"{f.path} changed (+{f.added}/-{f.deleted}) in commit {commit.short_sha}: "
                        f"{clip(commit.subject, 160)}",
                        url, key, actor=person.identity_key, significance=0.5,
                        raw={"path": f.path, "sha": commit.sha},
                    )
                )

    # ---- dependency and architecture changes -------------------------------
    for change in raw.dependency_changes:
        commit = change.commit
        key = f"dep:{commit.short_sha}:{change.path}"
        url = f"{base}/commit/{commit.sha}"
        summary = change.diff.summary()
        person = people.for_commit(commit)
        out.add_evidence(
            EvidenceDraft(
                "dependency_change", key, f"{change.path}: {clip(summary, 140)}", url,
                f"Dependency manifest {change.path} ({change.ecosystem}) changed in commit "
                f"{commit.short_sha} ({clip(commit.subject, 200)}).\n{change.diff.summary(limit=40)}",
                occurred_at=commit.authored_at, actor=person.display_name,
                meta={
                    "path": change.path, "ecosystem": change.ecosystem, "sha": commit.sha,
                    "added": sorted(change.diff.added), "removed": sorted(change.diff.removed),
                    "changed": sorted(change.diff.changed),
                },
            )
        )
        size = len(change.diff.added) + len(change.diff.removed) + len(change.diff.changed)
        out.events.append(
            EventDraft(
                "dependency_changed", commit.authored_at, f"Dependencies changed in {change.path}",
                summary, url, key, actor=person.identity_key,
                references=[out.commit_keys[commit.sha]],
                significance=round(min(0.75, 0.42 + size / 40), 3),
                raw={"path": change.path, "sha": commit.sha},
            )
        )

    for change in raw.architecture_changes:
        commit = change.commit
        key = f"arch:{commit.short_sha}"
        url = f"{base}/commit/{commit.sha}"
        person = people.for_commit(commit)
        description = change.describe()
        out.add_evidence(
            EvidenceDraft(
                "architecture_change", key, change.title(), url,
                f"Commit {commit.short_sha} ({clip(commit.subject, 200)}) {description}.",
                occurred_at=commit.authored_at, actor=person.display_name,
                meta={
                    "sha": commit.sha,
                    "added_modules": sorted(change.added_modules),
                    "removed_modules": sorted(change.removed_modules),
                    "rename_count": change.rename_count,
                },
            )
        )
        out.events.append(
            EventDraft(
                "architecture_changed", commit.authored_at, change.title(),
                f"Commit {commit.short_sha} {description}.", url, key, actor=person.identity_key,
                references=[out.commit_keys[commit.sha]], significance=0.8,
                raw={"sha": commit.sha},
            )
        )

    # ---- issues and pull requests ------------------------------------------
    comments_by_number: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for comment in raw.issue_comments:
        try:
            number = int(str(comment.get("issue_url", "")).rsplit("/", 1)[-1])
        except ValueError:
            continue
        comments_by_number[number].append(comment)
        if login := _login(comment.get("user")):
            person = people.for_login(login)
            person.comments += 1
            person.touch(parse_time(comment.get("created_at")))
    reviews_by_number: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for comment in raw.review_comments:
        try:
            number = int(str(comment.get("pull_request_url", "")).rsplit("/", 1)[-1])
        except ValueError:
            continue
        reviews_by_number[number].append(comment)

    pulls_by_number = {p["number"]: p for p in raw.pulls if "number" in p}
    records: dict[int, dict[str, Any]] = {}
    for issue in raw.issues:
        if "number" in issue:
            records[issue["number"]] = issue
    for number, pull in pulls_by_number.items():
        records.setdefault(number, pull)

    issue_count = pr_count = 0
    for number, record in sorted(records.items()):
        pull = pulls_by_number.get(number)
        is_pr = pull is not None or "pull_request" in record
        author = _login(record.get("user"))
        created = parse_time(record.get("created_at"))
        closed = parse_time(record.get("closed_at"))
        merged = parse_time(
            (pull or {}).get("merged_at") or (record.get("pull_request") or {}).get("merged_at")
        )
        labels = [l.get("name", "") for l in record.get("labels", []) if isinstance(l, dict)]
        title = clip(record.get("title"), 240) or f"#{number}"
        url = record.get("html_url") or f"{base}/{'pull' if is_pr else 'issues'}/{number}"
        state = "merged" if merged else record.get("state", "unknown")
        milestone = (record.get("milestone") or {}).get("title") if record.get("milestone") else None

        lines = [
            f"{'Pull request' if is_pr else 'Issue'} #{number}: {title}",
            f"State: {state}"
            + (f" ({record['state_reason']})" if record.get("state_reason") else "")
            + f" | opened {record.get('created_at')} by {author or 'unknown'}"
            + (f" | closed {record.get('closed_at')}" if closed else "")
            + (f" | merged {merged.isoformat()}" if merged else ""),
        ]
        if labels:
            lines.append("Labels: " + ", ".join(labels[:12]))
        if milestone:
            lines.append(f"Milestone: {milestone}")
        if pull and pull.get("base") and pull.get("head"):
            lines.append(
                f"Branches: {clip(str(pull['head'].get('label')), 80)} -> "
                f"{clip(str(pull['base'].get('ref')), 80)}"
            )
        lines += ["", clip(record.get("body"), 4000) or "(no description)"]
        thread = sorted(comments_by_number.get(number, []), key=lambda c: c.get("created_at") or "")
        if thread:
            lines += ["", f"Discussion ({len(thread)} comments fetched):"]
            for c in thread[:8]:
                lines.append(f"[{_login(c.get('user')) or 'unknown'} on {c.get('created_at')}] {clip(c.get('body'), 700)}")
        reviewers: Counter[str] = Counter()
        review_thread = sorted(reviews_by_number.get(number, []), key=lambda c: c.get("created_at") or "")
        for c in review_thread:
            reviewer = _login(c.get("user"))
            if reviewer and reviewer != author:
                reviewers[reviewer] += 1
                person = people.for_login(reviewer)
                person.reviews += 1
                person.touch(parse_time(c.get("created_at")))
                if author:
                    person.reviewed_authors[author] += 1
        if review_thread:
            lines += ["", f"Code review ({len(review_thread)} review comments fetched):"]
            for c in review_thread[:5]:
                lines.append(
                    f"[{_login(c.get('user')) or 'unknown'} on {clip(c.get('path'), 120)}] {clip(c.get('body'), 500)}"
                )

        key = f"{'pr' if is_pr else 'issue'}:{number}"
        out.add_evidence(
            EvidenceDraft(
                "pull_request" if is_pr else "issue", key, title, url, clean("\n".join(lines)),
                occurred_at=created, actor=author,
                meta={
                    "number": number, "state": state, "state_reason": record.get("state_reason"),
                    "labels": labels, "comments": record.get("comments", 0), "milestone": milestone,
                    "closed_at": closed.isoformat() if closed else None,
                    "merged_at": merged.isoformat() if merged else None,
                    "merge_commit_sha": (pull or {}).get("merge_commit_sha") if merged else None,
                    "draft": bool((pull or record).get("draft")),
                    "reviewers": [r for r, _ in reviewers.most_common(8)],
                    "body": clip(record.get("body"), 6000),
                },
            )
        )
        actor_key = None
        if author:
            person = people.for_login(author)
            person.touch(created)
            actor_key = person.identity_key
            if is_pr:
                person.prs_opened += 1
                person.prs_merged += 1 if merged else 0
            else:
                person.issues_opened += 1
        discussion = min(0.4, (record.get("comments") or 0) / 40)
        raw_ref = {"number": number, "labels": labels}
        if created:
            out.events.append(
                EventDraft(
                    "pull_request_created" if is_pr else "issue_opened", created, title,
                    clip(record.get("body"), 600), url, key, actor=actor_key,
                    significance=round(0.2 + discussion, 3), raw=raw_ref,
                )
            )
        if is_pr:
            pr_count += 1
            if merged:
                merger = _login((pull or {}).get("merged_by"))
                out.events.append(
                    EventDraft(
                        "pull_request_merged", merged, f"Merged: {title}",
                        f"Pull request #{number} was merged.", url, key,
                        actor=people.for_login(merger).identity_key if merger else actor_key,
                        significance=round(0.4 + min(0.3, discussion), 3), raw=raw_ref,
                    )
                )
        else:
            issue_count += 1
            if closed:
                reason = record.get("state_reason")
                out.events.append(
                    EventDraft(
                        "issue_closed", closed, f"Closed: {title}",
                        f"Issue #{number} was closed" + (f" as {reason}." if reason else "."),
                        url, key, actor=actor_key, significance=round(0.22 + discussion / 2, 3),
                        raw={**raw_ref, "state_reason": reason},
                    )
                )

    # ---- GitHub milestones ---------------------------------------------------
    for ms in raw.milestones:
        if "number" not in ms:
            continue
        out.add_evidence(
            EvidenceDraft(
                "milestone", f"milestone:{ms['number']}", clip(ms.get("title"), 200),
                ms.get("html_url") or f"{base}/milestone/{ms['number']}",
                clean(
                    f"GitHub milestone \"{ms.get('title')}\" ({ms.get('state')}): "
                    f"{ms.get('open_issues', 0)} open / {ms.get('closed_issues', 0)} closed items."
                    f"\nDue: {ms.get('due_on') or 'no due date'}\n{clip(ms.get('description'), 2000)}"
                ),
                occurred_at=parse_time(ms.get("created_at")), actor=_login(ms.get("creator")),
                meta={
                    "state": ms.get("state"), "open_issues": ms.get("open_issues", 0),
                    "closed_issues": ms.get("closed_issues", 0), "due_on": ms.get("due_on"),
                },
            )
        )

    # ---- releases and tags ---------------------------------------------------
    release_tags: set[str] = set()
    for rel in raw.releases:
        tag = rel.get("tag_name")
        if not tag or rel.get("draft"):
            continue
        release_tags.add(tag)
        when = parse_time(rel.get("published_at") or rel.get("created_at"))
        author = _login(rel.get("author"))
        key = f"release:{tag}"
        url = rel.get("html_url") or f"{base}/releases/tag/{quote(tag)}"
        title = clip(rel.get("name"), 200) or tag
        out.add_evidence(
            EvidenceDraft(
                "release", key, f"Release {title}", url,
                clean(f"Release {tag} ({title}) published {rel.get('published_at')}"
                      f"{' [pre-release]' if rel.get('prerelease') else ''}.\n\n{clip(rel.get('body'), 5000)}"),
                occurred_at=when, actor=author,
                meta={"tag": tag, "prerelease": bool(rel.get("prerelease")), "kind": "github_release"},
            )
        )
        if when:
            out.events.append(
                EventDraft(
                    "release_published", when, f"Release {title}", clip(rel.get("body"), 800), url, key,
                    actor=people.for_login(author).identity_key if author else None,
                    significance=0.7 if rel.get("prerelease") else 0.85, raw={"tag": tag},
                )
            )
    commit_time = {c.sha: c.authored_at for c in commits}
    for tag in raw.tags:
        if tag.name in release_tags:
            out.evidence[f"release:{tag.name}"].meta["commit_sha"] = tag.commit_sha
            continue
        when = tag.created_at or commit_time.get(tag.commit_sha)
        if when is None:
            continue
        key = f"release:{tag.name}"
        url = f"{base}/releases/tag/{quote(tag.name)}"
        out.add_evidence(
            EvidenceDraft(
                "release", key, f"Tag {tag.name}", url,
                f"Git tag {tag.name} points at commit {tag.commit_sha[:10]}. "
                "No GitHub release notes were published for it.",
                occurred_at=when, meta={"tag": tag.name, "kind": "git_tag", "commit_sha": tag.commit_sha},
            )
        )
        out.events.append(
            EventDraft(
                "release_published", when, f"Tag {tag.name}",
                f"Git tag {tag.name} created at commit {tag.commit_sha[:10]}.", url, key,
                significance=0.65, raw={"tag": tag.name, "kind": "git_tag"},
            )
        )

    # ---- documents ------------------------------------------------------------
    analysis = raw.analysis
    for doc in analysis.documents:
        suffix = PurePosixPath(doc.path).suffix.lower()
        out.add_evidence(
            EvidenceDraft(
                "document", f"doc:{doc.path}", doc.path, blob_url(doc.path), clip(doc.text, 12000),
                meta={"path": doc.path, "chars": len(doc.text)},
            )
        )
        out.artifacts.append(
            ArtifactDraft(doc.path, "document", None, len(doc.text), f"doc:{doc.path}")
        )
        if suffix not in (".md", ".markdown", ""):
            continue
        kept = 0
        seen: Counter[str] = Counter()
        for heading, level, body in split_markdown_sections(doc.text):
            slug = github_slug(heading)
            seen[slug] += 1
            anchor = slug if seen[slug] == 1 else f"{slug}-{seen[slug] - 1}"
            if kept >= 25 or len(body) < 40:
                continue
            if not (_INTERESTING_HEADING.search(heading) or (level <= 2 and len(body) > 200)):
                continue
            kept += 1
            out.add_evidence(
                EvidenceDraft(
                    "document", f"doc:{doc.path}#{anchor}", f"{doc.path} § {clip(heading, 120)}",
                    blob_url(doc.path, f"#{anchor}"), clip(body, 4000),
                    meta={"path": doc.path, "heading": heading, "level": level},
                )
            )

    # ---- manifests, modules, markers -------------------------------------------
    for manifest in analysis.manifests:
        key = f"manifest:{manifest.path}"
        deps = manifest.dependencies
        listing = ", ".join(f"{n} {v}".strip() for n, v in sorted(deps.items())[:80])
        out.add_evidence(
            EvidenceDraft(
                "manifest", key, f"{manifest.path} ({len(deps)} dependencies)", blob_url(manifest.path),
                f"{manifest.ecosystem} manifest {manifest.path} at HEAD declares {len(deps)} "
                f"dependencies: {listing or '(none parsed)'}",
                meta={"path": manifest.path, "ecosystem": manifest.ecosystem, "count": len(deps)},
            )
        )
        out.artifacts.append(
            ArtifactDraft(manifest.path, "manifest", None, 0, key,
                          meta={"ecosystem": manifest.ecosystem, "dependencies": deps})
        )

    for mod in analysis.modules.values():
        if mod.path == "(root)":
            continue
        key = f"module:{mod.path}"
        langs = ", ".join(n for n, _ in mod.languages.most_common(3)) or "no recognised source"
        imports = ", ".join(f"{m} ({n})" for m, n in mod.internal_imports.most_common(8))
        out.add_evidence(
            EvidenceDraft(
                "module", key, f"{mod.path}/", f"{base}/tree/{head}/{quote(mod.path)}",
                f"Directory {mod.path}/ at HEAD: {mod.file_count} files, {mod.size_bytes // 1024} KB, "
                f"languages: {langs}. Symbols found: {mod.symbol_count}. TODO/stub markers: "
                f"{mod.todo_count}. Imports from other directories: {imports or 'none detected'}. "
                f"Sample files: {', '.join(mod.sample_files)}",
                meta={"path": mod.path, "file_count": mod.file_count},
            )
        )
        out.artifacts.append(
            ArtifactDraft(
                mod.path, "module", (mod.languages.most_common(1) or [(None, 0)])[0][0],
                mod.size_bytes, key,
                meta={
                    "file_count": mod.file_count, "symbol_count": mod.symbol_count,
                    "todo_count": mod.todo_count, "languages": dict(mod.languages.most_common(5)),
                    "internal_imports": dict(mod.internal_imports),
                },
            )
        )

    for todo in analysis.todos:
        key = f"todo:{todo.path}:{todo.line}"
        out.add_evidence(
            EvidenceDraft(
                "todo", key, f"{todo.kind.upper()} in {todo.path}:{todo.line}",
                blob_url(todo.path, f"#L{todo.line}"), todo.context or todo.text,
                meta={"path": todo.path, "line": todo.line, "kind": todo.kind, "text": todo.text},
            )
        )

    out.contributors = people.by_key
    out.stats = {
        "commits": len(commits),
        "issues": issue_count,
        "pull_requests": pr_count,
        "releases": sum(1 for e in out.evidence.values() if e.source_type == "release"),
        "contributors": len(people.by_key),
        "documents": len(analysis.documents),
        "todo_markers": analysis.todo_total,
        "evidence": len(out.evidence),
        "events": len(out.events),
    }
    out.events.sort(key=lambda e: (e.timestamp, EVENT_TYPES.index(e.event_type)))
    return out
