# Implementation plan: Ghost identity

All tasks below are implemented. Backend tasks are covered by the automated test suite; UI tasks were verified in a browser against real repositories.

- [x] 1. Narrative Curator
  - LLM prompt built from upstream findings
  - Deterministic identity from recorded facts
  - _Requirements: 1.1, 1.2_
- [x] 2. Restrict and validate citations
  - `allowed_keys` validator
  - Scrub unresolved inline citations
  - Exclude unsupported attributes
  - _Requirements: 1.3, 1.4_
- [x] 3. Persist the profile
  - Ghost row, attribute claims, analysis record
  - _Requirements: 1.1, 3.1_
- [x] 4. Ghost endpoint
  - Attach claims and resolve biography citations
  - _Requirements: 2.1, 2.2_
- [x] 5. Regeneration
  - `analysis_only` and `force` on the ingest endpoint
  - _Requirements: 4.1, 4.2_
- [x] 6. Ghost Identity UI
  - Hero, statistics, method notice
  - Attribute cards with evidence
  - Cited biography, turning points, architecture, contributors
  - _Requirements: 2.1, 2.2, 3.1_

- [x] 7. Ghost persona (Persona Curator)
  - Dossier of validated facts with citation keys; `PersonaOutput` contract
  - Validation: unsupported traits marked interpretation, unsupported facts withheld, generic or taken names refused
  - Versioned persistence in `ghost_personas`; name kept across re-analysis; revisions keep earlier names
  - Identity screen: meeting the ghost, character, defining moments; report section
  - _Tests: `backend/tests/test_persona.py`_
