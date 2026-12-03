"""The OpenAI-compatible provider, against a mocked endpoint.

These cases come from a real run: a reasoning model that spent its whole output
budget thinking, per-minute rate limits, and replies wrapped in fences.
"""

from __future__ import annotations

import json

import httpx
import pytest
from pydantic import BaseModel

from app.config import Settings
from app.errors import LLMError
from app.llm.openai_compatible import OpenAICompatibleLLM, extract_json


class Capital(BaseModel):
    city: str
    country: str


def _reply(content: str, *, finish: str = "stop", reasoning: int = 0, status: int = 200, headers: dict | None = None):
    return httpx.Response(
        status,
        headers=headers or {},
        json={
            "choices": [{"finish_reason": finish, "message": {"role": "assistant", "content": content}}],
            "usage": {"prompt_tokens": 100, "completion_tokens": 20,
                      "completion_tokens_details": {"reasoning_tokens": reasoning}},
        },
    )


def _llm(handler, **overrides) -> OpenAICompatibleLLM:
    settings = Settings(openai_api_key="test-key", openai_model="small-model",
                        openai_base_url="https://llm.example/v1", _env_file=None, **overrides)
    return OpenAICompatibleLLM(settings, transport=httpx.MockTransport(handler))


def _ask(llm: OpenAICompatibleLLM):
    return llm.structured(system="You answer.", messages=[{"role": "user", "content": "Capital of France?"}],
                          schema=Capital)


@pytest.fixture(autouse=True)
def _no_sleep(monkeypatch):
    waits: list[float] = []
    monkeypatch.setattr("app.llm.openai_compatible.time.sleep", waits.append)
    return waits


@pytest.mark.parametrize("raw", [
    '{"city":"Paris","country":"France"}',
    '\n\n{"city":"Paris","country":"France"}',
    '```json\n{"city":"Paris","country":"France"}\n```',
    '<think>The user wants a capital.</think>\n{"city":"Paris","country":"France"}',
    'Here is the answer: {"city":"Paris","country":"France"} Hope that helps.',
])
def test_json_is_extracted_from_untidy_replies(raw):
    assert json.loads(extract_json(raw)) == {"city": "Paris", "country": "France"}
    assert _ask(_llm(lambda request: _reply(raw))).parsed == Capital(city="Paris", country="France")


def test_request_shape_and_reasoning_effort():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.update(json.loads(request.content))
        seen["auth"] = request.headers["authorization"]
        return _reply('{"city":"Paris","country":"France"}')

    result = _ask(_llm(handler, openai_reasoning_effort="low"))
    assert seen["model"] == "small-model" and seen["reasoning_effort"] == "low"
    assert seen["response_format"] == {"type": "json_object"} and seen["auth"] == "Bearer test-key"
    assert "JSON Schema" in seen["messages"][0]["content"] and seen["messages"][0]["role"] == "system"
    assert result.usage == {"input_tokens": 100, "output_tokens": 20} and result.model == "small-model"

    seen.clear()
    _ask(_llm(handler))
    assert "reasoning_effort" not in seen  # only sent when configured


def test_rate_limits_are_retried_using_the_servers_delay(_no_sleep):
    calls = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        if calls["n"] < 3:
            return httpx.Response(429, headers={"retry-after": "7"}, json={"message": "rate limited"})
        return _reply('{"city":"Paris","country":"France"}')

    assert _ask(_llm(handler)).parsed.city == "Paris"
    assert calls["n"] == 3 and _no_sleep == [7.0, 7.0]


def test_persistent_rate_limit_fails_clearly(_no_sleep):
    with pytest.raises(LLMError) as excinfo:
        _ask(_llm(lambda request: httpx.Response(429, headers={"retry-after": "60"}, json={})))
    assert "rate limit" in excinfo.value.message
    assert sum(_no_sleep) <= 150  # bounded: an agent is never stalled indefinitely


def test_server_errors_are_retried_and_auth_errors_are_not(_no_sleep):
    calls = {"n": 0}

    def flaky(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        return httpx.Response(503, json={}) if calls["n"] == 1 else _reply('{"city":"Paris","country":"France"}')

    assert _ask(_llm(flaky)).parsed.country == "France" and calls["n"] == 2

    calls["n"] = 0

    def denied(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        return httpx.Response(401, json={})

    with pytest.raises(LLMError, match="credentials"):
        _ask(_llm(denied))
    assert calls["n"] == 1


def test_output_spent_on_reasoning_is_explained():
    """A reasoning model can use every output token thinking and return nothing."""
    with pytest.raises(LLMError) as excinfo:
        _ask(_llm(lambda request: _reply("", finish="length", reasoning=16000)))
    assert "OPENAI_REASONING_EFFORT=low" in excinfo.value.message


def test_invalid_output_gets_one_repair_attempt():
    replies = iter(['{"city":"Paris"}', '{"city":"Paris","country":"France"}'])
    bodies = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return _reply(next(replies))

    result = _ask(_llm(handler))
    assert result.parsed.country == "France" and len(bodies) == 2
    assert "failed schema validation" in bodies[1]["messages"][-1]["content"]
    assert result.usage["input_tokens"] == 200  # both attempts are counted

    with pytest.raises(LLMError, match="did not match"):
        _ask(_llm(lambda request: _reply('{"city":"Paris"}')))


def test_a_spent_daily_quota_fails_at_once_with_the_reason(_no_sleep):
    calls = []

    def handler(request):
        calls.append(request)
        return httpx.Response(429, json=[{"error": {
            "code": 429, "status": "RESOURCE_EXHAUSTED",
            "message": "You exceeded your current quota.\n* Quota exceeded for metric: free_tier_requests, limit: 20, model: m, "
                       "description: Generate content requests per day limit exceeded on Free Tier.",
            "details": [{"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": "7468s"}]}}])

    with pytest.raises(LLMError) as excinfo:
        _ask(_llm(handler))
    assert len(calls) == 1 and _no_sleep == []  # no minute of pointless retries
    assert "quota is used up" in excinfo.value.message and "resets in about 2h 4m" in excinfo.value.message
