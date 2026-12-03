"""Selective embedding index and repository-scoped hybrid retrieval.

Every query is filtered by `repository_id` first - one ghost can never retrieve
another repository's evidence. Ranking blends vector similarity with exact
identifier matches (issue numbers, commit hashes, file names in the question).
"""

from __future__ import annotations

import re
import uuid
from dataclasses import dataclass

import numpy as np
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.config import Settings, get_settings
from app.llm.embeddings import Embedder, tokenize
from app.models import AnalysisClaim, Embedding, EvidenceSource

# Sources always indexed; commits and TODO markers are sampled by prominence.
_ALWAYS = (
    "issue", "pull_request", "release", "document", "dependency_change",
    "architecture_change", "manifest", "module", "milestone", "repository",
)
# Conversational filler that appears in questions but names nothing in a repository.
_GENERIC = frozenset(
    "like tell know think want please give show explain describe much many more most some thing "
    "things really just also make made done got get say said happened happen ever any all one "
    "ghost repository project software code favourite favorite".split()
)
_NUMBER = re.compile(r"#(\d{1,6})\b")
_SHA = re.compile(r"\b[0-9a-f]{7,40}\b")


@dataclass
class Retrieved:
    evidence: EvidenceSource | None
    claim: AnalysisClaim | None
    score: float


def _embed_text(title: str, content: str) -> str:
    return f"{title}\n{content[:2400]}"


def index_evidence(session: Session, repository_id: uuid.UUID, embedder: Embedder,
                   settings: Settings | None = None) -> int:
    """Embed selected evidence. Rows whose content hash is unchanged are skipped."""
    settings = settings or get_settings()
    rows = session.execute(
        select(EvidenceSource.id, EvidenceSource.source_type, EvidenceSource.title,
               EvidenceSource.content, EvidenceSource.content_hash, EvidenceSource.meta)
        .where(EvidenceSource.repository_id == repository_id)
    ).all()
    commits = sorted(
        (r for r in rows if r.source_type == "commit"),
        key=lambda r: -(r.meta or {}).get("significance", 0),
    )[: settings.max_embedded_commits]
    selected = [r for r in rows if r.source_type in _ALWAYS] + commits
    selected += [r for r in rows if r.source_type == "todo"][:300]

    current = {
        eid: (digest, model)
        for eid, digest, model in session.execute(
            select(Embedding.evidence_id, Embedding.content_hash, Embedding.model).where(
                Embedding.repository_id == repository_id, Embedding.evidence_id.is_not(None)
            )
        )
    }
    wanted = {r.id for r in selected}
    stale = [eid for eid in current if eid not in wanted]
    todo = [r for r in selected if current.get(r.id) != (r.content_hash, embedder.name)]
    for chunk_start in range(0, len(stale), 500):
        session.execute(delete(Embedding).where(Embedding.evidence_id.in_(stale[chunk_start:chunk_start + 500])))
    replace = [r.id for r in todo if r.id in current]
    for chunk_start in range(0, len(replace), 500):
        session.execute(delete(Embedding).where(Embedding.evidence_id.in_(replace[chunk_start:chunk_start + 500])))
    for start in range(0, len(todo), 256):
        batch = todo[start : start + 256]
        vectors = embedder.embed([_embed_text(r.title, r.content) for r in batch])
        session.add_all(
            Embedding(repository_id=repository_id, evidence_id=r.id, content_hash=r.content_hash,
                      model=embedder.name, embedding=vec)
            for r, vec in zip(batch, vectors)
        )
        session.flush()
    return len(todo)


def index_claims(session: Session, repository_id: uuid.UUID, embedder: Embedder) -> int:
    claims = session.execute(
        select(AnalysisClaim).where(AnalysisClaim.repository_id == repository_id)
    ).scalars().all()
    if not claims:
        return 0
    vectors = embedder.embed([c.claim_text for c in claims])
    session.add_all(
        Embedding(repository_id=repository_id, claim_id=c.id, content_hash="claim",
                  model=embedder.name, embedding=vec)
        for c, vec in zip(claims, vectors)
    )
    session.flush()
    return len(claims)


def _vector_candidates(session: Session, repository_id: uuid.UUID, query_vec: list[float],
                       limit: int) -> list[tuple[uuid.UUID | None, uuid.UUID | None, float]]:
    if session.get_bind().dialect.name == "postgresql":
        distance = Embedding.embedding.op("<=>")(query_vec)  # pgvector cosine distance
        rows = session.execute(
            select(Embedding.evidence_id, Embedding.claim_id, distance.label("d"))
            .where(Embedding.repository_id == repository_id)
            .order_by(distance)
            .limit(limit)
        ).all()
        return [(e, c, 1.0 - float(d)) for e, c, d in rows]
    rows = session.execute(
        select(Embedding.evidence_id, Embedding.claim_id, Embedding.embedding).where(
            Embedding.repository_id == repository_id
        )
    ).all()
    if not rows:
        return []
    matrix = np.asarray([r[2] for r in rows], dtype=np.float32)
    q = np.asarray(query_vec, dtype=np.float32)
    norms = np.linalg.norm(matrix, axis=1) * (np.linalg.norm(q) or 1.0)
    scores = (matrix @ q) / np.where(norms == 0, 1.0, norms)
    order = np.argsort(-scores)[:limit]
    return [(rows[i][0], rows[i][1], float(scores[i])) for i in order]


def content_terms(query: str) -> set[str]:
    """The words of a question that could actually name something in a repository."""
    return {t for t in tokenize(query) if len(t) >= 3 and t not in _GENERIC}


def retrieve(session: Session, repository_id: uuid.UUID, query: str, embedder: Embedder,
             *, k: int = 12, lexical_gate: bool = False) -> list[Retrieved]:
    """Top-k evidence and claims for a question, scoped to one repository.

    With `lexical_gate`, a hit must share at least one content word with the question (or match
    an identifier in it). Hashed vectors always return *some* nearest neighbour; the gate is what
    lets the ghost recognise that the records do not cover a question at all.
    """
    query_vec = embedder.embed([query])[0]
    scores: dict[tuple[str, uuid.UUID], float] = {}
    for evidence_id, claim_id, score in _vector_candidates(session, repository_id, query_vec, k * 4):
        if evidence_id is not None:
            scores[("evidence", evidence_id)] = score
        elif claim_id is not None:
            scores[("claim", claim_id)] = score

    # Exact identifiers in the question outrank fuzzy similarity.
    keys: list[str] = []
    for number in _NUMBER.findall(query):
        keys += [f"issue:{number}", f"pr:{number}"]
    for sha in _SHA.findall(query.lower()):
        keys.append(f"commit:{sha[:10]}")
    if keys:
        for eid in session.execute(
            select(EvidenceSource.id).where(
                EvidenceSource.repository_id == repository_id, EvidenceSource.external_id.in_(keys)
            )
        ).scalars():
            scores[("evidence", eid)] = scores.get(("evidence", eid), 0.0) + 1.0

    terms = set(tokenize(query))
    evidence_ids = [i for (kind, i) in scores if kind == "evidence"]
    claim_ids = [i for (kind, i) in scores if kind == "claim"]
    evidence = {
        e.id: e
        for e in session.execute(
            select(EvidenceSource).where(
                EvidenceSource.repository_id == repository_id, EvidenceSource.id.in_(evidence_ids)
            )
        ).scalars()
    } if evidence_ids else {}
    claims = {
        c.id: c
        for c in session.execute(
            select(AnalysisClaim).where(
                AnalysisClaim.repository_id == repository_id, AnalysisClaim.id.in_(claim_ids)
            )
        ).scalars()
    } if claim_ids else {}

    required = content_terms(query) if lexical_gate else None

    def relevant(text: str, score: float) -> bool:
        if required is None or score >= 1.0:  # identifier matches always count
            return True
        return bool(required & set(tokenize(text)))

    results: list[Retrieved] = []
    for (kind, ident), score in scores.items():
        if kind == "evidence" and ident in evidence:
            row = evidence[ident]
            if not relevant(f"{row.title} {row.content[:3000]}", score):
                continue
            overlap = len(terms & set(tokenize(row.title))) / (len(terms) or 1)
            results.append(Retrieved(row, None, score + 0.25 * overlap))
        elif kind == "claim" and ident in claims:
            if relevant(claims[ident].claim_text, score):
                results.append(Retrieved(None, claims[ident], score))
    results.sort(key=lambda r: -r.score)
    return results[:k]
