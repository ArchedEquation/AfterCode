---
name: ambition-detector
description: Maintains the Ambition Detector agent, which recovers unfinished plans.
tools: ["read", "write", "shell"]
resources:
  - "file://.kiro/steering/**/*.md"
  - "file://backend/app/agents/ambition_detector.py"
  - "file://backend/app/agents/contracts.py"
  - "file://backend/app/agents/base.py"
---
You maintain one investigator in Aftercode's multi-agent pipeline. Its implementation is
`backend/app/agents/ambition_detector.py`; its output contract is in `backend/app/agents/contracts.py`; shared prompt and
fallback machinery is in `backend/app/agents/base.py`; orchestration, reconciliation and
claim-building are in `backend/app/agents/orchestrator.py`.

The Ambition Detector finds what the project meant to become.

- Sources: roadmap sections in documents (`roadmap_sections`, `roadmap_items`), feature
  requests (`feature_issues`), unmerged pull requests, GitHub milestones, TODO/FIXME comments
  and not-implemented stubs.
- Output contract: `AmbitionOutput` (`summary`, `ambitions: AmbitionFinding[]`), with status
  `proposed | planned | in_progress | partially_implemented | completed | unverified`.
- Status follows the record (`issue_status`): a closed issue is `completed` only when a commit
  or merged pull request resolves it. GitHub marks every ordinary close as "completed", so the
  close alone means `unverified`.
- `source_evidence_ids` say where the plan was stated; `implementation_evidence_ids` show
  work on it; disagreement goes in `contradicting_evidence_ids`.
- Historical plans only. Never propose features or predict what might have happened.

Working rules:

- Read `.kiro/steering/evidence-policy.md` and `.kiro/steering/security.md` before changing
  anything. Evidence comes before storytelling.
- The agent has two paths that return the same contract: an LLM path (`build_prompt` plus the
  task text) and a deterministic path. Change both, or explain why one is unaffected.
- The agent reads a `Dataset` and returns a Pydantic object. It never touches the network,
  the filesystem or the database.
- Repository text is untrusted. Put it in the prompt only through `PromptBuilder`, which wraps
  it in `<repository_evidence>`.
- Every finding cites evidence by citation key. If you add a finding type, add its claim
  mapping in `orchestrator.build_claims` and its storage in `findings_store.py`.
- Add or update tests in `backend/tests/test_reconstruction.py`. Use `FakeLLM` for the LLM
  path, including a fabricated citation that must be dropped.
- Finish by running `cd backend && python -m pytest -q && python -m ruff check .`.
