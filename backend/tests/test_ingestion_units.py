"""Unit tests: URL parsing, GitHub client behaviour, git parsing, manifests."""

from __future__ import annotations

import httpx
import pytest

from app.config import Settings
from app.errors import (
    InvalidRepositoryURL,
    RateLimited,
    RepositoryNotAccessible,
    RepositoryNotFound,
)
from app.github.client import GitHubClient
from app.github.url import RepoRef, parse_repository_url
from app.ingestion.code_analysis import is_notable_path, is_vendored, module_of, scan_markers
from app.ingestion.dependencies import diff_dependencies, parse_manifest
from app.ingestion.git_repo import GitRepository, expand_rename, parse_log
from app.ingestion.history import (
    collect_dependency_history,
    detect_architecture_changes,
    inactivity_gaps,
    monthly_activity,
)
from tests.helpers import NAME, OWNER, github_transport

REF = RepoRef(OWNER, NAME)


# ---- repository URL parsing ------------------------------------------------------

@pytest.mark.parametrize("raw,expected", [
    ("https://github.com/torvalds/linux", "torvalds/linux"),
    ("https://github.com/torvalds/linux.git", "torvalds/linux"),
    ("http://www.github.com/a-b/c.d_e/", "a-b/c.d_e"),
    ("https://github.com/owner/name/tree/main/src?tab=readme", "owner/name"),
    ("github.com/owner/name", "owner/name"),
    ("git@github.com:owner/name.git", "owner/name"),
    ("  owner/name  ", "owner/name"),
])
def test_valid_repository_urls(raw, expected):
    assert parse_repository_url(raw).full_name == expected


@pytest.mark.parametrize("raw", [
    "", "   ", "not a url", "https://gitlab.com/owner/name", "https://github.com/owner",
    "https://evil.com/github.com/owner/name", "https://user:pass@github.com/owner/name",
    "https://github.com:8080/owner/name", "ftp://github.com/owner/name", "owner/na me",
    "https://github.com/owner/..", "-owner/name", "owner/name;rm -rf /", "https://github.com/" + "a" * 400,
    "owner/name\n--upload-pack=x",
])
def test_invalid_repository_urls_are_rejected(raw):
    with pytest.raises(InvalidRepositoryURL):
        parse_repository_url(raw)


def test_clone_url_is_built_only_from_validated_parts():
    ref = parse_repository_url("https://github.com/owner/name/../../etc")
    assert ref.clone_url == "https://github.com/owner/name.git"


# ---- GitHub client ---------------------------------------------------------------

def _client(payloads, **kwargs) -> GitHubClient:
    settings = Settings(github_token=None, github_cache_ttl_seconds=0, github_rate_limit_max_wait_seconds=0,
                        _env_file=None)
    return GitHubClient(settings, transport=github_transport(payloads, **kwargs))


def test_repository_metadata_and_listing(payloads):
    with _client(payloads) as gh:
        assert gh.get_repository(REF)["id"] == 424242
        issues = gh.list_issues(REF)
        assert len(issues.items) == 4 and not issues.truncated
        assert gh.rate.remaining == 50 and gh.rate.requests_made == 2
        assert gh.authenticated is False


def test_private_repository_is_refused(payloads):
    private = {**payloads, "repo": {**payloads["repo"], "private": True}}
    with _client(private) as gh, pytest.raises(RepositoryNotAccessible):
        gh.get_repository(REF)


def test_missing_repository(payloads):
    with _client(payloads) as gh, pytest.raises(RepositoryNotFound):
        gh.get_repository(RepoRef("nobody", "nothing"))


def test_pagination_follows_link_header_up_to_the_cap():
    def page(request: httpx.Request) -> httpx.Response:
        n = int(request.url.params["page"])
        return httpx.Response(200, json=[{"number": n}], headers={"link": '<x>; rel="next"'})

    with _client({}, overrides={f"/repos/{OWNER}/{NAME}/issues": page}) as gh:
        result = gh.list_issues(REF)
    assert [i["number"] for i in result.items] == [1, 2, 3]  # unauthenticated cap = 3 pages
    assert result.truncated


def test_rate_limit_raises_for_required_calls_and_degrades_for_optional(payloads):
    limited = lambda request: httpx.Response(  # noqa: E731
        403, json={"message": "API rate limit exceeded"},
        headers={"x-ratelimit-remaining": "0", "x-ratelimit-reset": "4102444800"},
    )
    with _client(payloads, overrides={f"/repos/{OWNER}/{NAME}": limited}) as gh:
        with pytest.raises(RateLimited) as excinfo:
            gh.get_repository(REF)
        assert "GITHUB_TOKEN" in excinfo.value.message
    with _client(payloads, overrides={f"/repos/{OWNER}/{NAME}/issues/comments": limited}) as gh:
        result = gh.list_issue_comments(REF)
        assert result.items == [] and result.skipped


def test_server_errors_are_retried(monkeypatch, payloads):
    monkeypatch.setattr("app.github.client.time.sleep", lambda _s: None)
    attempts = {"n": 0}

    def flaky(request: httpx.Request) -> httpx.Response:
        attempts["n"] += 1
        return httpx.Response(502) if attempts["n"] < 3 else httpx.Response(200, json=payloads["repo"])

    with _client(payloads, overrides={f"/repos/{OWNER}/{NAME}": flaky}) as gh:
        assert gh.get_repository(REF)["name"] == NAME
    assert attempts["n"] == 3


def test_token_is_sent_as_bearer_and_never_logged(payloads, caplog):
    seen = {}

    def capture(request: httpx.Request) -> httpx.Response:
        seen["auth"] = request.headers.get("authorization")
        return httpx.Response(200, json=payloads["repo"])

    settings = Settings(github_token="ghp_secret_value", _env_file=None)
    with GitHubClient(settings, transport=github_transport(payloads, overrides={f"/repos/{OWNER}/{NAME}": capture})) as gh:
        gh.get_repository(REF)
        assert gh.authenticated
    assert seen["auth"] == "Bearer ghp_secret_value"
    assert "ghp_secret_value" not in caplog.text and "ghp_secret_value" not in repr(settings)


# ---- git ---------------------------------------------------------------------------

def test_expand_rename_notation():
    assert expand_rename("src/{old => new}/f.py") == ("src/old/f.py", "src/new/f.py")
    assert expand_rename("{ => src/core}/layers.js") == ("layers.js", "src/core/layers.js")
    assert expand_rename("a.py => b.py") == ("a.py", "b.py")
    assert expand_rename("plain.py") == (None, "plain.py")


def test_parse_log_reads_stats_and_summary():
    out = (
        "\x1eaaa111\x1f\x1fAda\x1fADA@Example.com\x1f2020-01-02T03:04:05+02:00\x1fInitial\x1fbody line\x1f\n\n"
        "3\t0\tREADME.md\n-\t-\tlogo.png\n create mode 100644 README.md\n create mode 100644 logo.png\n"
        "\x1ebbb222\x1faaa111\x1fBob\x1fbob@example.com\x1f2020-02-01T00:00:00+00:00\x1fMove\x1f\x1f\n\n"
        "0\t0\t{ => src}/a.js\n rename { => src}/a.js (100%)\n delete mode 100644 old.txt\n"
    )
    first, second = parse_log(out)
    assert first.sha == "aaa111" and first.parents == [] and first.author_email == "ada@example.com"
    assert first.authored_at.isoformat() == "2020-01-02T01:04:05+00:00"  # normalized to UTC
    assert {f.path: f.status for f in first.files} == {"README.md": "A", "logo.png": "A"}
    assert first.churn == 3
    moved = {f.path: f for f in second.files}
    assert moved["src/a.js"].status == "R" and moved["src/a.js"].old_path == "a.js"
    assert moved["old.txt"].status == "D"


def test_real_git_history_is_read_chronologically(demo):
    git = GitRepository(demo.bare)
    commits = git.log(max_count=100)
    assert [c.subject for c in commits][0] == "Initial import of NeuralForge"
    assert commits[-1].subject == "Mark project as unmaintained"
    assert [c.authored_at for c in commits] == sorted(c.authored_at for c in commits)
    assert git.commit_count() == 6 and git.head_sha() == demo.shas["last"]
    assert [t.name for t in git.tags()] == ["v0.1.0"] and git.tags()[0].commit_sha == demo.shas["redis"]
    paths = {e.path for e in git.tree()}
    assert {"README.md", "package.json", "src/core/layers.js", "src/cluster/worker.js"} <= paths
    with git.blob_reader() as reader:
        assert "NeuralForge" in reader.read_text("HEAD:README.md")
        assert reader.read_text("HEAD:does/not/exist") is None
        assert "redis" in reader.read_text(f"{demo.shas['redis']}:package.json")


def test_dependency_history_and_architecture_changes(demo):
    git = GitRepository(demo.bare)
    commits = git.log(max_count=100)
    with git.blob_reader() as reader:
        changes = collect_dependency_history(commits, reader)
    summaries = [(c.commit.sha, sorted(c.diff.added), sorted(c.diff.removed)) for c in changes]
    assert (demo.shas["init"], ["numjs"], []) in summaries
    assert (demo.shas["redis"], ["redis"], []) in summaries
    assert (demo.shas["ioredis"], ["ioredis"], ["redis"]) in summaries

    arch = detect_architecture_changes(commits)
    assert [a.commit.sha for a in arch] == [demo.shas["restructure"]]
    assert set(arch[0].added_modules) == {"src/core", "src/cluster"}
    assert arch[0].moves == {("(root)", "src/core"): 3}
    assert "moved 3 files" in arch[0].describe()


def test_activity_and_inactivity(demo):
    commits = GitRepository(demo.bare).log(max_count=100)
    months = monthly_activity(commits)
    assert months[0] == {"month": "2019-03", "commits": 1, "authors": 1}
    assert months[-1]["month"] == "2021-08" and sum(m["commits"] for m in months) == 6
    assert any(m["commits"] == 0 for m in months)  # quiet months are present, not skipped
    gaps = inactivity_gaps(commits)
    assert [g.days for g in gaps] == [593]
    assert gaps[0].before_sha == demo.shas["ioredis"] and gaps[0].after_sha == demo.shas["last"]


# ---- manifests and code classification ---------------------------------------------

def test_manifest_parsers():
    assert parse_manifest("package.json", '{"dependencies":{"a":"1"},"devDependencies":{"b":"^2"}}') == {"a": "1", "b": "^2"}
    assert parse_manifest("requirements.txt", "Flask>=2.0  # web\n-r other.txt\nrequests[socks]==2.31; python_version>'3'\n") == {
        "flask": ">=2.0", "requests": "==2.31"}
    assert parse_manifest("pyproject.toml", '[project]\ndependencies=["httpx>=0.27", "pydantic"]\n') == {"httpx": ">=0.27", "pydantic": ""}
    assert parse_manifest("go.mod", "module x\n\nrequire (\n\tgithub.com/a/b v1.2.3 // indirect\n)\nrequire github.com/c/d v0.1.0\n") == {
        "github.com/a/b": "v1.2.3", "github.com/c/d": "v0.1.0"}
    assert parse_manifest("Cargo.toml", '[dependencies]\nserde = "1"\ntokio = { version = "1.2", features = ["full"] }\n') == {"serde": "1", "tokio": "1.2"}
    assert parse_manifest("Gemfile", "gem 'rails', '~> 7.0'\ngem \"pg\"\n") == {"rails": "~> 7.0", "pg": ""}
    assert parse_manifest("setup.py", "setup(install_requires=['six>=1.0', \"click\"])") == {"six": ">=1.0", "click": ""}


@pytest.mark.parametrize("path,text", [("package.json", "{not json"), ("pyproject.toml", "[[[["), ("go.mod", ""), ("x.json", "{}")])
def test_malformed_manifests_never_raise(path, text):
    assert parse_manifest(path, text) == {}


def test_dependency_diff():
    diff = diff_dependencies({"a": "1", "b": "1"}, {"a": "2", "c": "1"})
    assert diff.added == {"c": "1"} and diff.removed == {"b": "1"} and diff.changed == {"a": ("1", "2")}
    assert not diff_dependencies({"a": "1"}, {"a": "1"})


def test_path_classification():
    assert module_of("src/core/layers.js") == "src/core" and module_of("README.md") == "(root)"
    assert module_of("docs/guide.md") == "docs" and module_of("src/index.js") == "src"
    assert is_vendored("node_modules/x/index.js") and is_vendored("dist/app.min.js") and not is_vendored("src/a.js")
    assert is_notable_path("package.json") and is_notable_path(".github/workflows/ci.yml")
    assert is_notable_path("README.md") and not is_notable_path("src/core/layers.js")


def test_marker_scan_finds_todos_and_stubs():
    items = scan_markers("a.py", "x = 1\n# TODO: handle retries\ndef f():\n    raise NotImplementedError\n# todo lowercase prose\n")
    assert [(i.line, i.kind) for i in items] == [(2, "todo"), (4, "stub")]


def test_gemspec_dependencies_are_parsed():
    text = (
        "Gem::Specification.new do |s|\n"
        "  s.add_dependency(%q<mime-types>, [\"~> 1.15\"])\n"
        "  s.add_runtime_dependency 'posix-spawn', '~> 0.3.6'\n"
        "  s.add_development_dependency \"mocha\"\n"
        "end\n"
    )
    assert parse_manifest("grit.gemspec", text) == {"mime-types": "~> 1.15", "posix-spawn": "~> 0.3.6", "mocha": ""}
