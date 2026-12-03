"""The What If Engine, the Last Transmission and the séance's conversation modes.

Run against a real investigated repository (the demo fixture) with a scripted model: starting
points come from real records, scenarios are held to those records and persisted, the final chapter
is chosen from stored data, and nothing is invented when no model is available.
"""

from __future__ import annotations

import re

from sqlalchemy import func, select

from app.agents.contracts import (
    Assessment,
    BasisItem,
    BranchPoint,
    ChapterNarration,
    ChatAnswer,
    ChatCitation,
    ComparisonOutput,
    ComparisonRow,
    ScenarioComponent,
    ScenarioOutput,
    ScenarioStage,
    TransmissionNarration,
)
from app.chat import extract_claims, resolve_reference
from app.db import session_scope
from app.models import Scenario, Transmission
from tests.conftest import store_repository
from tests.helpers import FakeLLM


def _scenario(key: str, *, title: str = "Distributed NeuralForge") -> ScenarioOutput:
    return ScenarioOutput(
        title=title, premise=f"The distributed execution plan ships [{key}].",
        historical_basis=[BasisItem(statement="Distributed execution was requested.", evidence_ids=[key], kind="fact"),
                          BasisItem(statement="It won an award in 2020.", evidence_ids=["award:1"], kind="fact")],
        assumptions=["The original maintainers stay"],
        stages=[ScenarioStage(title="Finish the cluster worker", horizon="months 0-3", summary="Implement run() in the worker. It would be 40% faster.",
                              changes=["Implement src/cluster/worker.js"], components=[ScenarioComponent(name="src/cluster", status="existing"),
                                                                                       ScenarioComponent(name="Kubernetes operator", status="existing")],
                              dependencies=["ioredis"], grounded_in=[key, "commit:0000000000"], confidence="moderate")],
        benefits=[Assessment(text="Training across machines.", confidence="moderate")], tradeoffs=["More moving parts."],
        risks=[Assessment(text="Coordination bugs.", confidence="high")],
        branch_points=[BranchPoint(title="Scheduler", question="What if the scheduler used Redis pub/sub?")],
        confidence="moderate", confidence_reason="The plan is documented.", evidence_gaps=["No design for failure handling."],
        narration=f"In the version of me where the cluster shipped, the worker ran [{key}].", ghost_view="It fits me.")


def _anchor(client, ready, kind: str) -> dict:
    overview = client.get(f"/api/repositories/{ready}/whatif").json()
    return next(a for a in overview["anchors"] if a["kind"] == kind)


# ------------------------------------------------------------------- What If


def test_starting_points_and_suggestions_come_from_the_record(client, ready):
    overview = client.get(f"/api/repositories/{ready}/whatif").json()
    kinds = {a["kind"] for a in overview["anchors"]}
    assert {"decision", "ambition", "last_activity"} <= kinds
    ambition = next(a for a in overview["anchors"] if a["kind"] == "ambition" and "istributed" in a["title"])
    assert ambition["keys"] and ambition["scenario_type"] == "complete_feature"
    questions = " ".join(s["question"] for s in overview["suggestions"])
    assert ambition["title"][:30] in questions  # built from this repository's own unfinished work
    assert all(s["anchor_id"] in {a["id"] for a in overview["anchors"]} for s in overview["suggestions"])
    assert overview["llm"] is False and overview["scenarios"] == []


def test_without_a_model_no_scenario_is_invented(client, ready):
    anchor = _anchor(client, ready, "ambition")
    reply = client.post(f"/api/repositories/{ready}/whatif/scenarios",
                        json={"question": "What if it shipped?", "scenario_type": "complete_feature", "anchor_id": anchor["id"]})
    assert reply.status_code == 503 and reply.json()["error"]["code"] == "model_unavailable"
    with session_scope() as session:
        assert session.execute(select(func.count()).select_from(Scenario)).scalar_one() == 0


def test_a_scenario_is_held_to_the_record_persisted_and_branched(client, ready, monkeypatch):
    anchor = _anchor(client, ready, "ambition")
    key = anchor["keys"][0]
    llm = FakeLLM({ScenarioOutput: lambda messages: _scenario(key)})
    monkeypatch.setattr("app.whatif.get_llm", lambda: llm)
    created = client.post(f"/api/repositories/{ready}/whatif/scenarios",
                          json={"question": "What if distributed execution had shipped?", "scenario_type": "complete_feature",
                                "anchor_id": anchor["id"], "horizon_months": 12, "assumptions": ["Two maintainers stay"]})
    assert created.status_code == 201
    s = created.json()
    r = s["result"]
    # a basis statement without a real record is dropped; citations to unknown records are removed
    assert [b["statement"] for b in r["historical_basis"]] == ["Distributed execution was requested."]
    assert r["stages"][0]["grounded_in"] == [key]
    # a component is "existing" only if the repository has it; invented figures are removed
    components = {c["name"]: c["status"] for c in r["stages"][0]["components"]}
    assert components == {"src/cluster": "existing", "Kubernetes operator": "new"}
    assert "40%" not in r["stages"][0]["summary"] and any("invented figure" in n for n in r["validation_notes"])
    assert key in [e["key"] for e in s["evidence"]] and s["anchor"]["id"] == anchor["id"]
    prompt = llm.calls[0]["messages"][0]["content"]
    assert "<repository_evidence>" in prompt and "Two maintainers stay" in prompt and "src/cluster" in prompt

    # reopened without regenerating
    again = client.get(f"/api/repositories/{ready}/whatif/scenarios/{s['id']}").json()
    assert again["result"] == r and len(llm.calls) == 1

    # a nested branch carries its parent as hypothetical context
    child = client.post(f"/api/repositories/{ready}/whatif/scenarios",
                        json={"question": "What if the scheduler used Redis pub/sub?", "parent_id": s["id"]}).json()
    assert child["parent_id"] == s["id"]
    assert "Parent scenario (HYPOTHETICAL" in llm.calls[1]["messages"][0]["content"]
    listed = client.get(f"/api/repositories/{ready}/whatif").json()["scenarios"]
    assert [(x["id"], x["parent_id"]) for x in listed] == [(s["id"], None), (child["id"], s["id"])]


def test_scenarios_are_scoped_to_their_repository(client, raw, ready, monkeypatch):
    anchor = _anchor(client, ready, "ambition")
    monkeypatch.setattr("app.whatif.get_llm", lambda: FakeLLM({ScenarioOutput: _scenario(anchor["keys"][0])}))
    s = client.post(f"/api/repositories/{ready}/whatif/scenarios", json={"question": "What if it shipped?", "anchor_id": anchor["id"]}).json()
    other = store_repository(raw, github_id=999, owner="elsewhere", name="other")
    assert client.get(f"/api/repositories/{other}/whatif/scenarios/{s['id']}").status_code == 404


def test_two_futures_are_compared_once(client, ready, monkeypatch):
    anchor = _anchor(client, ready, "ambition")
    key = anchor["keys"][0]
    comparison = ComparisonOutput(summary="The first is simpler [commit:0000000000].", rows=[
        ComparisonRow(dimension="Operational overhead", first="Low", second="Higher: a cluster to run", leans="first", evidence_ids=[key, "x:1"])],
        insufficient_evidence=["Performance cannot be judged from the records."], ghost_take="I prefer the first.")
    llm = FakeLLM({ScenarioOutput: lambda m: _scenario(key, title="A" if len(llm.calls) < 2 else "B"), ComparisonOutput: comparison})
    monkeypatch.setattr("app.whatif.get_llm", lambda: llm)
    a = client.post(f"/api/repositories/{ready}/whatif/scenarios", json={"question": "What if A?", "anchor_id": anchor["id"]}).json()
    b = client.post(f"/api/repositories/{ready}/whatif/scenarios", json={"question": "What if B?", "anchor_id": anchor["id"]}).json()
    first = client.post(f"/api/repositories/{ready}/whatif/compare", json={"first_id": a["id"], "second_id": b["id"]}).json()
    assert first["result"]["rows"][0]["evidence_ids"] == [key] and "commit:0000000000" not in first["result"]["summary"]
    calls = len(llm.calls)
    again = client.post(f"/api/repositories/{ready}/whatif/compare", json={"first_id": a["id"], "second_id": b["id"]}).json()
    assert again["id"] == first["id"] and len(llm.calls) == calls
    assert client.post(f"/api/repositories/{ready}/whatif/compare", json={"first_id": a["id"], "second_id": a["id"]}).status_code == 404


# ------------------------------------------------------------------- the Last Transmission


def test_the_last_transmission_reconstructs_the_final_observed_chapter(client, ready):
    t = client.get(f"/api/repositories/{ready}/transmission").json()
    d = t["data"]
    assert t["mode"] == "records" and t["version"] == 1  # no model: told plainly from the records
    assert d["period"]["end"].startswith("2021-08-30")  # development ends at the last commit
    # GitHub marks the fixture archived: the ending is stated with high confidence, with its record
    assert d["ending"]["status"] == "archived" and d["ending"]["confidence"] == "high" and d["ending"]["keys"]
    chapters = {c["key"]: c for c in d["chapters"]}
    assert {"final_phase", "last_change", "unresolved", "contributors", "unanswered"} <= set(chapters)
    open_keys = [a["key"] for a in chapters["unresolved"]["artifacts"]]
    assert "issue:2" in open_keys  # the distributed-execution request is still open
    assert all(a["key"] in {e["key"] for e in t["evidence"]} for c in d["chapters"] for a in c.get("artifacts", []))
    assert chapters["after"]["available"] is False and chapters["after"]["reason"]
    assert any("Why did development stop" in q or "lives" in q for q in chapters["unanswered"]["questions"])
    # kept: a second visit does not rebuild it; an explicit rebuild adds a version
    assert client.get(f"/api/repositories/{ready}/transmission").json()["version"] == 1
    assert client.post(f"/api/repositories/{ready}/transmission/rebuild").json()["version"] == 2
    with session_scope() as session:
        assert session.execute(select(func.count()).select_from(Transmission)).scalar_one() == 2


def test_the_ghost_narrates_its_final_chapter_only_from_its_records(client, ready, monkeypatch):
    def respond(messages):
        content = messages[0]["content"]
        key = re.search(r"chapter key: final_phase.*?Allowed keys: ([^,\n]+)", content, re.S).group(1).strip()
        return TransmissionNarration(
            chapters=[ChapterNarration(key="final_phase", narration=f"I went quiet after the restructure [{key}]. I had 99 stars that year. "
                                                                    f"Invented [commit:0000000000]."),
                      ChapterNarration(key="last_change", narration="My last word: unmaintained.")],
            unanswered=["Would anyone have taken over?", "The maintainers were tired."],
            final_transmission="This is where my records stop.")

    llm = FakeLLM({TransmissionNarration: respond})
    monkeypatch.setattr("app.transmission.get_llm", lambda: llm)
    t = client.get(f"/api/repositories/{ready}/transmission").json()
    chapters = {c["key"]: c for c in t["data"]["chapters"]}
    told = chapters["final_phase"]["narration"]
    assert t["mode"] == "llm" and "quiet after the restructure" in told
    assert "99 stars" not in told and "commit:0000000000" not in told  # uncited figure and unknown record removed
    assert "Would anyone have taken over?" in chapters["unanswered"]["questions"]
    assert "The maintainers were tired." not in chapters["unanswered"]["questions"]  # a claim, not a question
    assert t["data"]["final_transmission"] == "This is where my records stop."
    assert "Never say why development stopped" in llm.calls[0]["system"]


# ------------------------------------------------------------------- séance modes and memory


def test_conversation_modes_shape_the_answer_and_claims_carry_their_evidence(client, ready, monkeypatch):
    def respond(messages):
        context = next(m["content"] for m in reversed(messages) if "<repository_evidence>" in m["content"])  # the repair turn comes after it
        key = re.search(r"\[((?:commit|issue|pr|doc):[^\]]+)\]", context).group(1)
        return ChatAnswer(answer=f"My store layer was swapped twice [{key}]. I had 12 maintainers.",
                          citations=[ChatCitation(key=key, classification="INFERRED", note="swap")], uncertainty=None, grounded=True)

    llm = FakeLLM({ChatAnswer: respond})
    monkeypatch.setattr("app.chat.get_llm", lambda: llm)
    reply = client.post(f"/api/repositories/{ready}/chat", json={"message": "Go on, roast your architecture.", "mode": "roast"}).json()
    meta = reply["message"]["metadata"]
    assert meta["intent"] == "roast" and meta["conversation_mode"] == "roast"
    assert "Conversation mode: Roast My Architecture" in llm.calls[0]["messages"][-1]["content"]
    classes = [c["classification"] for c in meta["claims"]]
    assert classes[0] == "INFERRED" and "UNVERIFIED" in classes  # the uncited figure is a claim with no record
    assert meta["ghost_state"] == "uncertain" and meta["focus"]["mode"] == "roast"

    story = client.post(f"/api/repositories/{ready}/chat", json={"message": "Tell me your story.", "mode": "story"}).json()
    assert story["message"]["metadata"]["intent"] == "story" and story["message"]["metadata"]["ghost_state"] == "storytelling"


def test_the_seance_carries_scenario_and_transmission_context(client, ready, monkeypatch):
    anchor = _anchor(client, ready, "ambition")
    monkeypatch.setattr("app.whatif.get_llm", lambda: FakeLLM({ScenarioOutput: _scenario(anchor["keys"][0])}))
    s = client.post(f"/api/repositories/{ready}/whatif/scenarios", json={"question": "What if it shipped?", "anchor_id": anchor["id"]}).json()
    llm = FakeLLM({ChatAnswer: ChatAnswer(answer="I would have liked that.", citations=[], uncertainty=None, grounded=False, kind="conversational")})
    monkeypatch.setattr("app.chat.get_llm", lambda: llm)
    reply = client.post(f"/api/repositories/{ready}/chat", json={"message": "Would you have liked this direction?",
                                                                 "context": {"kind": "scenario", "id": s["id"]}}).json()
    assert reply["message"]["metadata"]["context"]["kind"] == "scenario"
    assert "HYPOTHETICAL scenario" in llm.calls[0]["messages"][-1]["content"] and "Distributed NeuralForge" in llm.calls[0]["messages"][-1]["content"]

    client.get(f"/api/repositories/{ready}/transmission")
    client.post(f"/api/repositories/{ready}/chat", json={"message": "What was the last unfinished feature?", "context": {"kind": "transmission"}})
    prompt = llm.calls[-1]["messages"][-1]["content"]
    assert "Last Transmission" in prompt and "Final development phase" in prompt
    assert "issue:2" in prompt  # the final chapter's records are in the context, so they can be cited


def test_a_follow_up_can_point_back_past_a_detour():
    focuses = [{"subject": "Why did you introduce Redis?", "keys": ["issue:1"], "components": []},
               {"subject": "Who were your contributors?", "keys": [], "components": []}]
    assert resolve_reference("What happened to that Redis thing?", focuses)["subject"].startswith("Why did you introduce Redis")
    assert resolve_reference("And then?", focuses)["subject"] == "Who were your contributors?"


def test_claims_are_classified_by_their_records():
    from app.chat import ContextItem

    class E:  # a stand-in record
        external_id = "issue:1"

    items = {"issue:1": ContextItem(E(), "EXPLICIT", "Supports: x"), "pr:4": ContextItem(E(), "EXPLICIT", "Contradicts: y")}
    claims = extract_claims("Redis came first [issue:1]. Memcached was proposed [pr:4]. I had 40 forks. Just a line.",
                            items, {}, ["I had 40 forks."])
    assert [c["classification"] for c in claims] == ["EXPLICIT", "CONTRADICTED", "UNVERIFIED"]


def test_a_transmission_told_plainly_because_the_model_failed_is_narrated_later(client, ready, monkeypatch):
    from datetime import timedelta

    from app.errors import LLMError
    from app.models import utcnow

    monkeypatch.setattr("app.transmission.get_llm", lambda: FakeLLM({TransmissionNarration: LLMError("quota is used up")}))
    first = client.get(f"/api/repositories/{ready}/transmission").json()
    assert first["mode"] == "records" and first["data"]["narration_error"] == "quota is used up"

    def age(minutes: int) -> None:
        with session_scope() as session:
            row = session.execute(select(Transmission).where(Transmission.current.is_(True))).scalar_one()
            row.data = {**row.data, "narration_retry_at": (utcnow() - timedelta(minutes=minutes)).isoformat()}

    # too soon: no retry at all
    assert client.get(f"/api/repositories/{ready}/transmission").json()["version"] == 1
    # later, the model still failing: kept, no new plain version piles up
    age(11)
    assert client.get(f"/api/repositories/{ready}/transmission").json()["version"] == 1
    # later again, the model answers: a narrated version replaces it
    age(11)
    monkeypatch.setattr("app.transmission.get_llm", lambda: FakeLLM({TransmissionNarration: TransmissionNarration(
        chapters=[ChapterNarration(key="final_phase", narration="I went quiet.")], unanswered=[], final_transmission="My records stop here.")}))
    retried = client.get(f"/api/repositories/{ready}/transmission").json()
    assert retried["version"] == 2 and retried["mode"] == "llm" and retried["data"]["final_transmission"] == "My records stop here."
