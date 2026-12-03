# Implementation plan: Lost ambitions

All tasks below are implemented. Backend tasks are covered by the automated test suite; UI tasks were verified in a browser against real repositories.

- [x] 1. Collect sources
  - Roadmap sections and checkbox items
  - Feature requests by label and title
  - Unmerged pull requests, milestones, TODO and stub markers
  - _Requirements: 1.1_
- [x] 2. Classify by the record
  - Issue state plus resolving evidence
  - Roadmap tick and strike-through handling
  - _Requirements: 2.1, 2.2, 2.3, 2.5_
- [x] 3. Reconcile agent output
  - Apply recorded status, keep the conflict and contradicting evidence
  - _Requirements: 2.4_
- [x] 4. Store ambitions
  - Ambition, claim and typed evidence links
  - _Requirements: 1.2_
- [x] 5. Ambitions endpoint
  - Status filter, per-status counts, summary
  - _Requirements: 4.1_
- [x] 6. Lost Ambitions UI
  - Status distribution strip and archive grouped by recorded status
  - Details with evidence and related code
  - Ask-the-ghost handoff
  - _Requirements: 3.2, 4.1, 4.2_
