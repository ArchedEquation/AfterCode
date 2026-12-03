# Design: Historical evidence graph (the Memory Graph)

## Overview

Represent how records relate, with the provenance of every link, and make it explorable.

## Storage

PostgreSQL node and edge tables - no graph database.

- Nodes: `evidence_sources`.
- Edges: `relationships` (`source_evidence_id`, `target_evidence_id`, `relationship_type`,
  `origin`, `basis`, `confidence`), unique per (source, target, type).
- Finding-to-evidence links: `claim_evidence`, projected into the graph at read time.

Supported types: INTRODUCED_BY, DISCUSSED_IN, RESOLVES, REFERENCES, MODIFIES, DEPENDS_ON,
CONTRADICTS, IMPLEMENTS, PROPOSES.

## Components

| Concern | Module |
|---|---|
| Edge extraction | `backend/app/ingestion/relationships.py` |
| Graph assembly, truncation, focus | `backend/app/api/repositories.py::evidence_graph` |
| Record detail | `GET /api/repositories/{id}/evidence/{evidence_id}` |
| Layout | `frontend/src/lib/memory/model.ts` (equal-area year contours, kind wedges divided into recorded facets, region order from thread counts; deterministic Barnes-Hut layout with collision avoidance and year-band constraints; pinning, local re-settle, reset; shortest path and neighbourhood) |
| Rendering | `frontend/src/lib/memory/render.ts` (Canvas 2D: cluster shading, contours and period bands, batched and optionally bundled edges with arrows, particles on focused edges, zoom-tiered labels that avoid records and panels, record and thread picking, minimap) |
| Screen | `frontend/src/components/memory/LivingMemory.tsx` on `frontend/src/app/ghost/[id]/graph/` (full-screen canvas; drag, pin and reset records; three modes; search, filters, path tracing, connections only and expand; record and link inspectors; context menu; minimap) |

## Claim edge mapping

| `claim_evidence.relationship_type` | Graph edge | Direction |
|---|---|---|
| supports | REFERENCES | finding -> evidence |
| discussed_in | DISCUSSED_IN | finding -> evidence |
| implements | IMPLEMENTS | evidence -> finding |
| proposes | PROPOSES | evidence -> finding |
| contradicts | CONTRADICTS | evidence -> finding |

## Node selection

Focus neighbourhood first (two hops), then findings with their strongest evidence, then
evidence by degree, up to `max_nodes`. Only edges with both ends visible are returned.

## Testing

`tests/test_reconstruction.py::test_documented_relationships_only`,
`test_references_to_uncollected_items_create_no_edge`, and the graph assertions in
`tests/test_api.py::test_full_archaeological_investigation_through_the_api`.
