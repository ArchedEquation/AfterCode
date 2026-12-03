# Design: Decision archaeology (the Decision Chamber)

## Overview

Recover engineering decisions and separate documented decisions from inferred ones.

## Components

| Concern | Module |
|---|---|
| Candidates and agent | `backend/app/agents/decision_archaeologist.py` |
| Discussion linking | `linked_discussions` (documented edges only, one extra hop) |
| Outcome lookup | `_dependency_outcome` |
| Classification reconcile | `orchestrator.reconcile` |
| Storage | `decisions` + `analysis_claims` / `claim_evidence` |
| Endpoint | `GET /api/repositories/{id}/decisions` |
| Screen | `frontend/src/app/ghost/[id]/decisions/page.tsx` |

## Decision types

architecture, dependency, performance, security, api_design, infrastructure,
rejected_alternative, other.

## Evidence relations

`discussed_in` (threads and documents), `implements` (commits and change records),
`contradicts`. These become DISCUSSED_IN, IMPLEMENTS and CONTRADICTS edges in the graph.

## Ordering in the pipeline

The agent runs after the Historian and Architect and receives their findings, so it can
relate decisions to the chronology and structural evolution already established.

## Testing

`test_decisions_are_explicit_only_when_a_discussion_is_linked`,
`test_debated_pull_requests_become_documented_decisions`,
`test_reconcile_downgrades_undocumented_explicit_decisions`.
