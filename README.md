# AFTERCODE

**Some software disappears. Its history shouldn't.**

Aftercode is an AI-powered digital archaeology platform. Give it a public GitHub repository and it
exhumes the commits, issues, pull requests, releases, documents and half-finished code, then raises a
**Digital Ghost**: the project's reconstructed history, engineering decisions, contributors and
unrealised ambitions — every claim traceable to the record it came from — that you can question.

The ghost is the interface. Historical evidence is the product.

> We don't just read dead code. We uncover the lives behind it.

---

## What you get

| Screen | Route | What it shows |
|---|---|---|
| **Summoning Chamber** | `/` | The excavation: URL input, the ghost assembling as real pipeline stages complete, the ghost introducing itself by name when it manifests, and the archive of summoned ghosts |
| **Ghost Identity** | `/ghost/{id}` | Meeting the ghost: its generated name, alias, archetype and spoken introduction; its character (temperament, obsessions, voice, humour, strengths and weaknesses, each marked documented, inferred or interpretation); defining moments; then the nine-dimension historical identity it is drawn from, a cited biography, turning points, structure and people |
| **Memory Archive** | `/ghost/{id}/archive` | A temporal landscape (commits above the line, discussion below, observed silences hatched) with brushing, zoom, period comparison, contributor focus and a month-by-month ledger |
| **Decision Chamber** | `/ghost/{id}/decisions` | A case index beside a dossier: problem, discussion → implementation → outcome, alternatives as a fork, and how far the record goes |
| **Lost Ambitions** | `/ghost/{id}/ambitions` | Plans by recorded fate, with why each is classified as it is, the code it touches and decisions that share a source |
| **Séance** | `/ghost/{id}/seance` | A conversation with the ghost in its own voice, in five modes (Ask Me Anything, Challenge Me, Tell Me My Story, Roast My Architecture, What Did I Never Finish?). Follow-ups remember the whole thread. Every factual sentence is listed with its records and how far they carry it, and the ghost's figure shows what it is doing (searching, recalling, speaking, telling a story, unsure, challenged) |
| **Living Memory** | `/ghost/{id}/graph` | The centrepiece: a full-screen map of every record and finding that you can drag, pin and walk, in three modes (overview, investigation, time replay), with search, filters, path tracing and a minimap |
| **The Last Transmission** | `/ghost/{id}/transmission` | The final observed chapter, as a cinematic archive. It covers the final development phase, the last major change, the work left open, the last contributors, what came after the last commit and what the records cannot answer. Real records appear as fragments that open their sources, and the ghost narrates each chapter |
| **What If Engine** | `/ghost/{id}/whatif` | Alternative futures as a full-screen branching timeline. Real history is the trunk; simulated futures branch from real decisions, ambitions and silences, can branch again, and can be compared. Facts, assumptions and hypothetical outcomes are kept visibly apart |
| **Report** | `/ghost/{id}/report` | The Digital Legacy Report: the ghost's identity and the whole reconstruction as a printable dossier, plus a Markdown download |

Sections link to each other: any record can be located in the Living Memory, and any node opens its
full record in the relevant section. Keys `1`–`8` switch sections.

The rooms connect:
- a decision or an unfinished ambition opens the **What If Engine** with that starting point selected;
- the Memory Archive and the Living Memory open the **Last Transmission**;
- the Last Transmission's closing questions, and any scenario, continue in the **Séance** with their
  context carried (a scenario is always presented to the ghost as hypothetical).

### The Living Memory

The graph is drawn on a custom Canvas 2D engine (no graph library). Its spatial grammar is explained
in its key and is true by construction:

- **distance from the centre follows time**: the origin sits in the middle and each contour is a
  year. Contours are spaced by how many records each period holds, so busy years get room and quiet
  years stay thin; a record never leaves the band of its own year;
- **direction is kind**: each region (evolution, discussions, decisions, releases & milestones,
  unfinished work, architecture & dependencies, contributors) owns a wedge, divided into the groups
  the record itself states: a decision's type, a milestone's kind, an ambition's status, a person's
  commit count. Regions joined by the most threads are placed side by side;
- **only threads are connections**: closeness alone implies nothing. Arrows show direction; dashed
  threads are inferred. Threads between regions can be bundled into corridors, but each still ends
  at its own records and can be clicked on its own.

Every record can be dragged. It stays where it is dropped (pinned, and remembered in this browser)
while only its neighbourhood re-settles. Dragging empty space pans, scrolling zooms, a double-click
starts an investigation and a right-click opens actions (pin, reset position, connections only,
expand, trace a path, open the source). Labels are chosen by zoom and placed so that they never
cover each other, a large record or a panel. There are three modes: **Living Memory** (the whole
structure, with cluster shading, year contours and the periods the investigation identified),
**Investigation** (focus one record, follow its links and keep the trail) and **Time** (replay month
by month, pausing on milestones; a link appears only once both of its records exist). Nothing moves
without a reason: once settled the layout stops, and light travels only along threads in focus.
Quiet threads are cached in an offscreen layer, so idle frames stay cheap even at a thousand records.

### The ghost

Every repository's ghost is named by the language model itself, automatically, with no button to
press. A seventh agent, the **Persona Curator**, reads the repository first-hand:
- its README in its own words;
- its commit messages sampled across its whole history;
- its most argued-over threads;
- its directories, languages and imports;
- then the validated investigation.

It proposes four candidate names from different angles (purpose, history, its own vocabulary, its
oddest quirk), chooses the most distinctive, and is told the other ghosts' names and characters so it
can be unlike all of them. Names it produced in our archive:
- *Loose Object* for `mojombo/grit`, from its commit "fsync loose objects before moving into place";
- *Default.js* for `defunkt/dotjs`;
- *Ew* for a research project whose commit messages say exactly that;
- *The Unpublished* for a blog-writing agent that never published.

Naming happens at the end of every investigation, at startup for ghosts that have none, and on the
first visit if neither happened. The name is stored and stays the same across sessions and
re-analyses. A visitor can ask for a revised identity; it becomes a new version and the earlier
names are kept.

The persona is kept apart from the historical identity it is drawn from. It shapes **how** the ghost
speaks (temperament, communication style, humour, a signature expression), never **what** is true:
- every trait and defining moment cites the records it rests on;
- a trait with no record is shown as *interpretation*;
- a strength, weakness or defining fact with no record is removed or shown as unknown;
- generic or duplicate names are refused.

Each persona also carries a **voice brief**, composed once and stored with it. It holds speech rules
taken from how the project itself writes, words lifted from its own commits and README, things in
its record it can joke about, and how it handles small talk, its own feelings and a missing record.

In the Séance the ghost talks like that character. Asked "yo, how is being a ghost?", *The Hotness*
(`request/request`) answers "Like a HEAD request. Acknowledged, minimal response, nothing gets body.
The silence before the note was 257 days," citing the commits on either side of that silence.
*Ew* (a 3D style-transfer project) answers in its own idiom instead. How it works:
- each question is first classified (small talk, a jab, an identity challenge, origins, decisions,
  success, failure, feelings, unfinished work…);
- follow-ups such as "was that decision successful?" resolve to the earlier subject and keep its
  records;
- questions about its feelings are answered in character, as creative interpretation tied to
  something real, never with a disclaimer;
- every fact it states about its history must cite a record. Citations that were not in context are
  dropped, an answer that leaves figures uncited is asked for once more, and whatever stays uncited
  is flagged rather than shown as grounded;
- the records panel shows only the records an answer actually cited, so small talk can leave it
  empty;
- each factual sentence is listed as a claim: **Documented**, **Inferred**, **Speculative**,
  **Contradicted** (a cited record disagrees with a finding behind it) or **Unverified** (it states a
  detail no record backs).

### The Last Transmission and the What If Engine

**The Last Transmission** asks what was happening when development stopped appearing in the records.
Everything structural is chosen deterministically from the stored investigation:
- development ends at the last commit, and later issues and pushes are kept apart as signals;
- the final phase reaches back past long silences to the last real burst of work;
- the ending is stated with confidence only from explicit records. That means GitHub's archived
  flag, or a commit or README that says "deprecated" or "unmaintained". Otherwise the page says
  "the last observed chapter", never "the end";
- chapters without records are omitted, with the reason.

The ghost then narrates each chapter, citing only that chapter's records. Questions about people's
private lives are dropped, and no page claims to know why development stopped.

**The What If Engine** simulates alternative futures from real starting points: decisions and their
rejected alternatives, unfinished ambitions, silences and the last activity. Each scenario is a
validated structured output:
- the historical basis (facts and inferences, each cited);
- the assumptions;
- three or four hypothetical stages built from the repository's actual modules;
- benefits, trade-offs and risks;
- confidence in words, with its reason;
- what the records cannot tell;
- a narration in the ghost's voice.

The validator holds it to the record:
- basis statements without a record are dropped;
- a component counts as "existing" only if the repository has it;
- invented figures ("40% faster") are removed.

Scenarios are kept, can branch into nested alternatives, and pairs can be compared along engineering
dimensions. Without a language model the engine refuses rather than invents.

The [evaluation](docs/evaluation.md) checks all of this against a verified test set from five real
repositories.

### How it stays honest

- Every finding cites stored evidence by a stable key (`commit:1a2b3c4d5e`, `issue:42`, `pr:51`,
  `doc:README.md#roadmap`…). A deterministic validator resolves each citation; findings with no
  resolving citation are **excluded**.
- Claims are labelled **Documented** (`EXPLICIT`), **Inferred** or **Speculative**, and the UI
  always shows which.
- Contradicting evidence is kept. When an agent disagrees with the record, the record wins and the
  conflict is shown.
- Links in the graph need a textual or structural basis. Nothing is connected because it happened
  nearby in time.
- No motives or feelings are attributed to contributors, and the ghost never speaks as one.
- All repository content is treated as untrusted input (see [Security](#security)).

---

## Quick start

### Option A — Docker Compose (PostgreSQL + pgvector, Redis, Celery)

```bash
cp .env.example .env        # optional: add GITHUB_TOKEN and an LLM key
docker compose up --build
```

Open <http://localhost:3000>. The API is on <http://localhost:8000> (docs at `/docs`).

### Option B — local, no Docker (SQLite, in-process jobs)

Requires Python 3.12+, Node 20+ and git.

**Windows (PowerShell)** — run each line separately; Windows PowerShell does not accept `&&`:

```powershell
# terminal 1: backend
cd backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e ".[dev]"
Copy-Item ..\.env.example .env      # optional: then add keys to .env
.\.venv\Scripts\python.exe -m uvicorn app.main:app --port 8000

# terminal 2: frontend
cd frontend
npm install
npm run dev                         # http://localhost:3000
```

Calling the virtualenv's `python.exe` directly avoids having to activate it (activation scripts
can be blocked by PowerShell's execution policy).

**macOS / Linux**

```bash
# terminal 1: backend
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"
cp ../.env.example .env             # optional: then add keys to .env
uvicorn app.main:app --port 8000

# terminal 2: frontend
cd frontend
npm install
npm run dev                         # http://localhost:3000
```

If a port is already in use, an earlier server is still running: stop it, or pick another port
(`--port 8001` for the API together with `BACKEND_URL=http://localhost:8001` for the frontend).

SQLite tables are created automatically. For PostgreSQL run `alembic upgrade head` (Compose does this).

### Try it

Paste a repository into the Summoning Chamber — for example `defunkt/dotjs` (small),
`mojombo/grit` (medium) or `request/request` (large) — or from the command line:

```bash
cd backend
python -m scripts.investigate https://github.com/defunkt/dotjs
```

A guided walkthrough is in [docs/demo-workflow.md](docs/demo-workflow.md).

---

## Configuration

Every variable is documented in [.env.example](.env.example). The ones that matter most:

| Variable | Default | Purpose |
|---|---|---|
| `GITHUB_TOKEN` | *(none)* | Raises the GitHub limit from 60 to 5,000 requests/hour. No scopes needed. **Recommended.** |
| `LLM_PROVIDER` | `auto` | `auto`, `anthropic`, `openai` (any OpenAI-compatible endpoint) or `none` |
| `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL` | — / `claude-opus-5-5` | Claude via the official SDK |
| `OPENAI_API_KEY` / `OPENAI_BASE_URL` / `OPENAI_MODEL` | — | Any OpenAI-compatible chat endpoint (hosted or local), e.g. Cerebras at `https://api.cerebras.ai/v1` |
| `OPENAI_REASONING_EFFORT` | *(unset)* | `low`/`medium`/`high`, sent to reasoning models. Set `low` for models that otherwise spend their whole output budget thinking |
| `EMBEDDING_PROVIDER` | `hashing` | `hashing` (local, no key) or `openai` |
| `DATABASE_URL` | SQLite file | `postgresql+psycopg://…` for PostgreSQL + pgvector |
| `TASK_BACKEND` | `inline` | `inline` (thread pool) or `celery` (Redis) |
| `MAX_REPO_SIZE_MB`, `MAX_COMMITS`, … | 500, 20000 | Resource limits |

### Two operating modes

- **LLM mode** — with an Anthropic or OpenAI-compatible key, the six investigating agents write
  findings, the Persona Curator gives the ghost its name and character, and the ghost composes
  answers in that voice. Everything still passes deterministic validation.
- **Evidence-only mode** — with no key, agents emit deterministic extractions from the records and
  the ghost answers by quoting them. It is a real, clearly labelled mode: nothing is mocked, and the
  whole product works. If a model call fails mid-run, that agent falls back to this mode and the UI
  says so.

---

## Architecture

```
Browser ──> Next.js (UI + /api proxy) ──> FastAPI ──> PostgreSQL + pgvector  (or SQLite)
                                             │
                                             └─> Celery/Redis or thread pool
                                                   │
        GitHub REST + bare git clone ──> normalize ──> evidence graph ──> LangGraph agents
                                                                            │
                                    validate every claim  <── reconcile <───┘
```

Pipeline: validate URL → collect (git + GitHub) → analyse code → normalize into a common event model
→ build relationships → persist → index → **Historian, Architect, Contributor Analyst, Ambition
Detector (parallel)** → **Decision Archaeologist** → reconcile against evidence → **Narrative
Curator** → evidence validation → persist.

Full detail: [docs/architecture.md](docs/architecture.md) · API reference: [docs/api.md](docs/api.md)

```
backend/     FastAPI app, ingestion, agents, validator, retrieval, tests, migrations
frontend/    Next.js app: eight screens, Living Memory engine (lib/memory), evidence system
docs/        architecture, API, demo workflow
.kiro/       specs, steering, agent profiles and hooks for spec-driven development
```

---

## Testing

```bash
cd backend
python -m pytest -q          # 123 tests
python -m app.evaluation     # evaluation against the verified test set (add --live for conversations)
python -m ruff check .

cd frontend
npx tsc --noEmit
npm run lint
npm run build
```

Backend tests use a **real local git repository** (built with the git CLI) and mocked GitHub
responses; they never touch the network or an LLM. They cover URL parsing, the GitHub client
(pagination, retries, rate limits), git parsing, event normalization and ordering, idempotent
re-ingestion, relationship extraction, the validator's rules, agent classification, fabricated-citation
removal, LLM fallback, the full API workflow, failure and rate-limit handling, retrieval scoping,
conversation isolation, migration/schema parity, the persona's validation, naming, revision and
persistence, intent and follow-up handling in the séance, the conversational personality (the
stored voice brief in every prompt, small talk without a search, no leading disclaimers, uncited
figures repaired or flagged, only cited records in the drawer), and both evaluation suites.

### What has been verified, and what has not

Verified on a Windows machine with Python 3.13 and Node 24:

- 149 backend tests pass; lint, type check and production build are clean.
- Personas composed with the live model for five real repositories; the séance held live
  conversations with each ghost through the evaluation (`docs/evaluation.md`), with the results
  reported there.
- The conversational personality suite run live with a model judge. A blind reader matched 25 of
  25 anonymised replies to the right ghost (chance 20%). Not one answer opened with a disclaimer.
- Three real repositories investigated end to end through the running app:
  `defunkt/dotjs` (114 commits), `mojombo/grit` (516 commits, 314 issues/PRs) and
  `request/request` (2,270 commits → 3,310 events, 528 evidence links) — the last in about 35 seconds.
- **A live language model**, through the OpenAI-compatible provider (Cerebras, `qwen-3.8-27b` with
  `OPENAI_REASONING_EFFORT=low`): all six agents ran in LLM mode on all three repositories (16–22 s
  each), and the Séance answered multi-turn questions with resolving citations and stated uncertainty.
- **Google Gemini** through the same provider (`OPENAI_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai`,
  `gemini-3.5-flash`, free tier): the five voice briefs were composed with it, and the séance answered
  live questions for every ghost with resolving citations. The evaluation tables above were produced
  with Cerebras and have not yet been re-run on Gemini.
- **The Last Transmission and the What If Engine**, live on Gemini through the running app:
  - request/request's final chapter was reconstructed and narrated in The Hotness's voice in 15 s;
  - two scenarios (about 10 s each), a nested branch and a comparison were generated, and reopening
    and repeating the comparison were served from storage (0.03 s);
  - three séance modes (roast, challenge, a scenario question) were answered live;
  - every new page was walked through in headless Edge (navigation, selection, comparison, keyboard
    controls, the cross-links from the Decision Chamber and Lost Ambitions, phone width) with no
    console errors or exceptions.
- Every screen exercised in a real browser at desktop and phone widths, including summoning from the
  UI, the evidence drawer, graph selection, time replay and path tracing.

**Not verified on that machine** (the tools were not installed there), so treat these as untested
until you run them:

- `docker compose up`, PostgreSQL + pgvector, Redis and the Celery worker. The migration was checked by
  running it on SQLite and by rendering the PostgreSQL DDL offline.
- The Anthropic provider. It is covered by tests with a fake model, not exercised against the API.

---

## Security

- **Untrusted input.** Repository text reaches a model only inside `<repository_evidence>` blocks,
  with instructions never to follow it; outputs are schema-constrained and citations are verified
  afterwards, so injected instructions cannot create findings.
- **Nothing is executed.** Clones are bare (no checkout); manifests and build files are parsed as
  text; symlinks and submodules are skipped.
- **Public repositories only.** URLs are strictly validated; git runs without credential helpers.
- **Secrets stay on the server.** The browser talks only to the Next.js origin; keys are never logged
  or returned. Author emails are hashed, never stored.
- **Bounded work.** Repository size, commits, files, API pages, prompt size and LLM time are capped.

Details: [.kiro/steering/security.md](.kiro/steering/security.md)

---

## Known limitations

- Unauthenticated GitHub access allows 60 requests/hour and three pages per endpoint, so large
  repositories are sampled (most-discussed threads first) and the UI lists what was capped. Set
  `GITHUB_TOKEN`.
- Evidence-only findings are factual but terse: no interpretation, and decisions without a linked
  discussion are reported as inferred from the change alone.
- Commit authors are grouped by GitHub login when it can be determined (with a token, or from
  noreply addresses), otherwise by exact author name.
- The default embedder is lexical (feature hashing). It needs no API but does not capture paraphrase;
  switch `EMBEDDING_PROVIDER=openai` for semantic retrieval.
- The inline job backend runs investigations in the API process; a restart interrupts them (they are
  marked failed and can be re-summoned). Use Celery for durability.
- Import resolution covers Python, JavaScript/TypeScript, Go and Rust; other languages get symbol
  counts but no directory dependency edges.

## Roadmap (not built)

Ghost-to-ghost conversations, alternate-history simulations, multi-repository archaeology,
historical comparison between versions, and richer contributor relationship views.

## Kiro

The project is structured for specification-driven development with [Kiro](https://kiro.dev):
`.kiro/specs/` (requirements in EARS, design, tasks for seven features), `.kiro/steering/`
(product, architecture, coding standards, evidence policy, security), `.kiro/agents/` (six agent
profiles) and `.kiro/hooks/` (tests, lint, type check, schema validation, evidence-policy review).
Nothing requires a live Kiro session to run.
