# Architecture

Aftercode is a modular monolith: one FastAPI backend, one Next.js frontend, one database. There are
no microservices.

```
┌──────────┐   /api/*    ┌─────────────────┐  HTTP   ┌──────────────────────────────┐
│ Browser  │ ──────────> │ Next.js         │ ──────> │ FastAPI                      │
│ (React)  │ <────────── │ UI + API proxy  │ <────── │ routers · chat · report      │
└──────────┘             └─────────────────┘         └──────┬───────────────┬───────┘
                                                            │ enqueue       │ SQL
                                                  ┌─────────▼────────┐  ┌───▼──────────────────┐
                                                  │ Celery worker    │  │ PostgreSQL + pgvector│
                                                  │ (or thread pool) │──│ (or SQLite)          │
                                                  └────┬────────┬────┘  └──────────────────────┘
                                          git clone    │        │  REST
                                       ┌───────────────▼┐  ┌────▼────────┐   ┌───────────────┐
                                       │ github.com git │  │ GitHub API  │   │ LLM provider  │
                                       └────────────────┘  └─────────────┘   │ (optional)    │
                                                                             └───────────────┘
```

## Processing pipeline

| # | Step | Module | Notes |
|---|---|---|---|
| 1 | Validate the URL | `github/url.py` | github.com only; parsed parts are the only thing reused |
| 2 | Check the repository | `github/client.py` | public, within the size limit |
| 3 | Collect history | `ingestion/git_repo.py`, `github/client.py` | bare clone; issues, PRs, releases, milestones, comments |
| 4 | Analyse code | `ingestion/code_analysis.py`, `dependencies.py` | tree, manifests, tree-sitter imports/symbols, TODO/stub markers |
| 5 | Derive history facts | `ingestion/history.py` | dependency diffs, directory changes, significance, activity, gaps |
| 6 | Normalize | `ingestion/normalize.py` | common event model + evidence with citation keys (pure function) |
| 7 | Build relationships | `ingestion/relationships.py` | documented edges only, each with a basis |
| 8 | Persist and index | `ingestion/persist.py`, `evidence/retrieval.py` | evidence upsert; selective embeddings |
| 9 | Investigate | `agents/orchestrator.py` | LangGraph workflow (below) |
| 10 | Reconcile | `orchestrator.reconcile` | the record overrides conflicting agent readings |
| 11 | Validate | `evidence/validator.py` | deterministic citation and classification checks |
| 12 | Persist findings | `agents/findings_store.py` | milestones, decisions, ambitions, ghost, claims |
| 13 | Serve | `api/`, `chat.py`, `report.py` | REST, conversation, Markdown report |

`ingestion/pipeline.py` drives steps 2–12 and writes real progress after each unit of work.

## Multi-agent workflow

```
START ──┬─> Historian ───────────┐
        ├─> Architect ───────────┤
        ├─> Contributor Analyst ─┼─> Decision Archaeologist ─> reconcile
        └─> Ambition Detector ───┘        ─> Narrative Curator ─> validate ─> persist ─> END
```

- The four independent agents run in parallel (one LangGraph superstep).
- The Decision Archaeologist receives the Historian's and Architect's findings.
- `reconcile` is deterministic. It corrects milestone dates that disagree with cited evidence,
  ambition statuses that disagree with the issue or pull request record, and "explicit" decisions
  with no resolvable discussion. Each correction is stored as a conflict and shown to the user.
- The Narrative Curator may only cite evidence the other agents already cited.
- `validate` turns every finding into a claim and checks it; `persist` writes everything in one
  transaction.

### Every agent has two paths

| | LLM path | Deterministic path |
|---|---|---|
| Input | prompt built from the `Dataset` within a character budget | the same `Dataset` |
| Output | the agent's Pydantic contract (structured output) | the same contract |
| When | a model is configured | no model, or the model call failed |

Agents read an in-memory `Dataset` (`agents/dataset.py`). They have no access to the network, the
filesystem or the database. Each run is recorded in `agent_runs` with its mode, model, token usage,
output and any error (status `completed`, `degraded` or `failed`).

## Evidence model

```
repositories ─┬─ evidence_sources ──< relationships >── evidence_sources      (the graph)
              ├─ historical_events ──> evidence_sources, contributors
              ├─ code_artifacts ─────> evidence_sources
              ├─ milestones ─┐
              ├─ decisions ──┼──< analysis_claims ──< claim_evidence >── evidence_sources
              ├─ ambitions ──┤
              ├─ ghost_profiles ─┘
              ├─ agent_runs
              ├─ conversation_messages
              └─ embeddings ──> evidence_sources | analysis_claims
```

Fifteen tables. Findings never point at evidence through JSON arrays: every link is a
`claim_evidence` row with a relation (`supports`, `discussed_in`, `implements`, `proposes`,
`contradicts`).

### Citation keys

`evidence_sources.external_id` is unique per repository and is the contract between ingestion,
agents and the UI:

| Key | Source |
|---|---|
| `commit:<sha10>` | a commit |
| `issue:<n>` / `pr:<n>` | an issue / pull request, with its discussion folded in |
| `release:<tag>` | a GitHub release or git tag |
| `doc:<path>` / `doc:<path>#<anchor>` | a document / one of its sections |
| `todo:<path>:<line>` | a TODO, FIXME or not-implemented marker |
| `dep:<sha10>:<path>` | a computed dependency change |
| `arch:<sha10>` | a computed source-tree change |
| `module:<path>` / `manifest:<path>` | a directory / dependency manifest at the last commit |
| `milestone:<n>` | a GitHub milestone |
| `repo:metadata` | the repository record |

### Claim validation

| Classification | Verified when |
|---|---|
| `EXPLICIT` | at least one citation resolves to stored evidence of this repository |
| `INFERRED` | at least one citation resolves **and** reasoning is stated |
| `SPECULATIVE` | never; status is always `speculative` and confidence is capped |

Unresolved citations are dropped and recorded. A finding with no resolving citation is excluded.
A separate embedding-similarity score is stored as a *semantic signal*; it is labelled a heuristic
and never changes a claim's status.

### Relationship types

`INTRODUCED_BY`, `DISCUSSED_IN`, `RESOLVES`, `REFERENCES`, `MODIFIES`, `DEPENDS_ON`, `CONTRADICTS`,
`IMPLEMENTS`, `PROPOSES`. Stored edges are all *documented* (closing keywords, mentions, merge
commits, tag targets, manifest diffs, import statements) and carry a `basis`. Links from findings to
evidence are projected into the graph at read time and marked *inferred* unless the claim is `EXPLICIT`.

## Retrieval and conversation

1. Selected evidence (all threads, releases, documents and change records; commits ranked by
   significance; a sample of code markers) and every stored claim are embedded.
2. A question is embedded and matched within one repository (`WHERE repository_id = …`):
   pgvector cosine distance on PostgreSQL, NumPy on SQLite.
3. Exact identifiers in the question (`#42`, commit hashes) outrank similarity.
4. Findings matching the question's intent (decisions for "why", ambitions for "never finished"…)
   are added, ranked by word overlap with the question.
5. With the lexical embedder, hits must share a content word with the question, so an off-topic
   question retrieves nothing and the ghost says the records are silent.
6. Small talk and identity challenges search nothing. Every question with a language model also
   receives the ghost's *core records*: the evidence behind its identity, its defining facts, key
   dates and the humour in its voice brief. That is what makes a fact the ghost "knows about
   itself" citable in a casual answer.
7. The answer may cite only keys from that context; any other citation is removed.

## LLM integration

`llm/base.py` defines one method: `structured(system, messages, schema) -> schema instance`.

| Provider | Implementation |
|---|---|
| Anthropic | official SDK, `messages.parse` structured outputs, adaptive thinking with `effort`, server-side refusal fallback |
| OpenAI-compatible | `/chat/completions` in JSON mode, Pydantic validation, one repair attempt |
| none | deterministic agents and extractive conversation |

Token use is bounded by `AGENT_CONTEXT_CHAR_BUDGET` per agent, `LLM_MAX_OUTPUT_TOKENS` and
`LLM_TIMEOUT_SECONDS`. Agent outputs are stored, so conversations never re-run the investigation.

## Frontend

Next.js App Router with Cache Components. Each route's `page.tsx` is a small server component that
opts out of instant-navigation validation (`export const instant = false`, since data loads in the
browser) and renders a client `view.tsx`. Views fetch through a typed hook (`useApi`). The ghost section
shares one shell (`components/shell/GhostShell.tsx`): a navigation rail, a repository context bar with
section-aware statistics, keyboard shortcuts and per-section transitions; it provides the repository
and the shared evidence drawer by context. `app/api/[...path]/route.ts` proxies to the backend.

### The ghost's persona

`agents/persona_curator.py` is the seventh agent. It runs after the findings are validated and
stored (the `persona` node, after `persist`). `build_dossier` gives it the repository first-hand and
the checked findings, every line carrying its citation key. First-hand:
- the README body;
- commit messages sampled across the whole history, in their own words;
- the six most discussed threads with an excerpt;
- directories, languages, the libraries its code imports and its release names.

Then:
- the repository record and README opening;
- scale and rhythm: commits, authors, releases, merged and unmerged pull requests, the longest
  silences;
- recurring subjects in commit messages;
- the validated identity attributes, milestones, decisions, ambitions and people.

The model writes a `PersonaOutput` (four `name_candidates` from different angles, then the chosen
name, alias, archetype, temperament, communication style, humour, signature, obsessions, strengths,
weaknesses, six defining facts, self-introduction, uncertainties). It is called at temperature 0.9
and shown the other ghosts' names, archetypes and temperaments, so each character is distinct. `validate` then holds it to the dossier:
- unknown keys are dropped;
- strengths, weaknesses and obsessions without a record are removed;
- defining facts without a record become `null`;
- traits without a record are marked `interpretation`;
- generic names, the repository's own name and names taken by other ghosts are refused (asked once
  more, then replaced by a rule-composed name).

Without a model, `deterministic` composes a persona by rule from the same dossier.

`persona.py` stores personas in `ghost_personas`, one row per version, outside the findings that
re-analysis clears. Naming is automatic. A ghost without a persona (an archive from before personas
existed, or a failed attempt) is composed in a background thread at startup
(`name_unnamed_ghosts`) or on its first `GET /ghost`. The response reports
`persona_status: composing | failed | ready`, and the identity page polls until the name arrives. `ensure_persona` creates version 1 and, on later runs, keeps the name and
re-checks its citations; `regenerate_persona` adds a version and keeps the old ones. The persona is
a separate layer: it never feeds back into the historical identity or the validator.

Each persona version also carries a **voice brief** (`profile["voice"]`, `contracts.VoiceBrief`),
composed once by `persona_curator.compose_voice`: one model call per version, never per message.
It turns the descriptive persona into instructions a conversation can follow:
- speech rules derived from how the project itself writes;
- sentence shape;
- vocabulary copied from its own records;
- humour material (facts with keys);
- how it handles small talk and its own feelings;
- its line for a missing record;
- what it never says;
- three example exchanges.

`validate_voice` keeps only vocabulary that appears in the repository's records and humour whose
records exist, and drops example lines that state figures without a valid citation. A persona from
before voice briefs gains one (at startup, on its next `GET /ghost`, or at the next re-analysis)
without changing its name; without a model the voice is composed by rule from the persona.

### The séance

`chat.py`, for each question:
1. **Classify the intent** (`INTENTS`). A greeting ("yo bruder, …") is set aside first, so a real
   question after it keeps its intent. Small talk (`casual`), jabs and jokes (`provocative`) and
   challenges to its identity (`identity_challenge`) have their own intents. Each intent selects the
   findings to retrieve and an instruction for the answer:
   - a success question gets "give a direct verdict, then what was and was not completed";
   - a feelings question gets "answer it in character, as imaginative interpretation, anchored to
     something real that happened to you".
2. **Resolve references**: a short question with a pronoun or a demonstrative noun ("that
   decision") is a follow-up. It reuses the previous turn's subject and its cited records (stored in
   the reply's `meta.focus`) and retrieves less.
3. **Retrieve** findings and records scoped to the repository (nothing for small talk), then add the
   core records (see above).
4. **Answer** with a system prompt built persona-first:
   - *who you are*: every persona field, from name and archetype to strengths, weaknesses and the
     defining characteristic;
   - *how you speak*: the stored voice brief;
   - *how you answer*: answer what was asked in the first sentence, match the kind of question,
     answer feelings imaginatively, vary length, humour only from the record;
   - the rules that cannot change;
   - *what the investigation established*, with citation keys.

   The question's guidance and the opening of the previous answer (so it does not repeat itself) go
   beside the question.
5. **Clean up**:
   - stock assistant phrases are removed, and so is a leading disclaimer sentence. That is always
     the case for "I don't have feelings"; "the records cannot establish…" is removed only on
     subjective questions, because on a factual question it is the answer;
   - explicit mentions of a record in context are linked;
   - citations not in context are dropped.
6. **Repair once**: if a sentence states figures without a citation, or a "grounded" answer cites
   nothing, the answer is asked for once more with its citations. What is still uncited is
   recorded in `meta.uncited_claims`, and the answer is not marked grounded.
7. **Record** the turn:
   - `meta.register`: `conversational` when it states no history and needs no records, otherwise
     `factual`;
   - `meta.grounded`: true only when every figure is cited and some record matched the question;
   - the evidence drawer, which holds only the records actually cited;
   - a lexical support check.

`seance_prompts` builds the suggested questions from the repository's decisions, ambitions,
milestones and persona. The evaluation pipeline (`app/evaluation`, see [evaluation.md](evaluation.md))
measures all of this against a verified test set.

### Conversation modes, claims and the ghost's states

`chat.MODES` adds five ways to talk, each an intent with its own retrieval and guidance:
- *Challenge Me*: concede what the records show, hold ground with records, cite a contradicting
  record;
- *Tell Me My Story*: milestones in order, in character;
- *Roast My Architecture*: every jab tied to a finding;
- *What Did I Never Finish?*: unfinished ambitions.

The thread is remembered:
- every earlier turn's subject, records and named modules (`focus.components`);
- `resolve_reference` points a follow-up back past a detour ("what happened to that Redis thing?").

`extract_claims` classifies each factual sentence from its records: `CONTRADICTED` when a cited record
disagrees with a finding, `UNVERIFIED` for figures with no record. `ghost_state` tells the Specter
canvas how to move (a scan while searching, pulses while recalling, a waveform while speaking, warmer
light for a story, a restrained flicker when unsure, contracting when challenged).

### The Last Transmission

`transmission.py` reconstructs the final observed chapter from stored data only (nothing is
re-ingested):
- **Period**: development ends at the last commit. The final phase reaches back at least six months
  and a dozen commits, at most three years, and past a long silence to the last real burst of work.
  The longest silence inside it is stated.
- **Ending**: the confidence comes from explicit signals only - GitHub's archived flag, or a commit
  or README that says "deprecated", "unmaintained", "is dead" and the like. Otherwise it is `silent`
  (more than two years, not confirmed) or `recent`.
- **Chapters**: built from records - the most significant development events, the last major change,
  open pull requests and issues, pull requests closed unmerged, unfinished ambitions, code markers,
  the last committers, events after the last commit, and the questions the records cannot answer.

The model (one call, `TransmissionNarration`) narrates each chapter in the ghost's voice. The rules:
- it may cite only that chapter's records;
- sentences with uncited figures are removed;
- "why it stopped" is never stated unless a record says it;
- questions about people's private lives (`PERSONAL`) are dropped.

Versions are stored in `transmissions`. A version told plainly because the model failed is narrated
again on a later visit, and replaced only if the model answers.

### The What If Engine

`whatif.py`:
- `anchors` lists real starting points: decisions (with their non-chosen alternatives), unfinished
  ambitions, turning points, silences, the origin, the last activity and architecture changes.
- `suggestions` turns them into this repository's own questions.
- `create_scenario` retrieves related findings and records with the séance's `gather_context`, adds
  the starting point's records, the structure (architecture summary, modules, paths, declared
  dependencies) and, for a nested branch, the parent scenario marked hypothetical. It then asks for a
  `ScenarioOutput`.
- `validate_scenario`:
  - drops basis statements without a resolving record;
  - keeps only known citation keys;
  - marks a component `existing` only if the structure contains it;
  - removes sentences that put numbers on hypothetical outcomes.
- `compare` produces a `ComparisonOutput` and stores it in `scenario_comparisons`.

Scenarios are stored in `scenarios` (`parent_id` for nesting). Without a model the engine raises
`ModelUnavailable` (503) instead of inventing a future. The branching timeline (`BranchCanvas`, with
pure layout in `lib/whatif/layout.ts`) is a scenario-specific visualisation, not a second knowledge
graph:
- the trunk is real history, solid to the last commit and dotted through later signals;
- each scenario leaves it at its starting point, in its own lane;
- branches of branches leave from their parent's last milestone.

The OpenAI-compatible provider recognises a spent quota (a 429 whose retry hint is hours away, or a
daily limit) and fails at once with the provider's reason and the reset time. It does not retry for a
minute.

### The Living Memory engine

`lib/memory/model.ts` turns the graph into positions with a fixed spatial grammar:

- **time to distance from the centre**, on an ellipse (labels are wide and screens are wider than
  tall). A record's time position blends the global rank of its date, its region's own rank and a
  little linear time, then takes a square root so equal numbers of records get equal area. Year
  contours are drawn from the same function, so every record sits inside the band of its own year;
- **kind to angle**: regions get wedges sized by the room their records need (with a minimum that
  grows with their count), divided into **facets** read from the record (`facetOf` in
  `lib/entities.ts`). The order of regions round the circle is chosen to minimise the angular length
  of the threads between them, from the repository's own links;
- anchors are refined by Barnes-Hut repulsion, link springs (strong within a region, weak across),
  grid-based collision avoidance with room for labels, and projection onto the facet wedge and the
  year band. Undated snapshots (directories, manifests) may sit anywhere in the outer band. The
  simulation converges and stops, and it is deterministic;
- **direct manipulation**: `Layout.moveTo`, `setPinned`, `resetNode` and `restart`. Dragging pins
  the record and re-settles only a local set (its neighbours and nearby records; anything a moving
  record collides with joins the set). Resetting a record returns it, and the neighbourhood that
  made room for it, to the positions of the first full settle. Pins are stored per repository in
  `localStorage` (`lib/memory/pins.ts`).

`lib/memory/render.ts` draws on Canvas 2D: cluster shading from a cached density field, year contours
and period bands (phases and silences, from the milestones' `end_date`), threads batched by relation
and state with optional corridor bundling between regions, arrowheads, particles only on threads in
focus, a distinct shape per entity, and labels placed by priority into a screen-space occupancy grid
that also holds the records and the interface panels (eight candidate positions per label; landmark
labels may cover only tiny records). Labels are tiered by zoom relative to the fitted view. Quiet
threads are drawn into an offscreen layer that is reused while only the ambient light changes.
Picking covers records and threads (a thread's shape never changes on hover, so it cannot slip away
from the pointer). `drawMinimap` draws the overview.

`components/memory/LivingMemory.tsx` owns the camera, pointer handling (pointer capture, a 4 px
threshold separating a click from a drag, pinch zoom), the three modes, the investigation trail, the
milestone-pausing replay, the context menu, the toolbars and the overview card. A read-only
`__memory` property on the canvas exposes positions, labels and state to automated checks.

## Deployment

`docker-compose.yml` runs PostgreSQL (pgvector image), Redis, the API (runs `alembic upgrade head`
first), a Celery worker and the web UI. Locally, the same code runs on SQLite with an in-process
thread pool and no other services.

## Design decisions

| Decision | Reason |
|---|---|
| Graph in PostgreSQL tables, not a graph database | Hundreds to thousands of edges per repository; joins are enough |
| Bare clone plus GitHub REST | Full history without API limits; nothing from the repository is checked out or run |
| Deterministic path for every agent | The product works without an API key and survives model failures |
| Deterministic validation after generation | A model cannot make a claim verified by asserting it |
| Evidence upsert by citation key | Re-ingestion keeps ids stable for citations and embeddings |
| Local hashing embedder by default | Retrieval works offline; a semantic embedder is one setting away |
| Polling for progress | Simple and robust for the MVP; Server-Sent Events can replace it later |
