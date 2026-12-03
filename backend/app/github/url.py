"""Strict parsing of user-supplied repository references.

Only `github.com/<owner>/<name>` is accepted. The parsed parts are the only
thing ever interpolated into API paths or git commands - never the raw input.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from urllib.parse import urlparse

from app.errors import InvalidRepositoryURL

_OWNER = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$")
_NAME = re.compile(r"^[A-Za-z0-9._-]{1,100}$")
_SSH = re.compile(r"^git@github\.com:(?P<owner>[^/\s]+)/(?P<name>[^/\s]+?)(?:\.git)?/?$")
_SHORTHAND = re.compile(r"^(?P<owner>[^/\s]+)/(?P<name>[^/\s]+)$")
_ALLOWED_HOSTS = {"github.com", "www.github.com"}
_MAX_INPUT = 300


@dataclass(frozen=True)
class RepoRef:
    owner: str
    name: str

    @property
    def full_name(self) -> str:
        return f"{self.owner}/{self.name}"

    @property
    def html_url(self) -> str:
        return f"https://github.com/{self.owner}/{self.name}"

    @property
    def clone_url(self) -> str:
        return f"https://github.com/{self.owner}/{self.name}.git"


def parse_repository_url(raw: str) -> RepoRef:
    if not isinstance(raw, str) or not raw.strip():
        raise InvalidRepositoryURL("Enter a GitHub repository URL, e.g. https://github.com/owner/name.")
    text = raw.strip()
    if len(text) > _MAX_INPUT or any(ord(c) < 32 for c in text):
        raise InvalidRepositoryURL("That does not look like a GitHub repository URL.")

    owner = name = None
    if m := _SSH.match(text):
        owner, name = m["owner"], m["name"]
    elif "://" in text or text.lower().startswith(("github.com/", "www.github.com/")):
        parsed = urlparse(text if "://" in text else f"https://{text}")
        if parsed.scheme not in ("http", "https"):
            raise InvalidRepositoryURL("Only https://github.com URLs are supported.")
        if (parsed.hostname or "").lower() not in _ALLOWED_HOSTS:
            raise InvalidRepositoryURL("Only repositories hosted on github.com are supported.")
        if parsed.username or parsed.password or parsed.port:
            raise InvalidRepositoryURL("Repository URLs must not contain credentials or ports.")
        parts = [p for p in parsed.path.split("/") if p]
        if len(parts) < 2:
            raise InvalidRepositoryURL("The URL must include both an owner and a repository name.")
        owner, name = parts[0], parts[1]
    elif m := _SHORTHAND.match(text):
        owner, name = m["owner"], m["name"]
    else:
        raise InvalidRepositoryURL("That does not look like a GitHub repository URL.")

    if name.endswith(".git"):
        name = name[:-4]
    if not _OWNER.match(owner) or not _NAME.match(name) or name in (".", ".."):
        raise InvalidRepositoryURL("The owner or repository name contains unsupported characters.")
    return RepoRef(owner=owner, name=name)
