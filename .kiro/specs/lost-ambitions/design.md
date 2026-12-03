# Design: Lost ambitions

## Overview

Discover unfinished plans and classify them by what the record shows.

## Components

| Concern | Module |
|---|---|
| Sources and agent | `backend/app/agents/ambition_detector.py` |
| Roadmap parsing | `roadmap_sections`, `roadmap_items` |
| Status from the record | `issue_status`, `_resolving` |
| Reconcile | `orchestrator.reconcile` (ambition_status conflicts) |
| Marker collection | `ingestion/code_analysis.py::scan_markers` |
| Storage | `ambitions` + `analysis_claims` / `claim_evidence` |
| Endpoint | `GET /api/repositories/{id}/ambitions` |
| Screen | `frontend/src/app/ghost/[id]/ambitions/view.tsx` (status distribution strip, archive grouped by status, detail panel) |

## Origins

readme_roadmap, documentation, todo_comment, issue, unmerged_pull_request, milestone,
partial_implementation.

## Evidence relations

`proposes` (where the plan was stated), `implements` (work on it), `contradicts`.

## Why "closed" is not "done"

GitHub sets `state_reason: completed` on every ordinary close, including spam and stale
issues. Completion therefore requires a RESOLVES or IMPLEMENTS edge from a commit or merged
pull request. This was found on a real repository and is covered by a regression test.

## Testing

`test_ambition_classification_follows_the_record`,
`test_a_closed_issue_is_not_assumed_to_be_implemented`, and the ambition conflict in
`test_llm_findings_are_validated_reconciled_and_fabrications_dropped`.
