"""The evaluation pipeline computes its metrics from runs, never invents them, and never changes the archive."""

from __future__ import annotations

from sqlalchemy import func, select

from app.agents.contracts import ChatAnswer, ChatCitation
from app.db import new_session
from app.evaluation import evaluate, render_markdown
from app.models import ConversationMessage
from tests.helpers import NAME, OWNER, FakeLLM

GOLD = {
    "repositories": {
        f"{OWNER}/{NAME}": {
            "case": "fixture",
            "name_terms": ["weight", "model", "neural", "forge"],
            "facts": [
                {"question": "What is on your roadmap?", "expected_keys": ["doc:README.md#roadmap"], "expected_terms": ["distributed"]},
            ],
            "decisions": [{"terms": ["ioredis"]}, {"terms": ["teleportation"]}],
            "ambitions": [{"terms": ["distributed"], "statuses": ["planned"]}],
            "follow_up": {"question": "Why did you replace redis with ioredis?", "then": "Was that decision successful?"},
        },
        "nobody/absent": {"facts": [], "decisions": [], "ambitions": []},
    }
}


def test_offline_evaluation_reports_what_it_measured_and_nothing_else(ready):
    session = new_session()
    try:
        report = evaluate(session, GOLD)
    finally:
        session.rollback()
        session.close()
    result = report["repositories"][0]
    assert report["missing"] == ["nobody/absent"]
    assert result["evidence_retrieval"] == 1.0
    assert result["decision_reconstruction"] == 0.5  # ioredis is found; the invented decision is not
    assert result["ambition_classification"] == 1.0
    assert 0 <= result["citation_validity"] <= 1 and 0 <= result["unsupported_claim_rate"] <= 1
    assert result["persona_support"] is not None and result["name_fit"] in (0.0, 1.0)
    for live_metric in ("conversational_relevance", "follow_up_resolution", "unsupported_rejection", "persona_consistency"):
        assert result[live_metric] is None
    assert "not run" in render_markdown(report)


def test_live_evaluation_holds_conversations_and_leaves_no_trace(ready, monkeypatch):
    def respond(messages):
        return ChatAnswer(answer="My roadmap lists distributed model execution [doc:README.md#roadmap].",
                          citations=[ChatCitation(key="doc:README.md#roadmap", classification="EXPLICIT", note="roadmap")],
                          uncertainty=None, grounded=True)

    monkeypatch.setattr("app.chat.get_llm", lambda: FakeLLM({ChatAnswer: respond}))
    session = new_session()
    try:
        report = evaluate(session, GOLD, live=True)
    finally:
        session.rollback()
        session.close()
    result = report["repositories"][0]
    assert result["conversational_relevance"] == 1.0
    assert result["persona_consistency"] == 1.0  # first person, no assistant phrases, name unchanged
    assert result["follow_up_resolution"] == 1.0
    # the canned answer cites the roadmap even for the off-topic question, but nothing was retrieved for
    # it, so the citation is dropped and the answer is not presented as grounded
    assert result["unsupported_rejection"] == 1.0
    check = new_session()
    try:
        assert check.execute(select(func.count()).select_from(ConversationMessage)).scalar_one() == 0
    finally:
        check.close()


def test_personality_suite_scores_each_ghost_and_leaves_no_trace(ready, monkeypatch):
    from app.evaluation.personality import QUESTIONS, evaluate_personality, render_personality
    from app.models import Repository

    def respond(messages):
        said = messages[-1]["content"].rsplit("The visitor says: ", 1)[-1]
        if "favourite food" in said:
            return ChatAnswer(answer="Not in my log. I hold who started me, not what they ate.", citations=[],
                              uncertainty="No record of food.", grounded=False)
        if "ghost" in said:
            return ChatAnswer(answer="Quiet. Nobody knocks.", citations=[], uncertainty=None, grounded=False, kind="conversational")
        return ChatAnswer(answer="My roadmap lists distributed model execution, and it never shipped [doc:README.md#roadmap].",
                          citations=[ChatCitation(key="doc:README.md#roadmap", classification="EXPLICIT", note="roadmap")],
                          uncertainty=None, grounded=True)

    monkeypatch.setattr("app.chat.get_llm", lambda: FakeLLM({ChatAnswer: respond}))
    session = new_session()
    try:
        report = evaluate_personality(session, [session.get(Repository, ready)])
    finally:
        session.rollback()
        session.close()
    ghost = report["ghosts"][0]
    assert len(report["conversations"][f"{OWNER}/{NAME}"]) == len(QUESTIONS)
    assert ghost["in_character"] == 1.0 and ghost["directness"] == 1.0
    assert ghost["uncertainty_handling"] == 1.0 and ghost["casual_brevity"] == 1.0
    assert ghost["uncited_figures"] == 0.0 and ghost["citation_validity"] == 1.0
    assert report["cross"]["similarity"] is None  # one ghost: nothing to compare it with
    assert "needs at least two ghosts" in render_personality(report)
    check = new_session()
    try:
        assert check.execute(select(func.count()).select_from(ConversationMessage)).scalar_one() == 0
    finally:
        check.close()


def test_answers_the_model_failed_to_compose_are_excluded_not_scored(ready, monkeypatch):
    from app.errors import LLMError
    from app.evaluation.personality import QUESTIONS, evaluate_personality, render_personality
    from app.models import Repository

    monkeypatch.setattr("app.chat.get_llm", lambda: FakeLLM({ChatAnswer: LLMError("The LLM endpoint returned an error (402).")}))
    session = new_session()
    try:
        report = evaluate_personality(session, [session.get(Repository, ready)])
    finally:
        session.rollback()
        session.close()
    ghost = report["ghosts"][0]
    assert report["model_failures"] == len(QUESTIONS) and ghost["model_failures"] == len(QUESTIONS)
    assert "in_character" not in ghost and "402" in ghost["model_error"]
    assert "WARNING" in render_personality(report)
