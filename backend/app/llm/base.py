"""Provider-neutral LLM contract.

Every call returns a validated Pydantic object - agents never parse free text.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any, Generic, TypeVar

from pydantic import BaseModel

T = TypeVar("T", bound=BaseModel)

Message = dict[str, str]  # {"role": "user" | "assistant", "content": "..."}


@dataclass
class LLMResult(Generic[T]):
    parsed: T
    model: str
    usage: dict[str, Any] = field(default_factory=dict)


class LLMClient(ABC):
    provider: str
    model: str

    @abstractmethod
    def structured(
        self,
        *,
        system: str,
        messages: list[Message],
        schema: type[T],
        max_tokens: int | None = None,
        temperature: float | None = None,
    ) -> LLMResult[T]:
        """Return an instance of `schema`, or raise `LLMError`. `temperature` is a hint for creative tasks."""
