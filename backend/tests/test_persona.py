"""The ghost's persona and the séance's conversational behaviour.

The persona is a creative layer over the validated identity: these tests hold it to the record
(no unsupported facts, no generic names, nothing lost on revision) and check that the séance
speaks in it, resolves follow-ups and builds its suggestions from the repository's own records.
"""

from __future__ import annotations

from sqlalchemy import select

from app.agents import persona_curator
from app.agents.contracts import ChatAnswer, ChatCitation, NameCandidate, PersonaFact, PersonaOutput, PersonaTrait
from app.chat import classify, is_follow_up
from app.config import get_settings
from app.db import session_scope
from app.models import AgentRun, GhostPersona, Repository
from tests.conftest import investigate, store_repository
from tests.helpers import FakeLLM


def _dossier(repo_id) -> persona_curator.Dossier:
    with session_scope() as session:
        return persona_curator.build_dossier(session, session.get(Repository, repo_id))


def _persona(keys: list[str], *, name: str = "The Weight Keeper", **overrides) -> PersonaOutput:
    a, b = keys[0], keys[1]
    fact = PersonaFact(title="A real moment", text=f"It happened [{a}].", evidence_ids=[a], basis="documented")
    data = dict(
        name_candidates=[NameCandidate(name=name, reason=f"It cached weights [{a}]."),
                         NameCandidate(name="Redis Wraithling", reason="Its first cache.")],
        ghost_name=name, alias="Keeper", name_meaning="One who keeps model weights.",
        name_rationale=f"It cached weights [{a}].", name_evidence_ids=[a], introduction="I keep what you trained.",
        archetype="the careful keeper",
        temperament=[PersonaTrait(label="Careful", explanation="It cached first.", evidence_ids=[a], basis="documented")],
        communication_style="Brief.", humour_style="Dry.", signature_expression="Cache first, ask later.",
        obsessions=[PersonaTrait(label="caching", explanation="Recurs.", evidence_ids=[b], basis="documented")],
        strengths=[PersonaTrait(label="Releases", explanation="It shipped.", evidence_ids=[b], basis="documented")],
        weaknesses=[],
        greatest_achievement=fact, significant_challenge=fact, surprising_discovery=fact, turning_point=fact,
        unfinished_ambition=fact, defining_characteristic=fact,
        self_introduction=f"I am the Weight Keeper [{a}].", personality_summary="An interpretation of the record.",
        uncertainties=[],
    )
    data.update(overrides)
    return PersonaOutput(**data)


# ------------------------------------------------------------------- identity


def test_every_investigation_names_its_ghost(client, ready):
    ghost = client.get(f"/api/repositories/{ready}/ghost").json()
    persona = ghost["persona"]
    assert persona and persona["ghost_name"] and persona["version"] == 1 and persona["reason"] == "initial"
    assert persona["mode"] == "deterministic" and "interpretation of the record" in persona["personality_summary"]
    assert [r["version"] for r in persona["revisions"]] == [1]
    # every key the persona cites resolves for the evidence drawer
    for trait in persona["temperament"] + persona["obsessions"]:
        assert all(k in ghost["citations"] for k in trait["evidence_ids"])
    listed = client.get(f"/api/repositories/{ready}").json()
    assert listed["ghost_name"] == persona["ghost_name"]


def test_the_persona_is_held_to_the_record(ready):
    dossier = _dossier(ready)
    keys = sorted(dossier.keys)
    raw = _persona(
        keys,
        temperament=[PersonaTrait(label="Visionary", explanation="It foresaw everything [commit:0000000000].",
                                  evidence_ids=["commit:0000000000"], basis="documented")],
        strengths=[PersonaTrait(label="Award winner", explanation="Won an award.", evidence_ids=["award:1"], basis="documented")],
        greatest_achievement=PersonaFact(title="An award", text="It won an award.", evidence_ids=["award:1"], basis="documented"),
        signature_expression="Cache first [commit:0000000000].",
        self_introduction=f"I won an award [commit:0000000000]. I cached weights [{keys[0]}].",
    )
    persona, notes = persona_curator.validate(raw, dossier)
    # an unsupported trait survives only as an interpretation; unsupported strengths and facts do not survive
    assert persona.temperament[0].basis == "interpretation" and persona.temperament[0].evidence_ids == []
    assert "commit:0000000000" not in persona.temperament[0].explanation
    assert persona.strengths == []
    assert persona.greatest_achievement.text is None and persona.greatest_achievement.title is None
    assert "commit:0000000000" not in persona.self_introduction and keys[0] in persona.self_introduction
    assert persona.signature_expression == "Cache first."
    assert any("Award winner" in n for n in notes) and any("withheld" in n for n in notes)


def test_generic_or_taken_names_are_refused(stored, monkeypatch):
    dossier_keys: list[str] = []

    def respond(messages):
        if not dossier_keys:
            dossier_keys.extend(sorted(_dossier(stored).keys))
        return _persona(dossier_keys, name="Digital Spirit")

    llm = FakeLLM({PersonaOutput: respond})
    investigate(stored, llm=llm)
    with session_scope() as session:
        row = session.execute(select(GhostPersona).where(GhostPersona.repository_id == stored)).scalar_one()
        assert row.ghost_name != "Digital Spirit" and row.ghost_name.startswith("The ")
        assert any("refused" in n for n in row.profile["validation_notes"])
    assert sum(1 for c in llm.calls if c["schema"] is PersonaOutput) == 2  # asked once more before falling back

    assert persona_curator.generic_name("The Ghost", "neuralforge", "ghostlabs/neuralforge")
    assert persona_curator.generic_name("neuralforge", "neuralforge", "ghostlabs/neuralforge")
    assert not persona_curator.generic_name("Packet Phantom", "request", "request/request")


def test_names_are_distinct_across_ghosts(raw, stored):
    investigate(stored)
    other = store_repository(raw, github_id=777, owner="elsewhere", name="neuralforge-fork")
    investigate(other)
    with session_scope() as session:
        names = [r.ghost_name for r in session.execute(select(GhostPersona).where(GhostPersona.current.is_(True))).scalars()]
    assert len(names) == 2 and len(set(n.lower() for n in names)) == 2


def test_revising_the_identity_keeps_the_original_name(client, ready, monkeypatch):
    original = client.get(f"/api/repositories/{ready}/ghost").json()["persona"]["ghost_name"]
    keys = sorted(_dossier(ready).keys)
    monkeypatch.setattr("app.api.repositories.get_llm", lambda: FakeLLM({PersonaOutput: _persona(keys)}))
    unchanged = client.post(f"/api/repositories/{ready}/ghost/persona", json={}).json()
    assert unchanged["version"] == 1 and unchanged["ghost_name"] == original
    revised = client.post(f"/api/repositories/{ready}/ghost/persona", json={"regenerate": True}).json()
    assert revised["version"] == 2 and revised["ghost_name"] == "The Weight Keeper" and revised["reason"] == "regenerated"
    assert [c["name"] for c in revised["name_candidates"]] == ["The Weight Keeper", "Redis Wraithling"]
    assert [(r["version"], r["ghost_name"], r["current"]) for r in revised["revisions"]] == [
        (1, original, False), (2, "The Weight Keeper", True)]
    assert revised["validation_notes"][0].startswith(f'Revised identity; formerly known as "{original}"')
    assert client.get(f"/api/repositories/{ready}/ghost").json()["persona"]["ghost_name"] == "The Weight Keeper"


def test_reanalysis_keeps_the_ghosts_name(ready):
    with session_scope() as session:
        before = session.execute(select(GhostPersona).where(GhostPersona.repository_id == ready)).scalar_one()
        name = before.ghost_name
    from app.ingestion.persist import clear_findings

    with session_scope() as session:  # what "re-run the analysis" does before the agents run again
        clear_findings(session, ready)
    investigate(ready)
    with session_scope() as session:
        rows = list(session.execute(select(GhostPersona).where(GhostPersona.repository_id == ready)).scalars())
    assert len(rows) == 1 and rows[0].ghost_name == name and rows[0].version == 1


def test_a_failing_model_never_costs_the_ghost_its_persona(stored):
    from app.errors import LLMError

    investigate(stored, llm=FakeLLM({PersonaOutput: LLMError("model unavailable")}))
    with session_scope() as session:
        row = session.execute(select(GhostPersona).where(GhostPersona.repository_id == stored)).scalar_one()
        run = session.execute(select(AgentRun).where(AgentRun.agent_name == "persona_curator")).scalar_one()
    assert row.mode == "deterministic" and row.ghost_name
    assert run.status == "degraded"


# ------------------------------------------------------------------- séance


def test_intents_and_follow_ups_are_recognised():
    assert classify("What were you originally trying to build?").name == "origin"
    assert classify("Were you successful?").name == "success"
    assert classify("What was your biggest failure?").name == "failure"
    assert classify("What do you think of your creator?").name == "creator_opinion"
    assert classify("Do you feel lonely?").name == "feelings"
    assert classify("Give me three words that describe you.").name == "personality"
    assert classify("Why did you adopt redis?").name == "decision"
    assert is_follow_up("Was that decision successful?") and is_follow_up("Did it work?") and is_follow_up("Why?")
    assert not is_follow_up("Give me three words that describe you.")
    assert not is_follow_up("Which records describe the architecture?")


def test_the_ghost_speaks_as_its_persona_and_remembers_the_subject(client, ready, monkeypatch):
    answers = iter([
        ChatAnswer(answer="I swapped redis for ioredis [issue:1]. As an AI language model, I cannot be sure.",
                   citations=[ChatCitation(key="issue:1", classification="EXPLICIT", note="thread")],
                   uncertainty=None, grounded=True),
        ChatAnswer(answer="It held: nothing reverted it [issue:1].", citations=[], uncertainty=None, grounded=True),
    ])
    llm = FakeLLM({ChatAnswer: lambda messages: next(answers)})
    monkeypatch.setattr("app.chat.get_llm", lambda: llm)
    name = client.get(f"/api/repositories/{ready}/ghost").json()["persona"]["ghost_name"]

    first = client.post(f"/api/repositories/{ready}/chat", json={"message": "Why did you replace redis with ioredis? See #1"}).json()
    message = first["message"]
    assert "As an AI" not in message["content"] and "language model" not in message["content"]
    assert message["metadata"]["intent"] == "decision" and message["metadata"]["ghost_name"] == name
    assert message["metadata"]["focus"]["keys"] == ["issue:1"]
    assert f"You are {name}" in llm.calls[0]["system"] and "Archetype:" in llm.calls[0]["system"]

    second = client.post(f"/api/repositories/{ready}/chat",
                         json={"message": "Was that decision successful?", "conversation_id": first["conversation_id"]}).json()
    meta = second["message"]["metadata"]
    assert meta["follow_up"] is True and meta["intent"] == "success"
    prompt = llm.calls[1]["messages"][-1]["content"]
    assert "This follows up on the earlier question" in prompt and "replace redis with ioredis" in prompt
    assert "[issue:1]" in prompt  # the record cited before is carried into the follow-up's context
    assert meta["focus"]["subject"].startswith("Why did you replace redis")
    assert "support" in meta and meta["support"]["cited_sentences"] >= 1


def test_suggested_questions_are_built_from_the_record(client, ready):
    prompts = client.get(f"/api/repositories/{ready}/seance-prompts").json()
    categories = {c["key"]: c for c in prompts["categories"]}
    assert {"origins", "personality", "engineering", "unfinished", "legacy"} <= set(categories)
    assert all(c["questions"] for c in prompts["categories"])
    engineering = " ".join(categories["engineering"]["questions"])
    unfinished = " ".join(categories["unfinished"]["questions"])
    assert "redis" in engineering.lower()
    assert "distributed model execution" in unfinished.lower()
    flat = client.get(f"/api/repositories/{ready}/suggested-questions").json()
    assert 0 < len(flat) <= 8 and len(set(flat)) == len(flat)
    assert prompts["ghost_name"] == client.get(f"/api/repositories/{ready}/ghost").json()["persona"]["ghost_name"]
    assert get_settings() is not None


def test_records_named_outright_are_cited_only_when_retrieved():
    from app.chat import link_mentions

    items = {"pr:35": object(), "issue:12": object(), "commit:2c61d66f1d": object()}
    text = link_mentions("PR #35 was closed. Issue #12 stayed open. commit 2c61d66f1d split it. PR #99 is unknown.", items)
    assert "PR #35 [pr:35]" in text and "Issue #12 [issue:12]" in text and "2c61d66f1d [commit:2c61d66f1d]" in text
    assert "PR #99 is unknown." in text  # a record that was not retrieved is never cited
    assert link_mentions("PR #35 [pr:35] was closed.", items) == "PR #35 [pr:35] was closed."


def test_a_ghost_without_a_name_is_named_without_anyone_asking(client, ready):
    import time

    from sqlalchemy import delete

    with session_scope() as session:  # an archive from before personas existed
        session.execute(delete(GhostPersona).where(GhostPersona.repository_id == ready))
    first = client.get(f"/api/repositories/{ready}/ghost").json()
    assert first["persona"] is None and first["persona_status"] == "composing"
    deadline = time.time() + 15
    ghost = first
    while time.time() < deadline and ghost["persona"] is None:
        time.sleep(0.2)
        ghost = client.get(f"/api/repositories/{ready}/ghost").json()
    assert ghost["persona"] and ghost["persona"]["ghost_name"] and ghost["persona_status"] == "ready"
    assert ghost["persona"]["version"] == 1 and ghost["persona"]["reason"] == "initial"


def test_an_uncited_answer_is_restated_with_its_citations(client, ready, monkeypatch):
    replies = iter([
        ChatAnswer(answer="Swapped it. Redis out, ioredis in.", citations=[], uncertainty=None, grounded=True),
        ChatAnswer(answer="Swapped it [issue:1]. Redis out, ioredis in [issue:1].",
                   citations=[ChatCitation(key="issue:1", classification="EXPLICIT", note="thread")], uncertainty=None, grounded=True),
    ])
    llm = FakeLLM({ChatAnswer: lambda messages: next(replies)})
    monkeypatch.setattr("app.chat.get_llm", lambda: llm)
    reply = client.post(f"/api/repositories/{ready}/chat", json={"message": "Why did you replace redis with ioredis? See #1"}).json()
    meta = reply["message"]["metadata"]
    assert meta["citation_repair"] is True and meta["grounded"] is True
    assert [e["key"] for e in reply["message"]["evidence"]] == ["issue:1"]
    assert "That answer cited nothing" in llm.calls[1]["messages"][-1]["content"]
