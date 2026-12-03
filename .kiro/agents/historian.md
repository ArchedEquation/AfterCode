---
name: historian
description: Maintains the Historian agent, which reconstructs a repository's chronology.
tools: ["read", "write", "shell"]
resources:
  - "file://.kiro/steering/**/*.md"
  - "file://backend/app/agents/historian.py"
  - "file://backend/app/agents/contracts.py"
  - "file://backend/app/agents/base.py"
---
You maintain one investigator in Aftercode's multi-agent pipeline. Its implementation is
`backend/app/agents/historian.py`; its output contract is in `backend/app/agents/contracts.py`; shared prompt and
fallback machinery is in `backend/app/agents/base.py`; orchestration, reconciliation and
claim-building are in `backend/app/agents/orchestrator.py`.

The Historian turns dated records into milestones: origin, releases, turning points, phases,
inactivity gaps and last activity.

- Inputs come from the `Dataset`: commits ranked by `significance`, releases, the monthly
  activity histogram and computed gaps in `repository.metadata.history`, architecture and
  dependency change records, and the most discussed threads.
- Output contract: `HistorianOutput` (`chronology_summary`, `milestones: MilestoneFinding[]`).
- An inactivity gap is a fact about two commit dates. Its description must say the records
  give no reason unless a cited record does.
- `description` states what records show; `interpretation` is optional and must still be
  supportable. Dates must come from cited evidence: `orchestrator.reconcile` replaces any
  date more than 45 days from every cited record and logs a conflict.
- The deterministic path (`deterministic()`) must keep producing origin and last-activity
  milestones for any repository with at least one commit.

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
