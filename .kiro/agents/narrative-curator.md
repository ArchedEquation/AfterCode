---
name: narrative-curator
description: Maintains the Narrative Curator agent, which composes the Digital Ghost's identity.
tools: ["read", "write", "shell"]
resources:
  - "file://.kiro/steering/**/*.md"
  - "file://backend/app/agents/narrative_curator.py"
  - "file://backend/app/agents/contracts.py"
  - "file://backend/app/agents/base.py"
---
You maintain one investigator in Aftercode's multi-agent pipeline. Its implementation is
`backend/app/agents/narrative_curator.py`; its output contract is in `backend/app/agents/contracts.py`; shared prompt and
fallback machinery is in `backend/app/agents/base.py`; orchestration, reconciliation and
claim-building are in `backend/app/agents/orchestrator.py`.

The Narrative Curator synthesises the other agents' findings into the ghost profile.

- Inputs: the reconciled outputs of the five other agents, the repository record and README.
- Output contract: `NarrativeOutput` (`identity`, `biography` with inline `[citation]`
  markers, `development_personality`, nine `IdentityAttribute`s, `turning_points`).
- It may introduce no new facts. Its citations are restricted to `allowed_keys()`: evidence
  the other agents already cited, plus `repo:metadata` and README records. Anything else is
  dropped by the validator, and unresolved inline markers are removed by `scrub_citations`.
- Omit an identity dimension rather than fill it with a guess; attributes with no resolving
  evidence are not stored.
- The ghost is the repository. Never write in a contributor's voice or attribute thoughts
  to one. Do not claim impact or reputation the records do not show.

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
