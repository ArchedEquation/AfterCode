"""Environment-driven configuration. No secret ever has a default value."""

from __future__ import annotations

import os
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

EMBEDDING_DIMENSIONS = 384
"""Fixed vector width. The pgvector column and every embedder must agree on it."""


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    environment: Literal["development", "test", "production"] = "development"
    log_level: str = "INFO"

    # --- storage ---------------------------------------------------------
    # PostgreSQL + pgvector is the intended store (docker compose sets it).
    # SQLite is the zero-dependency fallback for machines without Docker.
    database_url: str = "sqlite:///./.data/aftercode.db"
    data_dir: Path = Path("./.data")
    keep_clones: bool = False

    # --- GitHub ----------------------------------------------------------
    github_token: SecretStr | None = None
    github_api_url: str = "https://api.github.com"
    github_max_pages: int = 10
    github_max_pages_unauthenticated: int = 3
    github_rate_limit_max_wait_seconds: int = 30
    github_cache_ttl_seconds: int = 0

    # --- resource limits -------------------------------------------------
    max_repo_size_mb: int = 500
    max_commits: int = 20000
    clone_timeout_seconds: int = 600
    max_source_files: int = 3000
    max_source_file_bytes: int = 300_000
    max_todo_evidence: int = 400

    # --- LLM -------------------------------------------------------------
    # auto: Anthropic if credentials are present, else an OpenAI-compatible
    # endpoint if configured, else "none" (deterministic evidence-only mode).
    llm_provider: Literal["auto", "anthropic", "openai", "none"] = "auto"
    anthropic_api_key: SecretStr | None = None
    anthropic_model: str = "claude-opus-5-5"
    anthropic_refusal_fallback: bool = True
    llm_effort: Literal["low", "medium", "high", "xhigh", "max"] = "medium"
    openai_api_key: SecretStr | None = None
    openai_base_url: str = "https://api.openai.com/v1"
    openai_model: str = ""
    # Sent as `reasoning_effort` when set. Reasoning models can otherwise spend the whole
    # output budget thinking and return no answer; "low" is usually right for extraction work.
    openai_reasoning_effort: Literal["", "low", "medium", "high"] = ""
    llm_timeout_seconds: float = 300.0
    llm_max_output_tokens: int = 16000
    agent_context_char_budget: int = 140_000
    chat_history_turns: int = 8
    chat_retrieval_k: int = 12

    # --- embeddings ------------------------------------------------------
    # "hashing" is a local, deterministic lexical embedder (no API needed).
    embedding_provider: Literal["hashing", "openai"] = "hashing"
    embedding_model: str = "text-embedding-3-small"
    max_embedded_commits: int = 1500

    # --- background work -------------------------------------------------
    task_backend: Literal["inline", "celery"] = "inline"
    redis_url: str = "redis://localhost:6379/0"

    cors_origins: list[str] = Field(default_factory=lambda: ["http://localhost:3000"])

    @property
    def is_sqlite(self) -> bool:
        return self.database_url.startswith("sqlite")

    @property
    def clones_dir(self) -> Path:
        return self.data_dir / "repos"

    @property
    def github_cache_dir(self) -> Path:
        return self.data_dir / "github-cache"

    def resolved_llm_provider(self) -> Literal["anthropic", "openai", "none"]:
        if self.llm_provider != "auto":
            return self.llm_provider
        if self.anthropic_api_key or os.environ.get("ANTHROPIC_AUTH_TOKEN"):
            return "anthropic"
        if self.openai_api_key and self.openai_model:
            return "openai"
        return "none"


@lru_cache
def get_settings() -> Settings:
    return Settings()
