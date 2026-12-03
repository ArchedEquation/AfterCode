# Implementation plan: Historical evidence graph (the Memory Graph)

All tasks below are implemented. Backend tasks are covered by the automated test suite; UI tasks were verified in a browser against real repositories.

- [x] 1. Extract references
  - Closing keywords versus plain mentions
  - Merge and squash commit subjects
  - _Requirements: 1.1, 1.2, 1.3_
- [x] 2. Build documented edges
  - Commit, pull request, issue, release, milestone links
  - Change-record and import-graph edges
  - Record a basis for every edge
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 2.1_
- [x] 3. Guard against invented links
  - No edge to uncollected items
  - No temporal-proximity edges
  - _Requirements: 2.2, 2.3_
- [x] 4. Graph endpoint
  - Project claim links as typed edges
  - Filters, focus neighbourhood, node budget, truncation flag
  - _Requirements: 2.4, 3.1, 3.2, 3.3_
- [x] 5. Evidence detail endpoint
  - Content, linked records, citing claims
  - _Requirements: 3.4_
- [x] 6. Memory Graph UI
  - Living Memory: Canvas 2D engine, equal-area year contours, kind wedges and facets, deterministic layout
  - Direct manipulation: drag to pin, local re-settle, reset a record or the whole layout, pins remembered
  - Search, filters (records, threads, evidence class, contributor), key, node count
  - Record panel with threads and findings; path tracing; isolate, expand and collapse; time replay
  - _Requirements: 3.1, 3.2, 3.3, 3.4_
