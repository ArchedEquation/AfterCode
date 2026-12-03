"""Read-only access to a repository's git history.

Safety model: the repository is cloned *bare* (no working tree is ever checked
out), nothing from it is executed, credential helpers are disabled so private
repositories cannot be reached through the host's stored credentials, and every
git invocation is an argument list - never a shell string.
"""

from __future__ import annotations

import logging
import os
import re
import shutil
import stat
import subprocess
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from app.errors import AppError, RepositoryNotAccessible, UpstreamError
from app.github.url import RepoRef

logger = logging.getLogger(__name__)

_RS, _US = "\x1e", "\x1f"
_LOG_FORMAT = f"--format={_RS}%H{_US}%P{_US}%an{_US}%ae{_US}%aI{_US}%s{_US}%b{_US}"
_SAFE_CONFIG = [
    "-c", "credential.helper=",
    "-c", "protocol.file.allow=never",
    "-c", "protocol.ext.allow=never",
    "-c", "core.fsmonitor=false",
    "-c", "core.longpaths=true",
    "-c", "core.quotepath=false",
    "-c", "advice.detachedHead=false",
]
_RENAME_BRACES = re.compile(r"\{(?P<old>[^{}]*) => (?P<new>[^{}]*)\}")


class GitError(AppError):
    code = "git_error"
    status_code = 502


@dataclass
class FileChange:
    path: str
    status: str = "M"  # A(dded) D(eleted) M(odified) R(enamed)
    added: int = 0
    deleted: int = 0
    old_path: str | None = None


@dataclass
class Commit:
    sha: str
    parents: list[str]
    author_name: str
    author_email: str
    authored_at: datetime
    subject: str
    body: str
    files: list[FileChange] = field(default_factory=list)

    @property
    def is_merge(self) -> bool:
        return len(self.parents) > 1

    @property
    def short_sha(self) -> str:
        return self.sha[:10]

    @property
    def churn(self) -> int:
        return sum(f.added + f.deleted for f in self.files)


@dataclass
class TreeEntry:
    path: str
    blob_sha: str
    size: int


@dataclass
class Tag:
    name: str
    commit_sha: str
    created_at: datetime | None


def _git_env() -> dict[str, str]:
    env = dict(os.environ)
    env.update(
        GIT_TERMINAL_PROMPT="0",
        GIT_ASKPASS="echo",
        GCM_INTERACTIVE="never",
        GIT_OPTIONAL_LOCKS="0",
        LC_ALL="C",
    )
    return env


def _run(args: list[str], *, cwd: Path | None = None, timeout: float = 120) -> str:
    try:
        proc = subprocess.run(
            ["git", *_SAFE_CONFIG, *args],
            cwd=cwd,
            env=_git_env(),
            capture_output=True,
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise GitError("A git operation timed out.") from exc
    except FileNotFoundError as exc:
        raise GitError("git is not installed on the server.") from exc
    if proc.returncode != 0:
        stderr = proc.stderr.decode("utf-8", "replace")
        logger.warning("git %s failed: %s", args[0], stderr[:500])
        raise GitError(f"git {args[0]} failed.", details={"stderr": stderr[-300:]})
    return proc.stdout.decode("utf-8", "replace")


def remove_tree(path: Path) -> None:
    """rmtree that copes with git's read-only pack files on Windows."""

    def _on_error(func, target, _exc):
        try:
            os.chmod(target, stat.S_IWRITE)
            func(target)
        except OSError:
            pass

    if path.exists():
        shutil.rmtree(path, onexc=_on_error)


def expand_rename(path: str) -> tuple[str | None, str]:
    """Decode git's rename notation: `src/{old => new}/f.py` or `a.py => b.py`."""
    if " => " not in path:
        return None, path
    if m := _RENAME_BRACES.search(path):
        # An empty side (`{ => src}/f.py`) leaves a doubled or leading slash behind.
        old = (path[: m.start()] + m["old"] + path[m.end() :]).replace("//", "/").lstrip("/")
        new = (path[: m.start()] + m["new"] + path[m.end() :]).replace("//", "/").lstrip("/")
        return old, new
    old, new = path.split(" => ", 1)
    return old, new


def parse_log(output: str) -> list[Commit]:
    """Parse `git log` output produced with `_LOG_FORMAT --numstat --summary -M`."""
    commits: list[Commit] = []
    for record in output.split(_RS):
        if not record.strip():
            continue
        parts = record.split(_US)
        if len(parts) < 8:
            continue
        sha, parents, an, ae, date, subject, body = parts[:7]
        try:
            authored = datetime.fromisoformat(date.strip()).astimezone(timezone.utc)
        except ValueError:
            continue
        commit = Commit(
            sha=sha.strip(),
            parents=parents.split(),
            author_name=an.strip(),
            author_email=ae.strip().lower(),
            authored_at=authored,
            subject=subject.strip(),
            body=body.strip(),
        )
        by_path: dict[str, FileChange] = {}
        for line in _US.join(parts[7:]).splitlines():
            if not line.strip():
                continue
            if line.startswith(" "):  # --summary line
                text = line.strip()
                if text.startswith("create mode "):
                    p = text.split(" ", 3)[3]
                    by_path.setdefault(p, FileChange(p)).status = "A"
                elif text.startswith("delete mode "):
                    p = text.split(" ", 3)[3]
                    by_path.setdefault(p, FileChange(p)).status = "D"
                elif text.startswith("rename "):
                    spec = re.sub(r" \(\d+%\)$", "", text[len("rename ") :])
                    old, new = expand_rename(spec)
                    change = by_path.setdefault(new, FileChange(new))
                    change.status, change.old_path = "R", old
                continue
            cols = line.split("\t", 2)
            if len(cols) != 3:
                continue
            added, deleted, raw_path = cols
            old, new = expand_rename(raw_path)
            change = by_path.setdefault(new, FileChange(new))
            change.added = int(added) if added.isdigit() else 0
            change.deleted = int(deleted) if deleted.isdigit() else 0
            if old:
                change.status, change.old_path = "R", old
        commit.files = list(by_path.values())
        commits.append(commit)
    return commits


class GitRepository:
    """A bare clone on local disk."""

    def __init__(self, path: Path):
        self.path = path

    @classmethod
    def clone(cls, ref: RepoRef, dest: Path, *, timeout: float) -> GitRepository:
        remove_tree(dest)
        dest.parent.mkdir(parents=True, exist_ok=True)
        try:
            _run(
                ["clone", "--bare", "--single-branch", "--quiet", "--", ref.clone_url, str(dest)],
                timeout=timeout,
            )
        except GitError as exc:
            remove_tree(dest)
            stderr = exc.details.get("stderr", "").lower()
            if "not found" in stderr or "authentication" in stderr or "could not read" in stderr:
                raise RepositoryNotAccessible(
                    "The repository could not be cloned anonymously."
                ) from exc
            raise UpstreamError("Cloning the repository failed.") from exc
        return cls(dest)

    def head_sha(self) -> str | None:
        try:
            return _run(["rev-parse", "--verify", "HEAD^{commit}"], cwd=self.path).strip() or None
        except GitError:
            return None  # empty repository

    def commit_count(self) -> int:
        return int(_run(["rev-list", "--count", "HEAD"], cwd=self.path).strip() or 0)

    def log(self, *, max_count: int) -> list[Commit]:
        """Commits reachable from HEAD in chronological order (oldest first)."""
        out = _run(
            ["log", "--no-color", "-M", "--numstat", "--summary", f"--max-count={max_count}",
             _LOG_FORMAT, "HEAD"],
            cwd=self.path,
            timeout=600,
        )
        commits = parse_log(out)
        commits.sort(key=lambda c: c.authored_at)
        return commits

    def tags(self) -> list[Tag]:
        out = _run(
            ["for-each-ref", "refs/tags",
             f"--format=%(refname:short){_US}%(objectname){_US}%(*objectname){_US}%(creatordate:iso-strict)"],
            cwd=self.path,
        )
        tags: list[Tag] = []
        for line in out.splitlines():
            cols = line.split(_US)
            if len(cols) != 4:
                continue
            name, obj, peeled, date = cols
            try:
                created = datetime.fromisoformat(date).astimezone(timezone.utc) if date else None
            except ValueError:
                created = None
            tags.append(Tag(name=name, commit_sha=peeled or obj, created_at=created))
        return tags

    def tree(self) -> list[TreeEntry]:
        out = _run(["ls-tree", "-r", "-l", "-z", "HEAD"], cwd=self.path, timeout=300)
        entries: list[TreeEntry] = []
        for record in out.split("\0"):
            if "\t" not in record:
                continue
            meta, path = record.split("\t", 1)
            cols = meta.split()
            if len(cols) != 4 or cols[1] != "blob" or "\n" in path:
                continue  # skips submodules (type "commit") and odd paths
            mode, _type, sha, size = cols
            if mode == "120000":  # symlink: never follow
                continue
            entries.append(TreeEntry(path=path, blob_sha=sha, size=int(size) if size.isdigit() else 0))
        return entries

    def blob_reader(self) -> BlobReader:
        return BlobReader(self.path)


class BlobReader:
    """Streams blob contents through one long-lived `git cat-file --batch`."""

    def __init__(self, repo_path: Path):
        self._proc = subprocess.Popen(
            ["git", *_SAFE_CONFIG, "cat-file", "--batch"],
            cwd=repo_path,
            env=_git_env(),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
        )

    def read(self, spec: str, *, max_bytes: int = 1_000_000) -> bytes | None:
        """Return the object's bytes, or None if missing / not a blob / too large."""
        if "\n" in spec or self._proc.stdin is None or self._proc.stdout is None:
            return None
        self._proc.stdin.write(spec.encode("utf-8", "surrogateescape") + b"\n")
        self._proc.stdin.flush()
        header = self._proc.stdout.readline().decode("utf-8", "replace").rstrip("\n")
        if not header or header.endswith(" missing") or header.endswith(" ambiguous"):
            return None
        try:
            _sha, kind, size_text = header.rsplit(" ", 2)
            size = int(size_text)
        except ValueError:
            return None
        data = self._proc.stdout.read(size)
        self._proc.stdout.read(1)  # trailing newline
        if kind != "blob" or size > max_bytes:
            return None
        return data

    def read_text(self, spec: str, *, max_bytes: int = 1_000_000) -> str | None:
        data = self.read(spec, max_bytes=max_bytes)
        if data is None or b"\0" in data[:8000]:
            return None
        return data.decode("utf-8", "replace")

    def close(self) -> None:
        try:
            if self._proc.stdin:
                self._proc.stdin.close()
            self._proc.wait(timeout=10)
        except (OSError, subprocess.TimeoutExpired):
            self._proc.kill()

    def __enter__(self) -> BlobReader:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()
