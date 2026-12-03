# Implementation plan: Decision archaeology (the Decision Chamber)

All tasks below are implemented. Backend tasks are covered by the automated test suite; UI tasks were verified in a browser against real repositories.

- [x] 1. Candidate extraction
  - Dependency adoption, removal and replacement
  - Structure changes
  - Debated and design-worded threads
  - First CI and container configuration
  - _Requirements: 1.1_
- [x] 2. Link discussions
  - Follow documented edges from implementing commits
  - Classify explicit versus inferred
  - _Requirements: 2.1, 2.2, 2.4_
- [x] 3. Outcomes from later records
  - Later removal or continued declaration of a dependency
  - Exact fallback wording
  - _Requirements: 3.1, 3.2, 3.3_
- [x] 4. Reconcile and store
  - Downgrade unsupported explicit decisions
  - Persist decision, claim and typed evidence links
  - _Requirements: 1.2, 1.3, 2.3_
- [x] 5. Decisions endpoint
  - Search, type and classification filters, pagination
  - _Requirements: 4.1_
- [x] 6. Decision Chamber UI
  - Expandable case files with evidence
  - Filters and search
  - Ask-the-ghost handoff
  - _Requirements: 4.1, 4.2, 4.3_
