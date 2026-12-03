# Design: Ghost identity

## Overview

Generate the repository's reconstructed identity strictly from validated findings.

## Components

| Concern | Module |
|---|---|
| Narrative Curator | `backend/app/agents/narrative_curator.py` |
| Allowed citations | `narrative_curator.allowed_keys` |
| Inline citation scrubbing | `orchestrator.scrub_citations` |
| Storage | `backend/app/agents/findings_store.py` -> `ghost_profiles`, `analysis_claims` |
| Endpoint | `GET /api/repositories/{id}/ghost` |
| Screen | `frontend/src/app/ghost/[id]/page.tsx` |

## Data

`ghost_profiles` holds the text fields; `personality_metadata` holds attributes (each with
its `claim_id`), turning points, the Architect's and Contributor Analyst's stored findings,
summaries and the analysis record (mode, per-agent status, conflicts, excluded count).

Every attribute is an `analysis_claims` row with `subject_type = "ghost"` and evidence links.

## Restriction on the curator

The curator synthesises; it may not introduce facts. Its validator instance is built with
`allowed_keys`: evidence already cited by the other agents plus the repository record and
README records. Any other key is dropped even if it exists.

## Evidence-only mode

Without a model the identity is assembled from recorded facts and upstream findings
(description, counts, dates, summaries). It is labelled as such in the UI and the report.

## Testing

`tests/test_reconstruction.py::test_full_investigation_persists_traceable_findings` and
`test_llm_findings_are_validated_reconciled_and_fabrications_dropped`.
