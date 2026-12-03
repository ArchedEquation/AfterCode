"""GitHub REST client: authentication, pagination, retries, rate limits, caching.

Unauthenticated access is limited to 60 requests/hour, so the client tracks the
remaining budget and lets callers skip optional endpoints instead of failing.
"""

from __future__ import annotations

import hashlib
import json
import logging
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx

from app.config import Settings, get_settings
from app.errors import (
    RateLimited,
    RepositoryNotAccessible,
    RepositoryNotFound,
    UpstreamError,
)
from app.github.url import RepoRef

logger = logging.getLogger(__name__)

_RETRY_STATUSES = {500, 502, 503, 504}
_MAX_ATTEMPTS = 3


@dataclass
class PageResult:
    items: list[dict[str, Any]]
    truncated: bool = False  # more pages existed than we were allowed to fetch
    skipped: str | None = None  # reason the endpoint was not (fully) fetched


@dataclass
class RateState:
    limit: int | None = None
    remaining: int | None = None
    reset_at: datetime | None = None
    requests_made: int = 0
    cache_hits: int = 0

    def as_dict(self) -> dict[str, Any]:
        return {
            "limit": self.limit,
            "remaining": self.remaining,
            "reset_at": self.reset_at.isoformat() if self.reset_at else None,
            "requests_made": self.requests_made,
            "cache_hits": self.cache_hits,
        }


@dataclass
class GitHubClient:
    settings: Settings = field(default_factory=get_settings)
    transport: httpx.BaseTransport | None = None
    rate: RateState = field(default_factory=RateState)

    def __post_init__(self) -> None:
        headers = {
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "aftercode-archaeology",
        }
        token = self.settings.github_token
        if token and token.get_secret_value():
            headers["Authorization"] = f"Bearer {token.get_secret_value()}"
        self.authenticated = "Authorization" in headers
        self._http = httpx.Client(
            base_url=self.settings.github_api_url,
            headers=headers,
            timeout=httpx.Timeout(30.0, connect=10.0),
            transport=self.transport,
            follow_redirects=True,
        )

    def close(self) -> None:
        self._http.close()

    def __enter__(self) -> GitHubClient:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    # ------------------------------------------------------------------ core

    @property
    def max_pages(self) -> int:
        if self.authenticated:
            return self.settings.github_max_pages
        return self.settings.github_max_pages_unauthenticated

    def budget_allows(self, requests_needed: int = 1, reserve: int = 2) -> bool:
        """Whether optional work fits in the remaining rate-limit budget."""
        if self.rate.remaining is None:
            return True
        return self.rate.remaining - requests_needed >= reserve

    def _cache_path(self, path: str, params: dict[str, Any] | None) -> Path | None:
        if self.settings.github_cache_ttl_seconds <= 0:
            return None
        key = hashlib.sha256(
            json.dumps([path, params or {}], sort_keys=True).encode()
        ).hexdigest()
        return self.settings.github_cache_dir / f"{key}.json"

    def _read_cache(self, cache_path: Path | None) -> tuple[Any, dict[str, str]] | None:
        if cache_path is None or not cache_path.exists():
            return None
        try:
            payload = json.loads(cache_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if time.time() - payload.get("fetched_at", 0) > self.settings.github_cache_ttl_seconds:
            return None
        self.rate.cache_hits += 1
        return payload["body"], payload.get("headers", {})

    def _update_rate(self, response: httpx.Response) -> None:
        h = response.headers
        try:
            if "x-ratelimit-remaining" in h:
                self.rate.remaining = int(h["x-ratelimit-remaining"])
            if "x-ratelimit-limit" in h:
                self.rate.limit = int(h["x-ratelimit-limit"])
            if "x-ratelimit-reset" in h:
                self.rate.reset_at = datetime.fromtimestamp(
                    int(h["x-ratelimit-reset"]), tz=timezone.utc
                )
        except ValueError:
            pass

    def _rate_limited(self, response: httpx.Response) -> bool:
        if response.status_code == 429:
            return True
        if response.status_code == 403:
            if response.headers.get("x-ratelimit-remaining") == "0":
                return True
            if "retry-after" in response.headers:
                return True
            try:
                return "rate limit" in response.json().get("message", "").lower()
            except ValueError:
                return False
        return False

    def _get(self, path: str, params: dict[str, Any] | None = None) -> tuple[Any, dict[str, str]]:
        cache_path = self._cache_path(path, params)
        if (cached := self._read_cache(cache_path)) is not None:
            return cached

        last_error: Exception | None = None
        for attempt in range(1, _MAX_ATTEMPTS + 1):
            try:
                response = self._http.get(path, params=params)
            except httpx.HTTPError as exc:
                last_error = exc
                logger.warning("github request failed (attempt %s): %s", attempt, type(exc).__name__)
                time.sleep(min(2**attempt, 8))
                continue

            self.rate.requests_made += 1
            self._update_rate(response)

            if self._rate_limited(response):
                wait = self._retry_wait(response)
                if wait is not None and wait <= self.settings.github_rate_limit_max_wait_seconds:
                    logger.info("github rate limit hit; waiting %.0fs", wait)
                    time.sleep(wait)
                    continue
                reset = self.rate.reset_at.isoformat() if self.rate.reset_at else None
                hint = (
                    ""
                    if self.authenticated
                    else " Set GITHUB_TOKEN to raise the limit from 60 to 5,000 requests/hour."
                )
                raise RateLimited(
                    f"GitHub API rate limit exceeded.{hint}",
                    details={"reset_at": reset, "authenticated": self.authenticated},
                )
            if response.status_code in _RETRY_STATUSES:
                last_error = UpstreamError(f"GitHub returned {response.status_code}.")
                time.sleep(min(2**attempt, 8))
                continue
            if response.status_code == 404:
                raise RepositoryNotFound("GitHub has no public repository at that address.")
            if response.status_code in (401, 403, 451):
                raise RepositoryNotAccessible(
                    "GitHub refused access to that resource.",
                    details={"status": response.status_code},
                )
            if response.status_code >= 400:
                raise UpstreamError(f"GitHub returned an unexpected status ({response.status_code}).")

            body = response.json()
            headers = {"link": response.headers.get("link", "")}
            if cache_path is not None:
                try:
                    cache_path.parent.mkdir(parents=True, exist_ok=True)
                    cache_path.write_text(
                        json.dumps({"fetched_at": time.time(), "body": body, "headers": headers}),
                        encoding="utf-8",
                    )
                except OSError:
                    pass
            return body, headers

        raise UpstreamError("GitHub could not be reached after several attempts.") from last_error

    def _retry_wait(self, response: httpx.Response) -> float | None:
        if "retry-after" in response.headers:
            try:
                return float(response.headers["retry-after"])
            except ValueError:
                return None
        if self.rate.reset_at:
            return max(0.0, (self.rate.reset_at - datetime.now(timezone.utc)).total_seconds()) + 1
        return None

    def _paginate(
        self, path: str, params: dict[str, Any], *, optional: bool = False
    ) -> PageResult:
        """Fetch up to `max_pages` pages. Optional endpoints degrade instead of raising."""
        items: list[dict[str, Any]] = []
        params = {**params, "per_page": 100}
        for page in range(1, self.max_pages + 1):
            if optional and not self.budget_allows():
                return PageResult(items, truncated=True, skipped="rate limit budget exhausted")
            try:
                body, headers = self._get(path, {**params, "page": page})
            except RateLimited:
                if optional or items:
                    return PageResult(items, truncated=True, skipped="rate limited")
                raise
            except (RepositoryNotFound, RepositoryNotAccessible):
                if optional:  # e.g. issues disabled on the repository
                    return PageResult(items, skipped="endpoint unavailable")
                raise
            if not isinstance(body, list):
                break
            items.extend(body)
            if 'rel="next"' not in headers.get("link", ""):
                return PageResult(items)
        return PageResult(items, truncated=True)

    # ------------------------------------------------------------- endpoints

    def get_repository(self, ref: RepoRef) -> dict[str, Any]:
        body, _ = self._get(f"/repos/{ref.owner}/{ref.name}")
        if body.get("private"):
            raise RepositoryNotAccessible("Only public repositories are supported.")
        return body

    def list_issues(self, ref: RepoRef) -> PageResult:
        """Issues and PRs together; most-discussed first so a page cap keeps the richest threads."""
        return self._paginate(
            f"/repos/{ref.owner}/{ref.name}/issues",
            {"state": "all", "sort": "comments", "direction": "desc"},
            optional=True,
        )

    def list_pulls(self, ref: RepoRef) -> PageResult:
        return self._paginate(
            f"/repos/{ref.owner}/{ref.name}/pulls",
            {"state": "all", "sort": "popularity", "direction": "desc"},
            optional=True,
        )

    def list_releases(self, ref: RepoRef) -> PageResult:
        return self._paginate(f"/repos/{ref.owner}/{ref.name}/releases", {}, optional=True)

    def list_milestones(self, ref: RepoRef) -> PageResult:
        return self._paginate(
            f"/repos/{ref.owner}/{ref.name}/milestones", {"state": "all"}, optional=True
        )

    def list_issue_comments(self, ref: RepoRef) -> PageResult:
        return self._paginate(
            f"/repos/{ref.owner}/{ref.name}/issues/comments",
            {"sort": "created", "direction": "asc"},
            optional=True,
        )

    def list_review_comments(self, ref: RepoRef) -> PageResult:
        return self._paginate(
            f"/repos/{ref.owner}/{ref.name}/pulls/comments",
            {"sort": "created", "direction": "asc"},
            optional=True,
        )

    def list_commit_authors(self, ref: RepoRef) -> PageResult:
        """Commit listing, used only to map git author emails to GitHub logins."""
        return self._paginate(f"/repos/{ref.owner}/{ref.name}/commits", {}, optional=True)
