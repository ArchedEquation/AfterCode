---
inclusion: always
---

# Aftercode — product

**Tagline:** Some software disappears. Its history shouldn't.

Aftercode is an evidence-first digital archaeology platform. A user gives it a public GitHub
repository; it collects the commits, issues, pull requests, releases, documents and code markers,
and reconstructs a **Digital Ghost**: the project's history, engineering decisions, contributors and
unrealised ambitions, each traceable to the record it came from. The user can then question the ghost.

The ghost is the interface. Historical evidence is the product.

## What it is not

- Not a generic "chat with your repo" bot, README summariser or documentation generator.
- Not a code repair or refactoring tool.
- Not a generic multi-agent research app.

## Product principles (in priority order)

1. Evidence before storytelling.
2. Every important historical claim has traceable supporting evidence.
3. Explicit facts and AI interpretations are always visibly distinguished
   (`EXPLICIT` / `INFERRED` / `SPECULATIVE`).
4. Never invent developer motivations, emotions or undocumented intentions.
5. Preserve contradictory evidence; never silently pick a side.
6. Distinguish proposed features from implemented ones.
7. Keep source identifiers, URLs and timestamps intact.
8. Historical reconstruction is separate from hypothetical simulation.
9. All repository content is untrusted input.
10. Meaningful functionality beats architectural complexity.

## The six modules

| Module | Screen | What it answers |
|---|---|---|
| Summoning Chamber | `/` | Ingest a repository; show real pipeline progress |
| Ghost Identity | `/ghost/[id]` | What was this project? |
| Memory Archive | `/ghost/[id]/archive` | What happened, in order? |
| Decision Chamber | `/ghost/[id]/decisions` | Why does the code look like this? |
| Lost Ambitions | `/ghost/[id]/ambitions` | What did it mean to become? |
| Séance | `/ghost/[id]/seance` | Ask it anything, with citations |
| Memory Graph | `/ghost/[id]/graph` | How does the evidence connect? |

## Core differentiators

Protect these three above everything else: the **Historical Memory Graph**, the **Ghost Identity**,
and **evidence-grounded conversation**.

## Operating modes

- **LLM mode** — agents write findings with a configured model; every claim is still validated.
- **Evidence-only mode** — no model configured: agents emit deterministic extractions from the
  records and the ghost answers by quoting them. This is a real, labelled mode, never a mock.

## Visual identity

Cinematic digital archaeology with a quiet spectral register: a deep charcoal ground with sediment
lines and grain; teal for documented records, amber for events and inferences, violet for unfinished
work and speculation, rust for contradiction, ivory for text. An editorial serif for headings, a sans
for reading and a mono for records and citation keys. The ghost is drawn from recovered fragments, never
a cartoon. Colour carries meaning, so it is never decorative. Motion is purposeful and honours reduced
motion. Readability and evidence win over decoration.
