"""Claude provider, via the official Anthropic SDK.

Structured outputs (`messages.parse`) constrain every response to the agent's
Pydantic schema. Thinking is adaptive by default on current models; depth is
controlled with `output_config.effort`.
"""

from __future__ import annotations

import logging

import anthropic

from app.config import Settings
from app.errors import LLMError
from app.llm.base import LLMClient, LLMResult, Message, T

logger = logging.getLogger(__name__)

_FALLBACK_BETA = "server-side-fallback-2026-07-01"


class AnthropicLLM(LLMClient):
    provider = "anthropic"

    def __init__(self, settings: Settings):
        self.model = settings.anthropic_model
        self._settings = settings
        key = settings.anthropic_api_key.get_secret_value() if settings.anthropic_api_key else None
        # With api_key=None the SDK resolves credentials itself
        # (ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, or an `ant auth login` profile).
        self._client = anthropic.Anthropic(
            api_key=key, timeout=settings.llm_timeout_seconds, max_retries=2
        )

    def structured(
        self,
        *,
        system: str,
        messages: list[Message],
        schema: type[T],
        max_tokens: int | None = None,
        temperature: float | None = None,
    ) -> LLMResult[T]:
        # `temperature` is accepted for interface parity and not sent: these models are steered
        # with `effort`, and the sampling parameters they accept vary by model.
        del temperature
        kwargs = dict(
            model=self.model,
            max_tokens=max_tokens or self._settings.llm_max_output_tokens,
            system=[{"type": "text", "text": system, "cache_control": {"type": "ephemeral"}}],
            messages=messages,
            output_format=schema,
            output_config={"effort": self._settings.llm_effort},
        )
        try:
            if self._settings.anthropic_refusal_fallback:
                # If a safety classifier declines, the API re-runs the request on a
                # fallback model inside the same call instead of failing the agent.
                response = self._client.beta.messages.parse(
                    betas=[_FALLBACK_BETA], fallbacks="default", **kwargs
                )
            else:
                response = self._client.messages.parse(**kwargs)
        except anthropic.AuthenticationError as exc:
            raise LLMError("Anthropic rejected the configured credentials.") from exc
        except anthropic.PermissionDeniedError as exc:
            raise LLMError("The Anthropic credentials lack permission for this request.") from exc
        except anthropic.NotFoundError as exc:
            raise LLMError(f"Anthropic model '{self.model}' was not found.") from exc
        except anthropic.RateLimitError as exc:
            raise LLMError("Anthropic rate limit reached; retries were exhausted.") from exc
        except anthropic.BadRequestError as exc:
            raise LLMError(f"Anthropic rejected the request: {exc.message}") from exc
        except anthropic.APIStatusError as exc:
            raise LLMError(f"Anthropic API error ({exc.status_code}).") from exc
        except anthropic.APIConnectionError as exc:
            raise LLMError("Could not reach the Anthropic API (network error or timeout).") from exc

        if response.stop_reason == "refusal":
            raise LLMError("The model declined to answer this request.")
        if response.stop_reason == "max_tokens":
            raise LLMError("The model's response was cut off before the structured output completed.")
        parsed = response.parsed_output
        if parsed is None:
            raise LLMError("The model returned no structured output.")
        usage = response.usage
        return LLMResult(
            parsed=parsed,
            model=response.model,
            usage={
                "input_tokens": usage.input_tokens,
                "output_tokens": usage.output_tokens,
                "cache_read_input_tokens": getattr(usage, "cache_read_input_tokens", None) or 0,
            },
        )
