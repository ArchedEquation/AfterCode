# Requirements: Lost ambitions

## Introduction

Discover unfinished plans and classify them by what the record shows.

## Requirement 1: Find the plans

**User story:** As a maintainer recovering context, I want unfinished plans discovered, so that I know what the project intended.

### Acceptance criteria

1.1. WHEN the Ambition Detector runs THE SYSTEM SHALL examine documentation roadmaps, feature requests, unmerged pull requests, GitHub milestones, TODO comments and not-implemented stubs.
1.2. WHEN an ambition is stored THE SYSTEM SHALL record title, description, original source, status, related code where available, confidence and linked evidence.

## Requirement 2: Status follows the record

**User story:** As a careful reader, I want each plan's status to reflect evidence, so that proposed work is not mistaken for shipped work.

### Acceptance criteria

2.1. WHEN a plan is stored THE SYSTEM SHALL classify it as proposed, planned, in_progress, partially_implemented, completed or unverified.
2.2. WHEN an issue is closed and a commit or merged pull request resolves it THE SYSTEM SHALL classify it as completed and link the resolving record.
2.3. WHEN an issue is closed with no resolving commit or merged pull request THE SYSTEM SHALL classify it as unverified.
2.4. WHEN an agent's status conflicts with the issue or pull request record THE SYSTEM SHALL apply the record's status and keep the conflict.
2.5. WHEN a roadmap item is ticked or struck through THE SYSTEM SHALL classify it as completed; otherwise as planned.

## Requirement 3: History, not prediction

**User story:** As a reader, I want historical plans kept apart from speculation, so that I am not shown invented futures.

### Acceptance criteria

3.1. THE SYSTEM SHALL report only plans found in the records and SHALL NOT propose features or predict outcomes.
3.2. WHEN the user asks what the project wanted to become THE SYSTEM SHALL answer from the recovered ambitions.

## Requirement 4: Explore

**User story:** As a user, I want to browse and open ambitions, so that I can review the evidence for each.

### Acceptance criteria

4.1. WHEN ambitions are requested THE SYSTEM SHALL support a status filter and return counts per status and a summary.
4.2. WHEN an ambition is opened THE SYSTEM SHALL show its classification, confidence, related code and supporting evidence.
