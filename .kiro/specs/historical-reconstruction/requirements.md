# Requirements: Historical reconstruction (the Memory Archive)

## Introduction

Normalize raw records into one event model and reconstruct the project's chronology.

## Requirement 1: One event model

**User story:** As a developer of Aftercode, I want every record normalized into a common event model, so that agents and the UI handle one shape.

### Acceptance criteria

1.1. WHEN records are collected THE SYSTEM SHALL normalize them into events of type commit, issue_opened, issue_closed, pull_request_created, pull_request_merged, release_published, file_created, file_deleted, dependency_changed, architecture_changed or roadmap_updated.
1.2. WHEN an event is stored THE SYSTEM SHALL keep its original timestamp in UTC, its actor where known, its source URL and its original identifier.
1.3. WHEN the same history is ingested again THE SYSTEM SHALL NOT create duplicate evidence, and SHALL keep existing evidence ids.

## Requirement 2: A browsable timeline

**User story:** As a user exploring a dead project, I want an interactive timeline, so that I can see what happened and when.

### Acceptance criteria

2.1. WHEN the timeline is requested THE SYSTEM SHALL return events in chronological order with pagination.
2.2. WHEN filters are supplied THE SYSTEM SHALL filter by event type, minimum significance, search text and order.
2.3. WHEN an event is shown THE SYSTEM SHALL include its title, description, timestamp, type, contributor if known, source URL and supporting evidence.
2.4. WHEN the timeline is requested THE SYSTEM SHALL also return the monthly activity histogram, including months with no commits.

## Requirement 3: Milestones

**User story:** As a software historian, I want the moments that mattered identified, so that I can grasp the arc quickly.

### Acceptance criteria

3.1. WHEN the Historian runs THE SYSTEM SHALL identify the origin, notable releases, turning points, phases, inactivity gaps and last recorded activity.
3.2. WHEN a gap in the commit record is reported THE SYSTEM SHALL state its length and SHALL NOT state a cause unless a cited record gives one.
3.3. WHEN a milestone's date differs from every cited record by more than 45 days THE SYSTEM SHALL replace it with the evidence date and record the conflict.
3.4. WHEN an interpretation is attached to a milestone THE SYSTEM SHALL display it separately from the factual description.
