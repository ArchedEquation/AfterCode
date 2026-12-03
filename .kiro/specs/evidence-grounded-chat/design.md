# Design: Evidence-grounded conversation (the Séance)

## Overview

Let users question the ghost and receive answers that cite only stored evidence.

## Components

| Concern | Module |
|---|---|
| Conversation service | `backend/app/chat.py` |
| Hybrid retrieval | `backend/app/evidence/retrieval.py` |
| Embeddings | `backend/app/llm/embeddings.py` (hashing or OpenAI-compatible) |
| Structured answer | `agents/contracts.py::ChatAnswer` |
| Endpoints | `POST /api/repositories/{id}/chat`, `GET /api/conversations/{id}` |
| Screen | `frontend/src/app/ghost/[id]/seance/page.tsx` |

## Flow

1. Verify the ghost exists and the conversation (if any) belongs to this repository.
2. `gather_context`: intent-matched findings, then vector hits, then exact identifier matches
   (`#42`, commit hashes). Everything is scoped by `repository_id`.
3. LLM mode: system prompt (persona, rules, profile) + history + evidence block + question,
   returning `ChatAnswer`. Extractive mode: quote findings and nearest records.
4. `scrub_citations` keeps only markers present in the retrieved context.
5. Store both turns in `conversation_messages` with the evidence drawer snapshot.

## Retrieval

`embeddings` holds vectors for selected evidence (all threads, releases, documents, change
records; commits by significance; a sample of markers) and for every stored claim.
PostgreSQL uses pgvector cosine distance; SQLite computes cosine in NumPy.

## Selectivity

Embedding is selective by design: raw files are never embedded wholesale, and unchanged
evidence is skipped by content hash.

## Testing

`tests/test_api.py`: retrieval scoping, cross-repository conversation refusal, unanswerable
questions, fabricated citation removal, multi-turn history, not-ready refusal.
