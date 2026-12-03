# Design: Historical reconstruction (the Memory Archive)

## Overview

Normalize raw records into one event model and reconstruct the project's chronology.

## Components

| Concern | Module |
|---|---|
| Common event model and evidence drafts | `backend/app/ingestion/normalize.py` |
| Dependency diffs, structure changes, significance, activity, gaps | `backend/app/ingestion/history.py` |
| Persistence (evidence upsert, events, contributors) | `backend/app/ingestion/persist.py` |
| Historian agent | `backend/app/agents/historian.py` |
| Date reconciliation | `backend/app/agents/orchestrator.py::reconcile` |
| Endpoint | `GET /api/repositories/{id}/timeline` |
| Screen | `frontend/src/app/ghost/[id]/archive/page.tsx` |

## Model

`EventDraft` mirrors the common model (`event_id`, `repository_id`, `event_type`, `timestamp`,
`actor`, `title`, `description`, `references`, `source_url`). Events are stored in
`historical_events` and point at `evidence_sources` by `evidence_id`.

Each evidence source has a stable citation key (`external_id`), unique per repository.

## Significance

`score_commit` ranks commits 0..1 from churn, dependency or structure changes, tags, message
keywords and issue references. It orders timelines and bounds what agents read; it is a
ranking heuristic, not a claim.

## Derived facts

- Dependency changes: manifests are parsed at each touching commit and its parent, then diffed.
- Structure changes: directories that appear, vanish or exchange files, from `--summary` data.
- Inactivity gaps: consecutive commits at least 120 days apart.

All three are computed, never inferred by a model.

## Testing

`tests/test_reconstruction.py` (event types, ordering, identifiers, contributor grouping,
idempotent re-ingestion, Historian output) and `tests/test_ingestion_units.py` (history functions).
