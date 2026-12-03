# Aftercode — frontend

Next.js (App Router) + React + TypeScript + Tailwind v4, with Motion for animation. The Living Memory
graph is a custom Canvas 2D engine (`src/lib/memory/`); the archive landscape is hand-drawn SVG. There
are no chart or graph libraries.

```bash
npm install
npm run dev        # http://localhost:3000, expects the API on http://localhost:8000
```

Set `BACKEND_URL` (server-side only) if the API lives elsewhere. The browser never calls the backend
directly: `src/app/api/[...path]/route.ts` forwards `/api/*` to it.

| Command | Purpose |
|---|---|
| `npm run dev` | Development server |
| `npm run build` / `npm start` | Production build and server |
| `npm run lint` | ESLint |
| `npx tsc --noEmit` | Type check |

## Structure

```
src/app/                    routes (each page.tsx wraps a client view.tsx)
  page.tsx                  Summoning Chamber
  ghost/[id]/               identity, archive, decisions, ambitions, seance, graph, report
  api/[...path]/route.ts    proxy to the backend
src/components/
  shell/GhostShell.tsx      navigation rail, repository context bar, transitions, shortcuts
  memory/                   Living Memory: canvas component, record and link inspectors, time
                            navigator, toolbars and context menu
  archive/Landscape.tsx     the temporal landscape
  evidence.tsx              claim marks, sources, the shared evidence drawer
  Specter.tsx               the ghost, drawn as recovered fragments
src/lib/
  memory/model.ts           layout: year contours, kind wedges and facets, forces, collision, pins, paths
  memory/render.ts          canvas renderer: clusters, contours, threads, particles, labels, minimap
  memory/pins.ts            records placed by hand, remembered per repository in this browser
  entities.ts               one visual vocabulary for every kind of record
  api.ts, types.ts          typed API client and response shapes
```

Design tokens (colours, fonts, animations) are defined in `src/app/globals.css`. Colour carries
meaning: teal = documented record, amber = historical event or inference, violet = unfinished work
or speculation, rust = contradiction.

To run a production build beside a running `npm run dev`, give it its own directory:
`NEXT_DIST_DIR=.next-verify npx next build && NEXT_DIST_DIR=.next-verify npx next start -p 3001`.
See the repository root `README.md` for the full picture.
