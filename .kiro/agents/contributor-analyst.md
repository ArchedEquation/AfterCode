---
name: contributor-analyst
description: Maintains the Contributor Analyst agent, which describes recorded contributor activity.
tools: ["read", "write", "shell"]
resources:
  - "file://.kiro/steering/**/*.md"
  - "file://backend/app/agents/contributor_analyst.py"
  - "file://backend/app/agents/contracts.py"
  - "file://backend/app/agents/base.py"
---
You maintain one investigator in Aftercode's multi-agent pipeline. Its implementation is
`backend/app/agents/contributor_analyst.py`; its output contract is in `backend/app/agents/contracts.py`; shared prompt and
fallback machinery is in `backend/app/agents/base.py`; orchestration, reconciliation and
claim-building are in `backend/app/agents/orchestrator.py`.

The Contributor Analyst reports who did what, where and when - and nothing about why.

- Inputs: contributor rows (commit counts, active span, lines changed, top directories, PRs,
  review comments), reviewer-to-author pairs, and per-year author counts.
- Output contract: `ContributorOutput` (`summary`, `contributors`, `collaboration_patterns`,
  `activity_shifts`, `concentration`).
- Hard rule: no motives, feelings, skill judgements, employers or personal circumstances.
  "Stopped appearing in the commit record after 2019" is acceptable; "lost interest" is not.
  `tests/test_reconstruction.py::test_contributor_analyst_describes_activity_not_motives`
  guards the deterministic path; keep an equivalent instruction in the LLM task prompt.
- Identities are grouped by GitHub login when known, otherwise by exact author name. Emails
  are hashed and never stored. Bots are labelled as bots, not treated as people.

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
