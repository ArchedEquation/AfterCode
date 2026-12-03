---
inclusion: always
---

# Coding standards

## Python (backend)

- Python 3.12+, type hints everywhere, `from __future__ import annotations`.
- Lint with Ruff (`python -m ruff check .`), line length 120. Tests with pytest (`python -m pytest -q`).
- Pydantic models are the contract at every boundary: API (`schemas.py`), agents (`agents/contracts.py`).
  LLM-facing models avoid numeric/string constraints and free-form dicts; clamp in validators.
- SQLAlchemy 2 style (`Mapped`, `mapped_column`, `select()`). Timestamps are timezone-aware UTC
  (`UTCDateTime`). JSON columns use `JSONType` so they work on PostgreSQL and SQLite.
- Raise `AppError` subclasses (`app/errors.py`) for anything a client should see.
- One transaction per unit of work via `session_scope()`; progress updates use their own short
  transactions so polling sees them.
- Comments explain *why* a constraint exists, not what the next line does.
- No fake functionality: no hardcoded results, no static placeholder agents, no simulated progress.

## Tests

- Network is mocked (`tests/helpers.py`: `httpx.MockTransport`, a real local git repository built
  with the git CLI). Tests never call GitHub or an LLM.
- LLM behaviour is tested with `FakeLLM`, including fabricated citations that must be dropped.
- Every bug found in real-repository runs gets a regression test.
- Required coverage areas: URL parsing, GitHub client, normalization, duplicate detection, event
  ordering, relationship extraction, agent output validation, decision and ambition classification,
  retrieval, conversation isolation, API errors, database relationships, migrations.

## TypeScript (frontend)

- Strict TypeScript; no `any`. API shapes live in `src/lib/types.ts` and mirror `schemas.py`.
- Read the bundled Next.js docs in `frontend/node_modules/next/dist/docs/` before using a Next API;
  this version differs from older ones (Cache Components, async params, `useParams` under Suspense).
- Data is fetched on the client through `useApi` / `apiPost` (`src/lib/api.ts`); every screen
  handles loading, error and empty states.
- Client components that read URL data (`useParams`, `useSearchParams`) sit under a `<Suspense>`.
- Styling is Tailwind v4 with the tokens in `globals.css`: surfaces `ink`, `abyss`, `graphite`,
  `slate`, `line`, `linehi`; text `ivory`, `parchment`, `mist`, `fog`; accents `teal`, `tealdeep`,
  `cyan`, `amber`, `violet`, `rust`. Do not introduce new accent colours.
- Colour meaning is fixed: teal = documented, amber = inferred / event / warning, violet = speculative
  or unfinished, rust = contradiction. Entity colours, shapes and regions come from
  `src/lib/entities.ts`; the canvas and the SVG glyphs must agree with it.
- Any statement that derives from a claim offers a path to its evidence (`CitedText`,
  `SourcesButton`, `ClaimLine`, or the evidence drawer).
- Honour `prefers-reduced-motion`, and keep every screen usable at 390px wide with no horizontal scroll.
- Check with `npx tsc --noEmit`, `npm run lint`, `npm run build`.

## Git

- Small, single-purpose commits. Never commit `.env`, `.data/`, `node_modules/` or `.next/`.
