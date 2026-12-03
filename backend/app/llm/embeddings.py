"""Embedding abstraction.

`HashingEmbedder` is the default: a deterministic, local, signed feature-hashing
embedder over words and word pairs. It captures lexical similarity (not deep
semantics), needs no API key, and gives identical vectors on every machine.
An OpenAI-compatible embedder can be swapped in for semantic vectors.
"""

from __future__ import annotations

import math
import re
import zlib
from abc import ABC, abstractmethod
from collections import Counter

import httpx

from app.config import EMBEDDING_DIMENSIONS, Settings
from app.errors import LLMError

_TOKEN = re.compile(r"[a-z0-9]+")
_CAMEL = re.compile(r"(?<=[a-z0-9])(?=[A-Z])")
_STOPWORDS = frozenset(
    "a an and are as at be but by for from has have he her his i if in into is it its of on or "
    "our so than that the their them then there these they this to was we were what when where "
    "which who why will with would you your did do does not no can could should about how".split()
)


def tokenize(text: str) -> list[str]:
    spaced = _CAMEL.sub(" ", text[:20000])
    return [t for t in _TOKEN.findall(spaced.lower()) if t not in _STOPWORDS and len(t) < 40]


class Embedder(ABC):
    name: str

    @abstractmethod
    def embed(self, texts: list[str]) -> list[list[float]]: ...


class HashingEmbedder(Embedder):
    def __init__(self, dimensions: int = EMBEDDING_DIMENSIONS):
        self.dimensions = dimensions
        self.name = f"hashing-v1-{dimensions}"

    def _vector(self, text: str) -> list[float]:
        tokens = tokenize(text)
        features: Counter[str] = Counter(tokens)
        for a, b in zip(tokens, tokens[1:]):
            features[f"{a}_{b}"] += 0.5
        vec = [0.0] * self.dimensions
        for feature, count in features.items():
            data = feature.encode()
            index = zlib.crc32(data) % self.dimensions
            sign = 1.0 if zlib.crc32(b"sign:" + data) & 1 else -1.0
            vec[index] += sign * (1.0 + math.log(count))
        norm = math.sqrt(sum(x * x for x in vec))
        return [x / norm for x in vec] if norm else vec

    def embed(self, texts: list[str]) -> list[list[float]]:
        return [self._vector(t) for t in texts]


class OpenAICompatibleEmbedder(Embedder):
    def __init__(self, settings: Settings, transport: httpx.BaseTransport | None = None):
        self.name = settings.embedding_model
        headers = {}
        if settings.openai_api_key:
            headers["Authorization"] = f"Bearer {settings.openai_api_key.get_secret_value()}"
        self._http = httpx.Client(
            base_url=settings.openai_base_url.rstrip("/"), headers=headers, timeout=60, transport=transport
        )

    def embed(self, texts: list[str]) -> list[list[float]]:
        vectors: list[list[float]] = []
        for start in range(0, len(texts), 96):
            batch = [t[:8000] or " " for t in texts[start : start + 96]]
            try:
                response = self._http.post(
                    "/embeddings",
                    json={"model": self.name, "input": batch, "dimensions": EMBEDDING_DIMENSIONS},
                )
                response.raise_for_status()
                data = sorted(response.json()["data"], key=lambda d: d["index"])
            except (httpx.HTTPError, KeyError, ValueError) as exc:
                raise LLMError("The embedding endpoint request failed.") from exc
            vectors.extend(d["embedding"] for d in data)
        if any(len(v) != EMBEDDING_DIMENSIONS for v in vectors):
            raise LLMError(f"Embedding model must return {EMBEDDING_DIMENSIONS}-dimensional vectors.")
        return vectors


def cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0
