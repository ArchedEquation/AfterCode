# Implementation plan: Evidence-grounded conversation (the Séance)

All tasks below are implemented. Backend tasks are covered by the automated test suite; UI tasks were verified in a browser against real repositories.

- [x] 1. Embedding index
  - Selective evidence embedding with content-hash skip
  - Claim embeddings after validation
  - _Requirements: 1.1_
- [x] 2. Scoped hybrid retrieval
  - Vector search per repository (pgvector or NumPy)
  - Exact identifier boosts
  - _Requirements: 1.1, 4.1_
- [x] 3. Conversation service
  - Context assembly and intent matching
  - LLM answer with structured output
  - Citation scrubbing and evidence drawer
  - _Requirements: 1.2, 1.3, 1.4, 2.1, 2.2_
- [x] 4. History and isolation
  - Stored turns, ordered retrieval
  - Reject foreign or unknown conversation ids
  - _Requirements: 3.1, 3.2, 3.3_
- [x] 5. Prompt safety
  - Evidence wrapped as untrusted data
  - Persona rules against impersonation
  - _Requirements: 4.2, 4.3_
- [x] 6. Evidence-only answers
  - Quoted findings and records
  - Fallback on model failure
  - _Requirements: 5.1, 5.2_
- [x] 7. Séance UI
  - Suggested questions, multi-turn thread
  - Inline citation chips and evidence drawer
  - Grounding and uncertainty indicators
  - _Requirements: 1.4, 2.2, 3.1_

- [x] 7. Persona-conditioned séance
  - Intent classification with intent-specific guidance; follow-up resolution with carried records
  - Persona voice under unchanged evidence rules; assistant phrases removed; explicit record mentions linked when retrieved
  - Suggested questions in categories, built from the repository's record
  - Evaluation pipeline with a verified test set (`backend/app/evaluation`, `docs/evaluation.md`)
  - _Tests: `backend/tests/test_persona.py`, `backend/tests/test_evaluation.py`_
