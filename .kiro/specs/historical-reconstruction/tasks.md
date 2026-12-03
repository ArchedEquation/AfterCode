# Implementation plan: Historical reconstruction (the Memory Archive)

All tasks below are implemented. Backend tasks are covered by the automated test suite; UI tasks were verified in a browser against real repositories.

- [x] 1. Normalize records
  - Evidence drafts with citation keys and real source URLs
  - Events for all eleven supported types
  - Contributor grouping without storing emails
  - _Requirements: 1.1, 1.2_
- [x] 2. Derive history facts
  - Dependency diffs across manifest history
  - Directory appearance, removal and moves
  - Commit significance, monthly activity, inactivity gaps
  - _Requirements: 1.1, 2.4, 3.1_
- [x] 3. Persist idempotently
  - Upsert evidence by citation key
  - Rebuild events, contributors and artifacts
  - _Requirements: 1.3_
- [x] 4. Timeline endpoint
  - Pagination, type and significance filters, search, ordering
  - Milestones with claims, activity histogram, type counts
  - _Requirements: 2.1, 2.2, 2.3, 2.4_
- [x] 5. Historian agent
  - LLM prompt within the character budget
  - Deterministic milestones from recorded facts
  - _Requirements: 3.1, 3.2_
- [x] 6. Reconcile dates
  - Replace milestone dates that disagree with cited evidence
  - Record the conflict
  - _Requirements: 3.3_
- [x] 7. Memory Archive UI
  - Activity chart with turning-point markers
  - Milestone list with evidence access
  - Filterable, paginated event record
  - _Requirements: 2.1, 2.2, 2.3, 3.4_
