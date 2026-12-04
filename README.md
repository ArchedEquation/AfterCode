<div align="center">

<img src="docs/images/hero.png" alt="Aftercode: some software disappears, its history shouldn't" width="100%">

# A séance for dead code.

**Paste an abandoned GitHub repository. Seven AI investigators excavate its history.<br>
Its ghost names itself, and then you can interview it.**

[**Try it live →**](https://aftercode-psi.vercel.app) &nbsp;·&nbsp; [How it works](#how-it-stays-honest) &nbsp;·&nbsp; [Architecture](#under-the-hood)

</div>

---

GitHub is a graveyard. Millions of repositories were once loved: starred, argued over at 2 a.m., refactored three times. Then the commits just stopped.

The README still says *"v2 coming soon."* The last issue still says *"will look into this next week."*

The answers to **what happened** are all still there, spread across thousands of commits, issues and pull requests that nobody will ever read. So Aftercode reads them for you, and gives the project a voice.

> **The ghost can be funny, dramatic, even rude. It can never lie.**
> Every factual sentence it says is traced to a real commit, issue or pull request, or it is thrown out.

---

## Seven rituals

### 🕯️ 1 · The Summoning

<img src="docs/images/summoning.jpg" alt="The Summoning Chamber excavating a repository" width="100%">

Name a repo. A bare clone and the GitHub API exhume every commit, issue, PR, release and roadmap document. Then seven investigators get to work: **Historian, Architect, Contributor Analyst, Ambition Detector, Decision Archaeologist, Narrative Curator** and **Persona Curator**. A deterministic **Evidence Validator** checks everything they write. `request/request` (2,270 commits → 3,310 events → 528 evidence links) is fully excavated in about 35 seconds.

### 👻 2 · Meet the Ghost

<img src="docs/images/ghost-identity.jpg" alt="The Hotness, the ghost of request/request" width="100%">

**No button.** The Persona Curator reads the repo first-hand (its README, its commit messages across the years, its fiercest threads) and the ghost **names itself**. Names it has chosen:

| Repository | Ghost | Why |
|---|---|---|
| `request/request` | **The Hotness** | a real 2013 commit that announced *"some new HOTNESS"* |
| `mojombo/grit` | **Loose Object** | its commit *"fsync loose objects before moving into place"* |
| `request/forever-agent` | **Socket Warden** | *"I am the one who keeps the doors open."* |
| a 3D style-transfer project | **Ew** | its commit messages say exactly that |
| a blog-writing agent | **The Unpublished** | it never published |

Every trait cites the records it rests on. A trait with no record is shown as *interpretation*, and generic names are refused.

### 🔮 3 · The Séance

<img src="docs/images/seance.jpg" alt="The Séance in Roast My Architecture mode" width="100%">

Talk to it, in character, in five modes: **Ask Me Anything · Challenge Me · Tell Me My Story · Roast My Architecture · What Did I Never Finish?**

> **You:** yo, how is being a ghost?
> **The Hotness:** *Like a HEAD request. Acknowledged, minimal response, nothing gets body. The silence before the note was 257 days.*
> <sub>↳ cites the two commits on either side of that 257-day silence</sub>

Every factual sentence is labelled **Documented**, **Inferred**, **Speculative**, **Contradicted** or **Unverified**. In a blind test, a reader matched **25 of 25** anonymised replies to the right ghost (chance is 20%). The personalities really are distinct.

### 🕸️ 4 · The Living Memory: the centrepiece

<img src="docs/images/living-memory.jpg" alt="The Living Memory graph in time-replay mode" width="100%">

A full-screen map of every record and finding, drawn on a **custom Canvas 2D engine with no graph library**. Its layout is true by construction:

- **Distance from the centre is time.** The origin sits in the middle and each contour is a year, widened for busy years.
- **Direction is kind.** Evolution, discussions, decisions, releases, unfinished work, architecture and contributors each own a wedge.
- **Only threads are connections.** Nothing is linked just because it happened nearby in time.

Drag and pin any record, trace a path between two records, or follow an investigation trail. Then switch to **Time** and press play: **fourteen years grow back, month by month**, and a link appears only once both of its records exist. A thousand nodes stay smooth.

### 🌿 5 · The What If Engine

<img src="docs/images/what-if.jpg" alt="The What If Engine's branching futures" width="100%">

Real history is the trunk. Pick a real decision, a rejected alternative or an abandoned ambition, and simulate **the future it never reached**. You get cited facts, explicit assumptions, three or four hypothetical stages built from the repo's *actual* modules, risks and trade-offs, and narration in the ghost's voice. Futures can branch again and be compared side by side.

It is **always labelled hypothetical**. Invented figures such as *"40% faster"* are stripped out by the validator.

### 📁 6 · The Case File

<img src="docs/images/decision-chamber.jpg" alt="The Decision Chamber" width="100%">

- **Memory Archive:** the project's life month by month, with commits above the line, discussion below and silences hatched.
- **Decision Chamber:** *why the code looks the way it does.* Problem → debate → what was done → what followed, with rejected alternatives drawn as forks.
- **Lost Ambitions:** every plan, sorted by its recorded fate.
- **Digital Legacy Report:** the whole reconstruction as a printable dossier, with a Markdown export.

### 📡 7 · The Last Transmission

What was happening when the commits stopped? The final burst of work, the last major change, what was left open, who was there at the end, and **what the records cannot answer**. The ending is only stated with confidence when a record says so explicitly. Otherwise it is *"the last observed chapter"*, never *"the end"*. No page ever claims to know *why* a project died.

---

## How it stays honest

Making an LLM tell stories is easy. Making it tell **true** stories is the real product.

| Rule | How it is enforced |
|---|---|
| **Every claim cites evidence** | Findings cite stable keys (`commit:1a2b3c4d5e`, `issue:42`, `pr:51`, `doc:README.md#roadmap`). A deterministic validator resolves each one, and a finding with no resolving citation is **excluded**. |
| **The record beats the model** | When an agent's date, status or reading conflicts with the stored record, the record wins and the conflict is shown. |
| **Certainty is visible** | Documented / Inferred / Speculative labels appear on every claim in the UI. |
| **No invented connections** | Graph links need a textual or structural basis. Temporal proximity alone is never enough. |
| **People are not characters** | No motives or feelings are attributed to contributors, and the ghost speaks as the *repository*, never as a person. |
| **Prompt-injection proof** | Repository text reaches a model only inside fenced `<repository_evidence>` blocks, outputs are schema-constrained, and citations are verified afterwards. Injected text cannot create findings. |
| **No key? Still works** | Without an LLM, an **evidence-only mode** quotes records directly. It is clearly labelled, and nothing is mocked. |

---

## Under the hood

```
Browser ──> Next.js (UI + /api proxy) ──> FastAPI ──> PostgreSQL + pgvector  (or SQLite)
                                             │
                                             └─> Celery/Redis or thread pool
                                                   │
        GitHub REST + bare git clone ──> normalize ──> evidence graph ──> LangGraph agents
                                                                            │
                                    validate every claim  <── reconcile <───┘
```

**The pipeline:** validate URL → collect (git + GitHub) → analyse code with tree-sitter → normalise into one event model → link evidence → **Historian, Architect, Contributor Analyst and Ambition Detector run in parallel** → Decision Archaeologist → reconcile against the record → Narrative Curator → evidence validation → **Persona Curator names the ghost**.

| Layer | Stack |
|---|---|
| Frontend | Next.js · React · TypeScript · Tailwind CSS · custom Canvas 2D graph engine |
| Backend | Python · FastAPI · Pydantic · SQLAlchemy · Alembic |
| Agents | LangGraph · any OpenAI-compatible model (run live on Gemini and Cerebras) · Anthropic SDK |
| Data | SQLite, or PostgreSQL + pgvector · Redis + Celery for durable jobs |
| Ingestion | bare `git` clones (nothing is ever checked out or executed) · GitHub REST API · tree-sitter |
| Hosting | Vercel (frontend) · Render (API) |

Deep dives: [architecture](docs/architecture.md) · [API reference](docs/api.md) · [evaluation](docs/evaluation.md) · [demo walkthrough](docs/demo-workflow.md)

---

## Built spec-first with Kiro

The project was developed spec-first with [Kiro](https://kiro.dev); everything is in [`.kiro/`](.kiro):

- **7 specs** (ingestion, historical reconstruction, evidence graph, decision archaeology, lost ambitions, ghost identity, evidence-grounded chat), each with requirements, design and a task plan traced back to the requirements.
- **5 always-on steering files.** The most important is the [evidence policy](.kiro/steering/evidence-policy.md): *"Code that weakens it is a regression even if every test passes."*
- **7 custom agents**, one per investigator, each scoped to its own module, output contract and tests.
- **8 hooks**: an agent hook that audits every change to the evidence path against the policy, tests, lint and type checks on save, schema-drift and API-contract checks, and a gate that only marks a spec task done when the whole suite is green.

---

## What has been verified

- **149 backend tests.** They run against a real local git repository and mocked GitHub responses, and never touch the network or an LLM. Lint, type check and production build are clean.
- Three real repositories were excavated end to end: `defunkt/dotjs` (114 commits), `mojombo/grit` (516 commits) and `request/request` (2,270 commits, in about 35 seconds).
- All six agents ran in LLM mode live on Cerebras and Gemini. The séance, the Last Transmission and the What If Engine were exercised live, with resolving citations.
- Every screen was tested in a real browser at desktop and phone widths, with no console errors.
- **Not yet verified:** the Docker Compose / PostgreSQL / Celery path and the Anthropic provider (covered by tests with a fake model only).

## Known limitations

- Without a `GITHUB_TOKEN`, GitHub allows 60 requests an hour, so large repositories are sampled (most-discussed threads first) and the UI lists what was capped.
- The default retriever is lexical. Semantic embeddings are optional.
- Import graphs cover Python, JavaScript/TypeScript, Go and Rust. Other languages get symbol counts only.

## What's next

Ghost-to-ghost debates · spoken séances · multi-repository archaeology · Aftercode for *living* projects, so new contributors can ask why the code is the way it is · a public graveyard of summoned ghosts.

## License

[MIT](LICENSE). Use it, fork it, summon your own ghosts.

---

<div align="center">

**Some software disappears. *Its history shouldn't.***

[Summon a ghost →](https://aftercode-psi.vercel.app)

</div>
