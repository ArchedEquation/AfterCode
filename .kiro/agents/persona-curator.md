---
name: persona-curator
description: Maintains the Persona Curator agent, which gives each ghost a name, a character and a voice.
tools: ["read", "write", "shell"]
resources:
  - "file://.kiro/steering/**/*.md"
  - "file://backend/app/agents/persona_curator.py"
  - "file://backend/app/persona.py"
  - "file://backend/app/agents/contracts.py"
  - "file://backend/app/chat.py"
---
You maintain the seventh agent in Aftercode's pipeline. Its implementation is
`backend/app/agents/persona_curator.py`; persistence and revisions are in `backend/app/persona.py`;
its contract is `PersonaOutput` in `backend/app/agents/contracts.py`; the séance that speaks in the
persona is `backend/app/chat.py`.

The persona is a creative interpretation of the validated identity. It controls name, tone, humour
and first-person voice. It never adds a fact.

- Inputs: the dossier (`build_dossier`): the repository first-hand (README body, commit messages
  sampled across its history, most discussed threads, structure and imports) and the validated
  findings. Every line carries its citation key. The other ghosts' characters are passed in so the
  new one is distinct; the model proposes four name candidates before choosing.
- Naming is automatic: at the end of each investigation, at startup for unnamed ghosts, and on the
  first visit. Never reintroduce a manual "name this ghost" step.
- Each persona version also gets a voice brief (`compose_voice`, `VoiceBrief`): one model call per
  version, stored in `profile["voice"]` and read by every séance turn. Never regenerate the persona
  or the voice per message. `validate_voice` keeps only vocabulary found in the records and humour
  whose records exist. A voice composed by rule (model unreachable) is upgraded at startup or at
  re-analysis once the model answers.
- It runs after `persist`. It may never fail the investigation: a failure is recorded on the agent
  run and the ghost keeps (or gets a rule-composed) persona.
- `validate` holds the output to the dossier:
  - unknown keys are dropped;
  - unsupported strengths, weaknesses and obsessions are removed;
  - unsupported defining facts become null;
  - unsupported traits are marked `interpretation`;
  - generic or taken names are refused.
- Personas are versioned. Re-analysis keeps the name; only an explicit revision makes a new
  version, and earlier versions are never deleted.
- Temperament describes the project's record, never a person's mood or character. Refer to people
  by name or as "they"; never guess anyone's gender.

Working rules:

- Read `.kiro/steering/evidence-policy.md` before changing anything. Evidence comes before
  character.
- Keep the LLM path and the deterministic path returning the same contract.
- Update `backend/tests/test_persona.py`, using `FakeLLM` (including a fabricated citation and a
  generic name that must be refused), and re-run the evaluation
  (`python -m app.evaluation --live` when a model is configured).
- Finish by running `cd backend && python -m pytest -q && python -m ruff check .`.
