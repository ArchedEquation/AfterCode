"""Generic provider for any OpenAI-compatible `/chat/completions` endpoint.

Covers hosted and local servers that speak that wire format. It uses JSON mode
plus the schema in the prompt, validates with Pydantic, and makes one repair
attempt when validation fails. Rate limits and transient server errors are
retried with the delay the server asks for.
"""

from __future__ import annotations

import json
import logging
import re
import time

import httpx
from pydantic import ValidationError

from app.config import Settings
from app.errors import LLMError
from app.llm.base import LLMClient, LLMResult, Message, T

logger = logging.getLogger(__name__)

_RETRY_STATUSES = {429, 500, 502, 503, 504}
_MAX_ATTEMPTS = 6
_MAX_TOTAL_WAIT = 150.0
_THINK = re.compile(r"<think>.*?</think>", re.S | re.I)
_FENCE = re.compile(r"^```(?:json)?\s*(.*?)\s*```$", re.S)


def extract_json(text: str) -> str:
    """Pull the JSON object out of a reply that may carry reasoning tags, fences or stray prose."""
    text = _THINK.sub("", text or "").strip()
    if m := _FENCE.match(text):
        text = m.group(1).strip()
    if text and not text.startswith("{"):
        start, end = text.find("{"), text.rfind("}")
        if 0 <= start < end:
            text = text[start : end + 1]
    return text


class OpenAICompatibleLLM(LLMClient):
    provider = "openai"

    def __init__(self, settings: Settings, transport: httpx.BaseTransport | None = None):
        if not settings.openai_model:
            raise LLMError("OPENAI_MODEL must be set when LLM_PROVIDER=openai.")
        self.model = settings.openai_model
        self._settings = settings
        headers = {"Content-Type": "application/json"}
        if settings.openai_api_key:
            headers["Authorization"] = f"Bearer {settings.openai_api_key.get_secret_value()}"
        self._http = httpx.Client(
            base_url=settings.openai_base_url.rstrip("/"),
            headers=headers,
            timeout=settings.llm_timeout_seconds,
            transport=transport,
        )

    @staticmethod
    def _retry_delay(response: httpx.Response, attempt: int) -> float:
        """Seconds to wait: the server's own hint if it gives one, else exponential backoff."""
        for header in ("retry-after", "x-ratelimit-reset-tokens-minute", "x-ratelimit-reset-requests-minute"):
            value = response.headers.get(header)
            if value:
                try:
                    return min(max(float(value), 1.0), 65.0)
                except ValueError:
                    continue
        return min(2.0**attempt, 30.0)

    @staticmethod
    def _quota_exhausted(response: httpx.Response) -> str | None:
        """A plain explanation when a 429 is a spent quota (hours away), not a per-minute limit.

        Retrying for a minute cannot help when the provider says to come back in two hours, so the
        caller is told at once, with the provider's own reason and when it resets.
        """
        try:
            body = response.json()
        except ValueError:
            return None
        error = (body[0] if isinstance(body, list) and body else body).get("error", {}) if isinstance(body, (list, dict)) else {}
        if not isinstance(error, dict):
            return None
        delay = 0.0
        for detail in error.get("details") or []:
            if isinstance(detail, dict) and str(detail.get("@type", "")).endswith("RetryInfo"):
                try:
                    delay = float(str(detail.get("retryDelay", "0")).rstrip("s"))
                except ValueError:
                    delay = 0.0
        header = response.headers.get("retry-after")
        if header and header.replace(".", "", 1).isdigit():
            delay = max(delay, float(header))
        message = str(error.get("message", ""))
        daily = re.search(r"per day|daily", message, re.I) is not None
        if delay <= 120 and not daily:
            return None
        described = re.search(r"description:\s*([^.\n]+)", message)
        reason = described.group(1).strip() if described else next(
            (line.strip("* ").strip() for line in message.splitlines() if "exceeded" in line.lower()), "quota exceeded")
        wait = f"; it resets in about {int(delay // 3600)}h {int(delay % 3600 // 60)}m" if delay > 120 else ""
        return f"The language model's quota is used up ({re.sub(r'\s+', ' ', reason)[:200]}){wait}."

    def _complete(self, messages: list[Message], max_tokens: int, temperature: float | None = None) -> tuple[str, dict]:
        body: dict = {
            "model": self.model,
            "messages": messages,
            "response_format": {"type": "json_object"},
            "max_tokens": max_tokens,
        }
        if temperature is not None:
            body["temperature"] = temperature
        if self._settings.openai_reasoning_effort:
            body["reasoning_effort"] = self._settings.openai_reasoning_effort

        waited = 0.0
        response: httpx.Response | None = None
        for attempt in range(1, _MAX_ATTEMPTS + 1):
            try:
                response = self._http.post("/chat/completions", json=body)
            except httpx.HTTPError as exc:
                if attempt == _MAX_ATTEMPTS:
                    raise LLMError("Could not reach the configured LLM endpoint.") from exc
                time.sleep(min(2.0**attempt, 10.0))
                continue
            if response.status_code not in _RETRY_STATUSES:
                break
            if response.status_code == 429 and (spent := self._quota_exhausted(response)):
                raise LLMError(spent)
            delay = self._retry_delay(response, attempt)
            if attempt == _MAX_ATTEMPTS or waited + delay > _MAX_TOTAL_WAIT:
                break
            logger.info("llm endpoint returned %s; retrying in %.0fs", response.status_code, delay)
            time.sleep(delay)
            waited += delay

        assert response is not None
        if response.status_code in (401, 403):
            raise LLMError("The LLM endpoint rejected the configured credentials.")
        if response.status_code == 429:
            raise LLMError("The LLM endpoint's rate limit was still exceeded after several retries.")
        if response.status_code >= 400:
            # the endpoint's own explanation (no secrets: it never echoes the key), so failures can be diagnosed
            detail = re.sub(r"\s+", " ", response.text)[:300]
            logger.warning("llm endpoint returned %s: %s", response.status_code, detail)
            reason = re.search(r'"message":\s*"([^"]{1,200})', response.text)
            raise LLMError(f"The LLM endpoint returned an error ({response.status_code})"
                           + (f": {reason.group(1)}" if reason else "."))
        try:
            payload = response.json()
            choice = payload["choices"][0]
            content = choice["message"].get("content") or ""
            usage = payload.get("usage") or {}
        except (ValueError, KeyError, IndexError, TypeError, AttributeError) as exc:
            raise LLMError("The LLM endpoint returned a malformed response.") from exc
        if choice.get("finish_reason") == "length":
            reasoning = (usage.get("completion_tokens_details") or {}).get("reasoning_tokens") or 0
            hint = (
                " The model spent its output budget on reasoning; set OPENAI_REASONING_EFFORT=low "
                "or raise LLM_MAX_OUTPUT_TOKENS."
                if reasoning and not content.strip()
                else ""
            )
            raise LLMError("The model's response was cut off before the JSON completed." + hint)
        return content, usage

    def structured(
        self,
        *,
        system: str,
        messages: list[Message],
        schema: type[T],
        max_tokens: int | None = None,
        temperature: float | None = None,
    ) -> LLMResult[T]:
        limit = max_tokens or self._settings.llm_max_output_tokens
        schema_text = json.dumps(schema.model_json_schema(), separators=(",", ":"))
        convo: list[Message] = [
            {
                "role": "system",
                "content": f"{system}\n\nRespond with a single JSON object that validates against "
                f"this JSON Schema. Output JSON only.\n{schema_text}",
            },
            *messages,
        ]
        totals = {"input_tokens": 0, "output_tokens": 0}
        for attempt in range(2):
            raw, usage = self._complete(convo, limit, temperature)
            totals["input_tokens"] += usage.get("prompt_tokens", 0) or 0
            totals["output_tokens"] += usage.get("completion_tokens", 0) or 0
            text = extract_json(raw)
            try:
                return LLMResult(parsed=schema.model_validate_json(text), model=self.model, usage=totals)
            except ValidationError as exc:
                if attempt == 1:
                    raise LLMError("The model's output did not match the required schema.") from exc
                logger.info("structured output failed validation; requesting a repair")
                convo += [
                    {"role": "assistant", "content": text or "(empty)"},
                    {
                        "role": "user",
                        "content": "That JSON failed schema validation with these errors:\n"
                        f"{exc.errors(include_url=False, include_input=False)[:8]}\n"
                        "Return the corrected JSON object only.",
                    },
                ]
        raise LLMError("The model did not produce valid structured output.")
