# Requirements: Repository ingestion (the Summoning Chamber)

## Introduction

Accept a public GitHub repository, collect its historical records safely, and report real progress.

## Requirement 1: Submit a repository

**User story:** As an open-source developer, I want summon a repository by pasting its URL, so that I can investigate it without any setup.

### Acceptance criteria

1.1. WHEN a user submits a URL, owner/name shorthand or SSH remote for github.com THE SYSTEM SHALL parse it into a validated owner and name.
1.2. WHEN the input is not a github.com repository, or contains credentials, ports or control characters THE SYSTEM SHALL reject it with `invalid_repository_url` and a readable message.
1.3. WHEN GitHub reports the repository missing or private THE SYSTEM SHALL return `repository_not_found` or `repository_not_accessible` and SHALL NOT attempt to clone it.
1.4. WHEN the same repository is registered again THE SYSTEM SHALL return the existing record with `already_registered: true` instead of creating a duplicate.

## Requirement 2: Collect the records

**User story:** As a software historian, I want every recoverable record collected, so that the reconstruction rests on the full history.

### Acceptance criteria

2.1. WHEN ingestion starts THE SYSTEM SHALL retrieve repository metadata, the default branch, commit history, tags, issues, pull requests, releases, milestones and discussion comments.
2.2. WHEN ingestion inspects code THE SYSTEM SHALL read the tree at the last commit, parse dependency manifests, extract imports and symbols, and collect TODO and not-implemented markers.
2.3. WHEN reading the repository THE SYSTEM SHALL use a bare clone and SHALL NOT execute any repository content.
2.4. WHEN an optional GitHub endpoint is rate limited or disabled THE SYSTEM SHALL continue with the records it has and record a warning.
2.5. WHEN a required GitHub call is rate limited beyond the wait budget THE SYSTEM SHALL fail the run with `github_rate_limited` and the reset time.

## Requirement 3: See real progress

**User story:** As a user watching the summoning, I want to see what the pipeline is actually doing, so that I can trust the progress display.

### Acceptance criteria

3.1. WHILE an investigation runs THE SYSTEM SHALL expose six stages with status, real detail text and start/finish timestamps through `GET /api/repositories/{id}/status`.
3.2. WHEN a stage fails THE SYSTEM SHALL mark that stage failed, leave later stages pending, and store a client-safe error message.
3.3. THE SYSTEM SHALL NOT display timed or simulated progress.

## Requirement 4: Stay within limits

**User story:** As an operator, I want bounded resource use, so that one large repository cannot exhaust the service.

### Acceptance criteria

4.1. WHEN a repository exceeds `MAX_REPO_SIZE_MB` THE SYSTEM SHALL refuse it before cloning.
4.2. WHEN history exceeds `MAX_COMMITS` or the tree exceeds `MAX_SOURCE_FILES` THE SYSTEM SHALL process the capped subset and record a warning.
4.3. WHEN an investigation is already queued or running THE SYSTEM SHALL refuse a second start with HTTP 409.
4.4. WHEN a finished investigation is requested again without `force` THE SYSTEM SHALL return the cached result and start nothing.
4.5. WHEN the API restarts during a run (inline jobs) THE SYSTEM SHALL mark the interrupted investigation failed so it can be re-summoned.
