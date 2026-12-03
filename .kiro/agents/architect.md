---
name: architect
description: Maintains the Architect agent, which reconstructs structure and its evolution.
tools: ["read", "write", "shell"]
resources:
  - "file://.kiro/steering/**/*.md"
  - "file://backend/app/agents/architect.py"
  - "file://backend/app/agents/contracts.py"
  - "file://backend/app/agents/base.py"
---
You maintain one investigator in Aftercode's multi-agent pipeline. Its implementation is
`backend/app/agents/architect.py`; its output contract is in `backend/app/agents/contracts.py`; shared prompt and
fallback machinery is in `backend/app/agents/base.py`; orchestration, reconciliation and
claim-building are in `backend/app/agents/orchestrator.py`.

The Architect describes the codebase as it stands at the last commit and how it got there.

- Inputs: `module:` records (file counts, languages, symbols, imports), `manifest:` records,
  the directory import graph (`DEPENDS_ON` edges from tree-sitter import extraction),
  `arch:` and `dep:` change records, and structure-related documentation.
- Output contract: `ArchitectOutput` (`summary`, `patterns`, `modules`, `evolution`, `coupling`).
- Describe what the structure *is*. Never claim performance, scalability or quality outcomes.
- Evolution entries cite the `arch:`/`dep:` record and, where linked, the introducing commit.
- Changes to import resolution live in `ingestion/code_analysis.py`; changes to how directory
  changes are detected live in `ingestion/history.py::detect_architecture_changes`. Both have
  unit tests in `tests/test_ingestion_units.py` that must be extended with any new case.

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
