# Design: Repository ingestion (the Summoning Chamber)

## Overview

Accept a public GitHub repository, collect its historical records safely, and report real progress.

## Components

| Concern | Module |
|---|---|
| URL validation | `backend/app/github/url.py` |
| GitHub REST (auth, pagination, retries, rate limits, disk cache) | `backend/app/github/client.py` |
| Git access (bare clone, log parsing, blob reader) | `backend/app/ingestion/git_repo.py` |
| Tree inspection, tree-sitter imports/symbols, markers | `backend/app/ingestion/code_analysis.py` |
| Manifest parsers | `backend/app/ingestion/dependencies.py` |
| Pipeline, stages, progress, recovery | `backend/app/ingestion/pipeline.py` |
| Job dispatch (Celery or inline) | `backend/app/tasks.py`, `backend/app/worker.py` |
| Endpoints | `POST /api/repositories`, `POST /{id}/ingest`, `GET /{id}/status` |
| Screen | `frontend/src/components/SummoningChamber.tsx` |

## Stages

1. `connect` - validate with GitHub, size check, bare clone, commit count.
2. `collect` - commit log, tags, issues, pull requests, releases, milestones, comments.
3. `architecture` - tree analysis, dependency history, structure-change detection.
4. `contributors` - review comments, author mapping, normalization, relationships, persist, index.
5. `ambitions` - the four parallel agents.
6. `manifest` - decision agent, reconciliation, narrative, validation, persist.

Progress is written by `Progress` in short transactions so polling always sees the truth.

## Safety

`git` runs with an argument list, credential helpers disabled, file/ext protocols denied, and
a bare clone (no checkout, no hooks). Symlinks and submodules are skipped. Blobs are read
through `git cat-file --batch` with size caps.

## Duplicate prevention

`repositories.github_id` is unique. Starting a run is a compare-and-set on `status`.
Evidence is upserted by citation key so re-ingestion keeps ids stable.

## Error handling

`AppError` subclasses map to the uniform error envelope. `run_pipeline` never raises: failures
are recorded on the repository row and the clone is removed in `finally`.

## Testing

`tests/test_ingestion_units.py` (URL parsing, client behaviour, git parsing, manifests) and
`tests/test_api.py` (full workflow, failures, rate limits, oversize, duplicates, recovery).
