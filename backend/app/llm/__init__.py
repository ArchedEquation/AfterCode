"""LLM and embedding factories. Providers are chosen entirely by configuration."""

from __future__ import annotations

from functools import lru_cache

from app.config import get_settings
from app.llm.base import LLMClient, LLMResult
from app.llm.embeddings import Embedder, HashingEmbedder, OpenAICompatibleEmbedder

__all__ = ["LLMClient", "LLMResult", "Embedder", "get_llm", "get_embedder", "analysis_mode"]


@lru_cache
def get_llm() -> LLMClient | None:
    """The configured LLM, or None when running in deterministic evidence-only mode."""
    settings = get_settings()
    provider = settings.resolved_llm_provider()
    if provider == "anthropic":
        from app.llm.anthropic_provider import AnthropicLLM

        return AnthropicLLM(settings)
    if provider == "openai":
        from app.llm.openai_compatible import OpenAICompatibleLLM

        return OpenAICompatibleLLM(settings)
    return None


@lru_cache
def get_embedder() -> Embedder:
    settings = get_settings()
    if settings.embedding_provider == "openai":
        return OpenAICompatibleEmbedder(settings)
    return HashingEmbedder()


def analysis_mode() -> dict[str, str | None]:
    llm = get_llm()
    if llm is None:
        return {"mode": "deterministic", "provider": None, "model": None}
    return {"mode": "llm", "provider": llm.provider, "model": llm.model}
