---
inclusion: always
---

# Architecture constraints

A modular monolith: one FastAPI backend, one Next.js frontend, one database. No microservices.

## Stack

- **Backend:** Python 3.12+, FastAPI, Pydantic v2, SQLAlchemy 2, Alembic, LangGraph, httpx.
- **Database:** PostgreSQL + pgvector (source of truth, Docker Compose). SQLite is a supported
  zero-dependency fallback; every model and migration must run on both.
- **Jobs:** Celery + Redis (`TASK_BACKEND=celery`) or an in-process thread pool (`inline`).
- **LLM:** provider-neutral `LLMClient` (`app/llm/base.py`). Anthropic via the official SDK;
  any OpenAI-compatible endpoint via httpx; or none.
- **Frontend:** Next.js (App Router, Cache Components), React 19, TypeScript, Tailwind v4,
  Motion. The Living Memory is a custom Canvas 2D engine (`frontend/src/lib/memory/`); no graph or
  chart libraries.

## Layout

```
backend/app/
  github/        URL validation, REST client (rate limits, retries, cache)
  ingestion/     git_repo, code_analysis, dependencies, history, normalize,
                 relationships, persist, pipeline
  agents/        contracts, dataset, base, six investigating agents, persona_curator,
                 orchestrator, findings_store
  persona.py     the ghost's persona: creation, versioned revisions, persistence
  evaluation/    verified test set and metrics (python -m app.evaluation)
  evidence/      validator (deterministic), retrieval (repo-scoped hybrid search)
  llm/           provider abstraction + embeddings
  api/           REST routers and serializers
  chat.py        the séance
  report.py      Markdown report
frontend/src/
  app/           routes; app/api/[...path]/route.ts proxies to the backend
  components/    shell, evidence drawer, ghost, archive landscape, memory/ (Living Memory UI)
  lib/           typed API client, entity vocabulary, formatting, memory/ (model + renderer)
```

## Data flow (do not reorder)

URL → validate → collect (git + GitHub) → analyse code → **normalize** to the common event model →
build relationships → persist → index → agents (LangGraph) → reconcile → narrative → **validate** →
persist findings → serve.

## Rules

- **Normalization is pure.** `ingestion/normalize.py`, `history.py` and `relationships.py` take data
  in and return drafts: no database, no network. Keep them testable from fixtures.
- **Agents never touch the network, filesystem or database.** They read a `Dataset` and return a
  Pydantic contract. Persistence happens once, in `findings_store.py`.
- **Every agent has two paths**: LLM and deterministic. Both return the same contract. An LLM failure
  degrades to the deterministic path; it never fails the investigation.
- **Relational links, not JSON arrays,** for anything that matters: findings attach to evidence via
  `analysis_claims` + `claim_evidence`; evidence connects to evidence via `relationships`.
- **Graph = PostgreSQL tables.** `evidence_sources` are nodes, `relationships` are edges. No Neo4j.
- **Citation keys are the contract** between ingestion, agents and UI: `commit:<sha10>`, `issue:<n>`,
  `pr:<n>`, `release:<tag>`, `doc:<path>#<anchor>`, `todo:<path>:<line>`, `dep:<sha10>:<path>`,
  `arch:<sha10>`, `module:<path>`, `manifest:<path>`, `milestone:<n>`, `repo:metadata`.
- **Every query that returns evidence filters by `repository_id`.** No exceptions.
- **The browser talks only to the Next.js origin.** Keys live on the backend.
- **Schema changes need an Alembic migration** and must keep `tests/test_api.py::test_migrations_*` green.
- **API contracts are stable.** Changing a response shape means updating `backend/app/schemas.py`
  and `frontend/src/lib/types.ts` together.
- Do not add an agent for a minor operation, and do not add a framework that duplicates one in use.
