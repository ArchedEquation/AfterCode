# API reference

Base URL: `http://localhost:8000`. Interactive OpenAPI docs are served at `/docs`, and the schema at
`/openapi.json`. The web UI reaches the same endpoints through its own origin (`/api/*`).

All request and response bodies are JSON unless noted. Ids are UUIDs. Timestamps are ISO 8601 in UTC.

## Errors

Every error uses one envelope:

```json
{ "error": { "code": "repository_not_found", "message": "GitHub has no public repository at that address.", "details": {} } }
```

| HTTP | `code` | Meaning |
|---|---|---|
| 404 | `not_found`, `repository_not_found` | Unknown id, or GitHub has no such public repository |
| 403 | `repository_not_accessible` | Private or blocked repository |
| 409 | `conflict` | An investigation is already running |
| 409 | `analysis_not_ready` | Findings requested before the investigation finished |
| 413 | `repository_too_large` | Exceeds `MAX_REPO_SIZE_MB` |
| 422 | `invalid_repository_url`, `validation_error` | Bad input; `details.issues` lists fields |
| 429 | `github_rate_limited` | `details.reset_at` says when the limit resets |
| 502 | `upstream_error`, `llm_error`, `git_error` | A dependency failed |
| 500 | `internal_error` | Unexpected failure (no internals are disclosed) |

## Pagination

List endpoints accept `limit` (1–200) and `offset`, and return `{ "items": [...], "total", "limit", "offset" }`.

---

## Repositories

### `POST /api/repositories` — register

```json
{ "url": "https://github.com/defunkt/dotjs" }
```

Accepts a URL, `owner/name`, or an SSH remote. Validates against GitHub. Returns **201** with the
repository, or **200** with `"already_registered": true` if it exists.

### `GET /api/repositories` — list

Most recent first. Query: `limit`.

### `GET /api/repositories/{id}` — details

```json
{
  "id": "…", "full_name": "defunkt/dotjs", "description": "~/.js",
  "repository_url": "https://github.com/defunkt/dotjs", "primary_language": "Ruby",
  "created_at": "2011-02-07T07:01:33Z", "last_commit_at": "2018-07-26T16:09:12Z",
  "status": "ready", "error": null,
  "github": { "stargazers_count": 3136, "forks_count": 332, "archived": false },
  "stats": { "commits": 114, "issues": 64, "pull_requests": 68, "evidence": 263 },
  "ghost_identity": "…"
}
```

`status` is one of `registered`, `queued`, `ingesting`, `analyzing`, `ready`, `failed`.

### `POST /api/repositories/{id}/ingest` — start the investigation

Optional body:

```json
{ "force": false, "analysis_only": false }
```

- **202** — started in the background.
- **200** with `"started": false` — already investigated; pass `force` to re-run.
- **409** — already running.
- `analysis_only` re-runs the agents over stored evidence without calling GitHub.

### `GET /api/repositories/{id}/status` — progress

Poll this while `status` is `queued`, `ingesting` or `analyzing`.

```json
{
  "status": "analyzing", "error": null,
  "stages": [
    { "key": "connect", "label": "Establishing connection with repository", "status": "completed",
      "detail": "Connected. 114 commits on master.", "started_at": "…", "finished_at": "…" }
  ],
  "warnings": ["Discussion comments: capped at 300 records by the page limit."],
  "agents": [ { "agent_name": "historian", "status": "completed", "mode": "llm", "model": "…" } ],
  "analysis": { "mode": "deterministic" }
}
```

Stage keys: `connect`, `collect`, `architecture`, `contributors`, `ambitions`, `manifest`.
Agent status: `running`, `completed`, `degraded` (fell back to the deterministic path), `failed`.

---

## Reconstruction

These require `status: "ready"` (otherwise **409** `analysis_not_ready`), except the timeline and
graph, which are available once evidence is stored.

### `GET /api/repositories/{id}/timeline`

| Query | Meaning |
|---|---|
| `limit`, `offset` | pagination |
| `event_type` | repeatable; e.g. `commit`, `release_published`, `dependency_changed` |
| `min_significance` | 0–1; `0.4` gives notable events |
| `order` | `asc` (default) or `desc` |
| `q` | search in title and description |
| `start`, `end` | ISO timestamps bounding the events returned |
| `contributor_id` | only events by this contributor |

Returns paginated `items` plus `milestones` (each with its claim and evidence), `activity`
(commits and authors per month), `density` (events per month and type over the whole history,
following `contributor_id`), `gaps` (computed stretches with no commits), `event_types` and `span`.

Event types: `commit`, `issue_opened`, `issue_closed`, `pull_request_created`,
`pull_request_merged`, `release_published`, `file_created`, `file_deleted`, `dependency_changed`,
`architecture_changed`, `roadmap_updated`.

### `GET /api/repositories/{id}/ghost`

The ghost profile: `identity`, `biography` (with inline `[citation]` markers), `original_vision`,
`engineering_philosophy`, `development_personality`, `legacy_summary`, `attributes[]`,
`turning_points[]`, `architecture`, `contributors`, `analysis` and `citations` (a map from every
cited key to its evidence).

The response also carries `persona` (or `null` until the ghost is named; naming is automatic, and
`persona_status` is `composing` while it happens, `failed` with `persona_error` if the model could
not be reached, else `ready`): `name_candidates[]` (the names it considered, each `{name, reason}`),
`ghost_name`, `alias`,
`name_meaning`, `name_rationale`, `name_evidence_ids`, `introduction`, `archetype`,
`temperament[]`, `obsessions[]`, `strengths[]`, `weaknesses[]` (each `{label, explanation,
evidence_ids, basis}` with `basis` one of `documented`, `inferred`, `interpretation`),
`communication_style`, `humour_style`, `signature_expression`, six defining facts
(`greatest_achievement`, `significant_challenge`, `turning_point`, `surprising_discovery`,
`unfinished_ambition`, `defining_characteristic`, each `{title, text, evidence_ids, basis}` with
`text: null` when the record cannot support it), `self_introduction`, `personality_summary`,
`uncertainties[]`, `version`, `mode`, `model`, `reason`, `validation_notes[]` and `revisions[]`
(every version, including earlier names). Persona citation keys resolve through `citations`.

`persona.voice` is how the ghost talks, composed once per persona version and used by every séance
turn:
- `speech_rules[]`, `sentence_shape`;
- `vocabulary[]` (words from its own records);
- `humour_material[]` (each `{material, evidence_ids}`);
- `casual_register`, `feelings_register`, `uncertainty_style`;
- `never_says[]`;
- `example_lines[]` (each `{visitor, ghost}`);
- `mode` (`llm` or `rule`).

It is `null` for a persona from before voice briefs until one has been composed; that happens
automatically.

### `POST /api/repositories/{id}/ghost/persona`

Body `{ "regenerate": false }`. Names the ghost now if it has no persona yet (normally unnecessary:
ghosts are named automatically). With `"regenerate": true`
it composes a revised identity as a new version; earlier versions, and their names, are kept and
listed in `revisions`. Returns the persona.

### `GET /api/repositories/{id}/decisions`

Query: `limit`, `offset`, `q`, `decision_type`, `classification` (`explicit` | `inferred`).
Each item has `problem_context`, `decision_summary`, `alternatives[]`, `observed_implementation`,
`outcome`, `explicit_or_inferred`, `decided_at`, `confidence` and `claim`. Also returns `by_type`.

### `GET /api/repositories/{id}/ambitions`

Query: `limit`, `offset`, `q`, `status` (`proposed`, `planned`, `in_progress`,
`partially_implemented`, `completed`, `unverified`). Returns `summary` and `by_status`.

### `GET /api/repositories/{id}/graph`

| Query | Meaning |
|---|---|
| `max_nodes` | 10–3000, default 160 |
| `relationship_type` | repeatable filter, e.g. `RESOLVES` |
| `include` | repeatable: `decision`, `ambition`, `milestone`, `contributor` |
| `focus` | a citation key to centre on, e.g. `issue:42` |

```json
{
  "nodes": [ { "id": "e:…", "kind": "evidence", "type": "commit", "label": "…", "key": "commit:1a2b3c4d5e", "url": "…", "degree": 3 } ],
  "edges": [ { "id": "r:…", "source": "e:…", "target": "e:…", "type": "RESOLVES", "origin": "documented", "basis": "closing keyword for #1 in commit message" } ],
  "totals": { "nodes": 127, "edges": 92 },
  "truncated": true
}
```

Node `kind`: `evidence`, `decision`, `ambition`, `milestone`, `contributor`. Nodes also carry `actor`,
`weight` (0–1 prominence measured at ingestion), `classification` (findings), `status`, `summary`
and, for milestones that span a period (phases, silences), `end_date`.
An ambition is dated by the earliest record that states it. With `contributor` included, people join
through `AUTHORED_BY` edges to the records already shown. Edge `origin`: `documented` or `inferred`.

### `GET /api/repositories/{id}/evidence/{evidence_id}`

One record in full: `content`, `metadata`, `linked[]` (edges with direction, type and basis) and
`claims[]` (findings that cite it).

### `GET /api/repositories/{id}/contributors`

Contributors by commit count, with recorded activity statistics. Query: `limit`.

### `GET /api/repositories/{id}/report`

The archaeological report as `text/markdown`, sent as a file download.

---

## Conversation

### `POST /api/repositories/{id}/chat`

```json
{ "message": "Which features were never completed?", "conversation_id": null }
```

Omit `conversation_id` to start a conversation; send the returned id for follow-ups.

```json
{
  "conversation_id": "…",
  "message": {
    "id": "…", "role": "assistant",
    "content": "… [pr:56] …",
    "evidence": [
      { "key": "pr:56", "source_type": "pull_request", "title": "…", "url": "https://github.com/…",
        "excerpt": "…", "occurred_at": "…", "classification": "EXPLICIT", "note": "…" }
    ],
    "metadata": { "mode": "llm", "grounded": true, "uncertainty": null }
  }
}
```

- `content` cites sources inline as `[key]`; every key appears in `evidence`.
- `metadata.mode` is `llm` or `extractive` (no model: findings are quoted).
- `metadata.grounded` is `true` only when every factual statement is cited and some record matched
  the question. It is `false` when the records do not cover the question, or when figures were left
  uncited.
- `metadata.register` is `conversational` (small talk, banter, imagination: it states no history,
  so an empty `evidence` list is expected) or `factual`.
- `metadata.uncited_claims[]` lists sentences that state figures without a citation after one repair
  attempt; `metadata.citation_repair` is `true` when the repaired answer was used, and
  `metadata.disclaimer_removed` when a leading disclaimer was dropped.
- `metadata.uncertainty` is `null` unless the question asked for a fact the records do not hold.
- The body may also carry `mode` - `ask` (default), `challenge`, `story`, `roast` or `unfinished` -
  which changes what is retrieved and how the ghost answers, and `context` - `{ "kind": "scenario",
  "id": "…" }` (a What If scenario, always presented to the ghost as hypothetical) or
  `{ "kind": "transmission" }` (the final observed chapter, whose records are added to the context).
- `metadata.claims[]` lists each factual sentence as `{text, keys, classification}`, where the
  classification is `EXPLICIT`, `INFERRED`, `SPECULATIVE`, `CONTRADICTED` (a cited record disagrees with
  a finding) or `UNVERIFIED` (figures with no record). `metadata.ghost_state` is how the ghost should be
  drawn (`speaking`, `storytelling`, `challenged`, `uncertain`). `metadata.focus.components` lists the
  modules named, carried into follow-ups, and `metadata.context` echoes the context.
- `metadata.intent` is the recognised kind of question (`casual`, `provocative`,
  `identity_challenge`, `origin`, `creator`, `decision`, `success`, `failure`, `feelings`,
  `unfinished`, …). `metadata.follow_up` says whether it was read as a follow-up, and
  `metadata.focus` records the subject and records carried to the next question.
  `metadata.core_records` counts the identity records added to the context.
- `metadata.support` is a lexical check of how well each cited sentence matches its records
  (`cited_sentences`, `weakly_supported`, `flagged`).
- **404** if the conversation belongs to another repository.

### `GET /api/conversations/{id}`

The conversation's messages in order, each with its evidence.

### `GET /api/repositories/{id}/suggested-questions`

Up to eight starter questions, built from what this repository's record can answer.

### `GET /api/repositories/{id}/seance-prompts`

```json
{ "ghost_name": "Little Daemon",
  "categories": [ { "key": "engineering", "title": "My engineering life",
                    "questions": ["Tell me about “Rejected CoffeeScript support”.", "Which approaches did you reject?"] } ] }
```

Categories: `origins`, `personality`, `engineering`, `unfinished`, `legacy`. A question appears only
when the record holds something to answer it with.

---

## The What If Engine

### `GET /api/repositories/{id}/whatif`

The real starting points (`anchors[]`: decisions with their alternatives, unfinished ambitions,
turning points, silences, the origin and the last activity, each with `date`, `summary`, citation
`keys` and their `evidence`), repository-specific `suggestions[]`, the saved `scenarios[]` (with
`parent_id` for branches of branches, `confidence`, `stage_titles`), the scenario `types`, whether a
model is configured (`llm`) and the history span.

### `POST /api/repositories/{id}/whatif/scenarios`

```json
{ "question": "What if the streams2 rewrite had shipped?", "scenario_type": "complete_feature",
  "anchor_id": "ambition:…", "horizon_months": 12, "assumptions": ["The maintainers stay"], "parent_id": null }
```

Simulates and stores a scenario (**201**). `result` holds:
- `historical_basis[]`: each `{statement, evidence_ids, kind: fact | inference}`, every one cited;
- `assumptions[]`;
- `stages[]`: each `{title, horizon, summary, changes, components: [{name, status: existing | new}],
  dependencies, grounded_in, confidence}`;
- `benefits[]`, `tradeoffs[]`, `risks[]`, `branch_points[]`;
- `confidence` (`low` / `moderate` / `high`) with `confidence_reason`, and `evidence_gaps[]`;
- `narration` and `ghost_view` (the ghost's voice, hypothetical);
- `validation_notes[]`: what the validator removed or changed.

`evidence[]` resolves every cited record. With `parent_id`, it branches from that scenario. **503**
`model_unavailable` when no model is configured or it cannot answer (nothing is invented). **404** for
a starting point or parent that does not belong to the repository.

### `GET /api/repositories/{id}/whatif/scenarios/{scenario_id}`

A saved scenario, without regenerating it.

### `POST /api/repositories/{id}/whatif/compare`

Body `{ "first_id": "…", "second_id": "…" }`. A qualitative comparison: a `summary`, then `rows[]`
(each `{dimension, first, second, leans: first | second | even | unclear, evidence_ids}`),
`insufficient_evidence[]` and `ghost_take`. Stored, so repeating it costs nothing.

## The Last Transmission

### `GET /api/repositories/{id}/transmission`

The final observed chapter, built on first visit (and after re-analysis), then kept. `data` holds:
- `period` (`start`, `end` = the last commit, `last_observed`, `commits`, `events_after`);
- `ending`: `status` is `archived`, `retired`, `silent` or `recent`, with `confidence`, `basis` and
  `keys`;
- `last_event`, `final_contributors`, `open_work`;
- `chapters[]` (`final_phase`, `last_change`, `unresolved`, `contributors`, `after`, `unanswered`):
  each has `facts` with keys, `artifacts` (records with their role) and `narration`, and is
  `available: false` with a `reason` when it has no records;
- `final_transmission`, the ghost's closing narration.

`mode` is `llm` or `records` (told plainly from the records when no model narrated it). A version told
plainly because the model failed is narrated again on a later visit, at most every ten minutes.

### `POST /api/repositories/{id}/transmission/rebuild`

Reconstructs and re-narrates it as a new version; earlier versions are kept.

## System

### `GET /api/health`

```json
{ "status": "ok", "version": "0.1.0", "database": "postgresql", "task_backend": "celery",
  "analysis": { "mode": "llm", "provider": "anthropic", "model": "claude-opus-5-5" },
  "github_authenticated": true, "embedding_provider": "hashing" }
```
