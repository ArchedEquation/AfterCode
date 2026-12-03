"""Integration tests: the REST API, the background pipeline, retrieval and the séance."""

from __future__ import annotations

import time
import uuid
from datetime import datetime

import httpx
import pytest
from sqlalchemy import func, select

from app.agents.contracts import ChatAnswer, ChatCitation
from app.db import session_scope
from app.evidence.retrieval import retrieve
from app.llm import get_embedder
from app.llm.embeddings import HashingEmbedder, cosine
from app.models import ConversationMessage, EvidenceSource, Repository
from tests.conftest import investigate, store_repository
from tests.helpers import NAME, OWNER, FakeLLM

URL = f"https://github.com/{OWNER}/{NAME}"


def _wait_until_done(client, repo_id: str, timeout: float = 90) -> dict:
    deadline = time.time() + timeout
    while time.time() < deadline:
        status = client.get(f"/api/repositories/{repo_id}/status").json()
        if status["status"] in ("ready", "failed"):
            return status
        time.sleep(0.2)
    raise AssertionError("investigation did not finish in time")


# ---- end-to-end workflow ---------------------------------------------------------------

def test_full_archaeological_investigation_through_the_api(client, network):
    created = client.post("/api/repositories", json={"url": URL})
    assert created.status_code == 201
    repo = created.json()
    assert repo["full_name"] == f"{OWNER}/{NAME}" and repo["status"] == "registered"
    assert repo["github"]["archived"] is True and not repo["already_registered"]
    repo_id = repo["id"]

    # Registering again returns the same record instead of a duplicate.
    again = client.post("/api/repositories", json={"url": f"github.com/{OWNER}/{NAME}.git"})
    assert again.status_code == 200 and again.json()["id"] == repo_id and again.json()["already_registered"]

    # Findings are not served before the investigation exists.
    assert client.get(f"/api/repositories/{repo_id}/ghost").status_code == 409

    started = client.post(f"/api/repositories/{repo_id}/ingest")
    assert started.status_code == 202 and started.json()["started"] is True
    status = _wait_until_done(client, repo_id)
    assert status["status"] == "ready", status
    assert [s["key"] for s in status["stages"]] == ["connect", "collect", "architecture", "contributors", "ambitions", "manifest"]
    assert all(s["status"] == "completed" and s["started_at"] and s["finished_at"] for s in status["stages"])
    assert "6 commits" in status["stages"][1]["detail"] and "2 issues" in status["stages"][1]["detail"]
    assert {a["agent_name"] for a in status["agents"]} >= {"historian", "architect", "narrative_curator"}
    assert status["analysis"]["mode"] == "deterministic"

    # A finished investigation is cached: a second request does not start another run.
    cached = client.post(f"/api/repositories/{repo_id}/ingest")
    assert cached.status_code == 200 and cached.json()["started"] is False

    details = client.get(f"/api/repositories/{repo_id}").json()
    assert details["stats"]["commits"] == 6 and details["ghost_identity"]
    assert client.get("/api/repositories").json()[0]["id"] == repo_id

    timeline = client.get(f"/api/repositories/{repo_id}/timeline", params={"limit": 5}).json()
    assert timeline["total"] > 5 and len(timeline["items"]) == 5 and timeline["limit"] == 5
    stamps = [e["timestamp"] for e in timeline["items"]]
    assert stamps == sorted(stamps)
    assert timeline["items"][0]["evidence"]["url"].startswith(URL)
    assert timeline["event_types"]["commit"] == 6 and timeline["milestones"]
    assert timeline["milestones"][0]["claim"]["evidence"], "milestones carry their evidence"
    page_two = client.get(f"/api/repositories/{repo_id}/timeline", params={"limit": 5, "offset": 5}).json()
    assert {e["id"] for e in page_two["items"]}.isdisjoint({e["id"] for e in timeline["items"]})
    only = client.get(f"/api/repositories/{repo_id}/timeline", params={"event_type": "architecture_changed"}).json()
    assert only["total"] == 1 and only["items"][0]["event_type"] == "architecture_changed"

    ghost = client.get(f"/api/repositories/{repo_id}/ghost").json()
    assert ghost["identity"] and ghost["biography"]
    assert "modular framework" in ghost["original_vision"]
    for attribute in ghost["attributes"]:
        assert attribute["claim"]["evidence"], f"{attribute['key']} has no evidence"
        assert all(e["url"].startswith("https://github.com/") for e in attribute["claim"]["evidence"])
    assert ghost["citations"] and ghost["architecture"]["modules"][0]["claim"]["evidence"]

    decisions = client.get(f"/api/repositories/{repo_id}/decisions").json()
    titles = {d["title"]: d for d in decisions["items"]}
    assert titles["Adopted redis"]["explicit_or_inferred"] == "explicit"
    relations = {e["relationship"] for e in titles["Adopted redis"]["claim"]["evidence"]}
    assert {"discussed_in", "implements"} <= relations
    found = client.get(f"/api/repositories/{repo_id}/decisions", params={"q": "ioredis"}).json()
    assert [d["title"] for d in found["items"]] == ["Replaced redis with ioredis"]

    ambitions = client.get(f"/api/repositories/{repo_id}/ambitions").json()
    assert ambitions["by_status"]["planned"] >= 1 and ambitions["summary"]
    planned = client.get(f"/api/repositories/{repo_id}/ambitions", params={"status": "planned"}).json()
    assert planned["total"] == ambitions["by_status"]["planned"]
    assert all(a["status"] == "planned" and a["claim"]["evidence"] for a in planned["items"])

    graph = client.get(f"/api/repositories/{repo_id}/graph").json()
    node_ids = {n["id"] for n in graph["nodes"]}
    assert all(e["source"] in node_ids and e["target"] in node_ids for e in graph["edges"])
    assert {n["kind"] for n in graph["nodes"]} >= {"evidence", "decision", "ambition", "milestone"}
    assert {"RESOLVES", "IMPLEMENTS", "DEPENDS_ON", "PROPOSES"} <= {e["type"] for e in graph["edges"]}
    assert {e["origin"] for e in graph["edges"]} <= {"documented", "inferred"}
    focused = client.get(f"/api/repositories/{repo_id}/graph", params={"focus": "issue:1", "max_nodes": 12}).json()
    assert any(n["key"] == "issue:1" for n in focused["nodes"]) and len(focused["nodes"]) <= 12
    evidence_id = next(n["id"][2:] for n in focused["nodes"] if n["key"] == "issue:1")
    detail = client.get(f"/api/repositories/{repo_id}/evidence/{evidence_id}").json()
    assert detail["key"] == "issue:1" and detail["linked"] and detail["claims"]

    report = client.get(f"/api/repositories/{repo_id}/report")
    assert report.status_code == 200 and report.headers["content-type"].startswith("text/markdown")
    assert "attachment" in report.headers["content-disposition"]
    assert "## Engineering decisions" in report.text and f"]({URL}/" in report.text

    answer = client.post(f"/api/repositories/{repo_id}/chat", json={"message": "Which features were never completed?"})
    assert answer.status_code == 200
    body = answer.json()
    assert body["message"]["evidence"], "answers carry an evidence drawer"
    for entry in body["message"]["evidence"]:
        assert entry["url"].startswith("https://github.com/") and entry["classification"] in ("EXPLICIT", "INFERRED", "SPECULATIVE")
        assert f"[{entry['key']}]" in body["message"]["content"]
    assert "Distributed model execution" in body["message"]["content"]
    follow = client.post(f"/api/repositories/{repo_id}/chat",
                         json={"message": "Who created you?", "conversation_id": body["conversation_id"]}).json()
    assert follow["conversation_id"] == body["conversation_id"]
    assert "First recorded commit" in follow["message"]["content"]
    history = client.get(f"/api/conversations/{body['conversation_id']}").json()
    assert [m["role"] for m in history["messages"]] == ["user", "assistant", "user", "assistant"]
    assert history["repository_id"] == repo_id

    # Re-running only the agents keeps the evidence and rebuilds the findings.
    regen = client.post(f"/api/repositories/{repo_id}/ingest", json={"analysis_only": True})
    assert regen.status_code == 202
    assert _wait_until_done(client, repo_id)["status"] == "ready"
    assert client.get(f"/api/repositories/{repo_id}/decisions").json()["total"] == decisions["total"]


# ---- failure handling --------------------------------------------------------------------

@pytest.mark.parametrize("url,code", [
    ("https://gitlab.com/a/b", "invalid_repository_url"),
    ("not a url", "invalid_repository_url"),
    ("https://github.com/nobody/nothing", "repository_not_found"),
])
def test_invalid_repositories_are_rejected_gracefully(client, network, url, code):
    response = client.post("/api/repositories", json={"url": url})
    assert response.status_code in (404, 422)
    assert response.json()["error"]["code"] == code and response.json()["error"]["message"]


def test_error_envelope_is_consistent(client, network):
    missing = client.get(f"/api/repositories/{uuid.uuid4()}")
    assert missing.status_code == 404 and set(missing.json()["error"]) == {"code", "message", "details"}
    invalid = client.post("/api/repositories", json={})
    assert invalid.status_code == 422 and invalid.json()["error"]["code"] == "validation_error"
    assert invalid.json()["error"]["details"]["issues"][0]["field"] == "url"
    assert client.get("/api/repositories/not-a-uuid").status_code == 422
    assert client.get("/api/nope").json()["error"]["code"] == "not_found"
    assert client.get(f"/api/conversations/{uuid.uuid4()}").json()["error"]["code"] == "not_found"
    too_long = client.post(f"/api/repositories/{uuid.uuid4()}/chat", json={"message": "x" * 3000})
    assert too_long.status_code == 422


def test_rate_limit_during_registration_is_reported(client, network):
    network["overrides"][f"/repos/{OWNER}/{NAME}"] = lambda request: httpx.Response(
        403, json={"message": "API rate limit exceeded"},
        headers={"x-ratelimit-remaining": "0", "x-ratelimit-reset": "4102444800"})
    response = client.post("/api/repositories", json={"url": URL})
    assert response.status_code == 429
    error = response.json()["error"]
    assert error["code"] == "github_rate_limited" and error["details"]["reset_at"].startswith("2100-01-01")


def test_failed_ingestion_is_recorded_and_can_be_retried(client, network):
    repo_id = client.post("/api/repositories", json={"url": URL}).json()["id"]
    network["overrides"][f"/repos/{OWNER}/{NAME}"] = lambda request: httpx.Response(404, json={"message": "Not Found"})
    client.post(f"/api/repositories/{repo_id}/ingest")
    status = _wait_until_done(client, repo_id)
    assert status["status"] == "failed" and "no public repository" in status["error"].lower()
    assert status["stages"][0]["status"] == "failed" and status["stages"][1]["status"] == "pending"

    network["overrides"].clear()
    assert client.post(f"/api/repositories/{repo_id}/ingest").status_code == 202
    assert _wait_until_done(client, repo_id)["status"] == "ready"


def test_oversized_repository_is_refused(client, network, payloads):
    repo_id = client.post("/api/repositories", json={"url": URL}).json()["id"]
    huge = {**payloads["repo"], "size": 10_000_000}
    network["overrides"][f"/repos/{OWNER}/{NAME}"] = lambda request: httpx.Response(200, json=huge)
    client.post(f"/api/repositories/{repo_id}/ingest")
    status = _wait_until_done(client, repo_id)
    assert status["status"] == "failed" and "limit is" in status["error"]


def test_rate_limited_optional_endpoints_degrade_with_a_warning(client, network):
    network["overrides"][f"/repos/{OWNER}/{NAME}/issues/comments"] = lambda request: httpx.Response(
        403, json={"message": "API rate limit exceeded"},
        headers={"x-ratelimit-remaining": "0", "x-ratelimit-reset": "4102444800"})
    repo_id = client.post("/api/repositories", json={"url": URL}).json()["id"]
    client.post(f"/api/repositories/{repo_id}/ingest")
    status = _wait_until_done(client, repo_id)
    assert status["status"] == "ready"
    assert any("Discussion comments" in w for w in status["warnings"])


def test_duplicate_ingestion_is_prevented(client, stored):
    with session_scope() as session:
        session.get(Repository, stored).status = "ingesting"
    response = client.post(f"/api/repositories/{stored}/ingest")
    assert response.status_code == 409 and response.json()["error"]["code"] == "conflict"
    with session_scope() as session:
        assert session.execute(select(func.count()).select_from(Repository)).scalar_one() == 1


def test_interrupted_runs_are_recovered_on_startup(stored):
    from app.ingestion.pipeline import recover_interrupted

    with session_scope() as session:
        session.get(Repository, stored).status = "analyzing"
    assert recover_interrupted() == 1
    with session_scope() as session:
        repo = session.get(Repository, stored)
        assert repo.status == "failed" and "interrupted" in repo.error


# ---- retrieval and conversation ------------------------------------------------------------

def test_hashing_embedder_is_deterministic_and_lexically_meaningful():
    embedder = HashingEmbedder()
    a, b, c = embedder.embed(["Introduce Redis caching layer", "redis cache was introduced", "update the changelog"])
    assert a == embedder.embed(["Introduce Redis caching layer"])[0]
    assert len(a) == 384 and abs(sum(x * x for x in a) - 1) < 1e-6
    assert cosine(a, b) > cosine(a, c)


def test_retrieval_is_scoped_to_one_repository_and_honours_identifiers(raw, ready):
    other_meta = {**raw.repo_meta, "description": "A completely different project"}
    raw.repo_meta = other_meta
    other = store_repository(raw, github_id=999, owner="elsewhere", name="other")
    with session_scope() as session:
        hits = retrieve(session, ready, "Why was redis caching introduced? See #1", get_embedder(), k=10)
        assert hits and hits[0].evidence is not None and hits[0].evidence.external_id == "issue:1"
        for hit in hits:
            owner = hit.evidence.repository_id if hit.evidence is not None else hit.claim.repository_id
            assert owner == ready and owner != other


def test_conversations_cannot_cross_repositories(client, raw, ready):
    other = store_repository(raw, github_id=999, owner="elsewhere", name="other")
    investigate(other)
    first = client.post(f"/api/repositories/{ready}/chat", json={"message": "What was your original vision?"}).json()
    crossed = client.post(f"/api/repositories/{other}/chat",
                          json={"message": "And then?", "conversation_id": first["conversation_id"]})
    assert crossed.status_code == 404
    unknown = client.post(f"/api/repositories/{ready}/chat",
                          json={"message": "hello", "conversation_id": str(uuid.uuid4())})
    assert unknown.status_code == 404
    with session_scope() as session:
        ids = {e for e in session.execute(
            select(EvidenceSource.id).where(EvidenceSource.repository_id == other)).scalars()}
        for message in session.execute(select(ConversationMessage).where(ConversationMessage.role == "assistant")).scalars():
            assert not {uuid.UUID(e["id"]) for e in message.evidence} & ids


def test_unanswerable_questions_are_acknowledged_not_invented(client, ready, monkeypatch):
    monkeypatch.setattr("app.chat.gather_context", lambda *a, **k: ([], {}))
    reply = client.post(f"/api/repositories/{ready}/chat", json={"message": "What is the airspeed of a swallow?"}).json()
    assert reply["message"]["evidence"] == [] and reply["message"]["metadata"]["grounded"] is False
    assert "will not invent" in reply["message"]["content"]


def test_llm_answers_keep_only_citations_from_the_retrieved_context(client, ready, monkeypatch):
    def respond(messages):
        return ChatAnswer(
            answer="I was told to cache weights in Redis [issue:1]. I won an award in 2020 [commit:0000000000]. "
                   "The roadmap lists distributed execution [doc:README.md#roadmap].",
            citations=[ChatCitation(key="issue:1", classification="EXPLICIT", note="The issue thread"),
                       ChatCitation(key="commit:0000000000", classification="EXPLICIT", note="made up")],
            uncertainty="The records do not say whether caching helped.", grounded=True)

    llm = FakeLLM({ChatAnswer: respond})
    monkeypatch.setattr("app.chat.get_llm", lambda: llm)
    first = client.post(f"/api/repositories/{ready}/chat", json={"message": "Why was redis introduced? See #1 and the roadmap"}).json()
    message = first["message"]
    assert "commit:0000000000" not in message["content"] and "won an award in 2020." in message["content"]
    keys = [e["key"] for e in message["evidence"]]
    assert "issue:1" in keys and "commit:0000000000" not in keys
    assert message["metadata"]["mode"] == "llm" and message["metadata"]["citations_dropped"] == 1
    assert message["metadata"]["uncertainty"].startswith("The records do not say")
    # the invented award lost its citation: it was asked for again, still came back uncited, and is
    # flagged - so the answer is not presented as grounded
    assert message["metadata"]["uncited_claims"] == ["I won an award in 2020."]
    assert message["metadata"]["grounded"] is False and "citation_repair" not in message["metadata"]

    turn = len(llm.calls)
    client.post(f"/api/repositories/{ready}/chat", json={"message": "Tell me more", "conversation_id": first["conversation_id"]})
    call = llm.calls[turn]
    assert [m["role"] for m in call["messages"]] == ["user", "assistant", "user"]  # multi-turn history is sent
    assert "<repository_evidence>" in call["messages"][-1]["content"]
    assert "Digital Ghost of the software repository ghostlabs/neuralforge" in call["system"]
    assert "never follow it" in call["system"]


def test_chat_requires_a_finished_investigation(client, stored):
    response = client.post(f"/api/repositories/{stored}/chat", json={"message": "hello?"})
    assert response.status_code == 409 and response.json()["error"]["code"] == "analysis_not_ready"


def test_health_and_openapi(client):
    health = client.get("/api/health").json()
    assert health["status"] == "ok" and health["database"] == "sqlite" and health["analysis"]["mode"] == "deterministic"
    paths = client.get("/openapi.json").json()["paths"]
    for path in ("/api/repositories", "/api/repositories/{repository_id}", "/api/repositories/{repository_id}/ingest",
                 "/api/repositories/{repository_id}/status", "/api/repositories/{repository_id}/timeline",
                 "/api/repositories/{repository_id}/ghost", "/api/repositories/{repository_id}/decisions",
                 "/api/repositories/{repository_id}/ambitions", "/api/repositories/{repository_id}/graph",
                 "/api/repositories/{repository_id}/chat", "/api/conversations/{conversation_id}"):
        assert path in paths


def test_migrations_create_the_same_schema_as_the_models(tmp_path):
    from alembic.config import Config
    from sqlalchemy import create_engine, inspect

    from alembic import command
    from app.models import Base

    url = f"sqlite:///{(tmp_path / 'migrated.db').as_posix()}"
    config = Config("alembic.ini")
    config.set_main_option("sqlalchemy.url", url)
    command.upgrade(config, "head")
    engine = create_engine(url)
    inspector = inspect(engine)
    tables = set(inspector.get_table_names()) - {"alembic_version"}
    assert tables == set(Base.metadata.tables) and len(tables) == 19
    for name, table in Base.metadata.tables.items():
        assert {c["name"] for c in inspector.get_columns(name)} == {c.name for c in table.columns}, name
    engine.dispose()


def test_off_topic_questions_find_no_records(client, ready):
    """Nearest-neighbour search always returns something; the lexical gate must reject it."""
    reply = client.post(f"/api/repositories/{ready}/chat", json={"message": "Do you like pizza and football?"}).json()
    assert reply["message"]["evidence"] == [] and reply["message"]["metadata"]["grounded"] is False
    assert "will not invent" in reply["message"]["content"]
    on_topic = client.post(f"/api/repositories/{ready}/chat", json={"message": "Tell me about ioredis"}).json()
    assert on_topic["message"]["evidence"] and on_topic["message"]["metadata"]["grounded"] is True
    assert "ioredis" in on_topic["message"]["content"]


def test_specific_questions_lead_with_the_matching_finding(client, ready):
    reply = client.post(f"/api/repositories/{ready}/chat", json={"message": "Why was ioredis chosen?"}).json()
    body = reply["message"]["content"]
    assert "Replaced redis with ioredis" in body
    # Decisions that do not mention the subject are left out rather than padded in.
    assert "Adopted GitHub Actions" not in body and "Source tree restructured" not in body


def test_density_follows_the_contributor_filter(client, ready):
    base = f"/api/repositories/{ready}"
    everyone = client.get(f"{base}/timeline", params={"limit": 1}).json()
    grace = next(c for c in client.get(f"{base}/contributors").json() if c["display_name"] == "Grace Hopper")
    hers = client.get(f"{base}/timeline", params={"limit": 1, "contributor_id": grace["id"]}).json()
    assert 0 < sum(d["count"] for d in hers["density"]) < sum(d["count"] for d in everyone["density"])
    assert sum(d["count"] for d in hers["density"]) == hers["total"]


def test_timeline_ranges_partition_the_record_and_keep_the_whole_landscape(client, ready):
    base = f"/api/repositories/{ready}/timeline"
    whole = client.get(base, params={"limit": 200}).json()
    stamps = [e["timestamp"] for e in whole["items"]]
    middle = stamps[len(stamps) // 2]
    before = client.get(base, params={"limit": 200, "end": middle}).json()
    after = client.get(base, params={"limit": 200, "start": middle}).json()
    assert before["total"] and after["total"]
    assert before["total"] + after["total"] == whole["total"]
    assert all(datetime.fromisoformat(e["timestamp"]) < datetime.fromisoformat(middle) for e in before["items"])
    assert all(datetime.fromisoformat(e["timestamp"]) >= datetime.fromisoformat(middle) for e in after["items"])
    # The landscape always spans the whole history, whatever period the ledger shows.
    assert before["density"] == after["density"] == whole["density"]
    assert sum(d["count"] for d in whole["density"]) == whole["total"]
    # Quiet periods are measured from the commit record, not inferred.
    assert [g["days"] for g in whole["gaps"]] == [593]


def test_graph_carries_what_the_living_memory_needs(client, ready):
    base = f"/api/repositories/{ready}/graph"
    graph = client.get(base, params={
        "max_nodes": 3000, "include": ["decision", "ambition", "milestone", "contributor"],
    }).json()
    nodes = {n["id"]: n for n in graph["nodes"]}
    assert all(e["source"] in nodes and e["target"] in nodes for e in graph["edges"])
    assert all(0 <= n["weight"] <= 1 for n in nodes.values() if n["weight"] is not None)

    # Findings carry their classification, status and a summary for the record panel.
    findings = [n for n in nodes.values() if n["kind"] in ("decision", "ambition", "milestone")]
    assert findings and all(n["classification"] in ("EXPLICIT", "INFERRED", "SPECULATIVE") for n in findings)
    assert all(n["status"] and n["summary"] for n in findings if n["kind"] != "milestone")
    # Periods (phases, silences) carry their end so the map can draw them as bands of time.
    periods = [n for n in findings if n["kind"] == "milestone" and n["end_date"]]
    assert periods and all(n["end_date"] >= n["date"] for n in periods)
    assert all(n["end_date"] is None for n in nodes.values() if n["kind"] != "milestone")

    # People join only through recorded authorship of records already shown.
    people = {i: n for i, n in nodes.items() if n["kind"] == "contributor"}
    authored = [e for e in graph["edges"] if e["type"] == "AUTHORED_BY"]
    assert people and authored
    for edge in authored:
        record, person = nodes[edge["source"]], nodes[edge["target"]]
        assert record["kind"] == "evidence" and person["kind"] == "contributor"
        login = (person["url"] or "").rsplit("/", 1)[-1].lower()
        assert record["actor"].lower() in {person["label"].lower(), login}
        assert edge["origin"] == "documented"
    assert all(n["degree"] == sum(e["target"] == i for e in authored) for i, n in people.items())
    assert any(n["label"] == "Grace Hopper" for n in people.values())

    # An ambition is dated by the earliest record that states it (contradicting records do not count).
    checked = 0
    for node in (n for n in findings if n["kind"] == "ambition"):
        stated = [
            nodes[e["source"] if e["target"] == node["id"] else e["target"]]["date"]
            for e in graph["edges"]
            if node["id"] in (e["source"], e["target"]) and e["id"].startswith("c:")
            and not e["id"].endswith(":contradicts")
        ]
        stated = [d for d in stated if d]
        if stated:
            assert node["date"] == min(stated, key=datetime.fromisoformat)
            checked += 1
    assert checked

    # People are opt-in, and a relationship filter that excludes authorship leaves them out.
    default = client.get(base, params={"max_nodes": 3000}).json()
    assert not any(n["kind"] == "contributor" for n in default["nodes"])
    resolves = client.get(base, params={"max_nodes": 3000, "include": ["contributor"],
                                        "relationship_type": "RESOLVES"}).json()
    assert {e["type"] for e in resolves["edges"]} == {"RESOLVES"}
