# Requirements: Historical evidence graph (the Memory Graph)

## Introduction

Represent how records relate, with the provenance of every link, and make it explorable.

## Requirement 1: Documented relationships

**User story:** As a researcher, I want the links between records reconstructed, so that I can follow a thread from issue to commit to release.

### Acceptance criteria

1.1. WHEN a commit message or pull request description uses a closing keyword for an issue number that was collected THE SYSTEM SHALL create a RESOLVES edge.
1.2. WHEN a record mentions another collected record by number THE SYSTEM SHALL create a REFERENCES edge.
1.3. WHEN GitHub records a merge commit for a pull request, or a commit subject names one THE SYSTEM SHALL create an IMPLEMENTS edge.
1.4. WHEN a dependency or structure change is computed from a commit THE SYSTEM SHALL create an INTRODUCED_BY edge to that commit.
1.5. WHEN code in one directory imports from another THE SYSTEM SHALL create a DEPENDS_ON edge with the import count as its basis.

## Requirement 2: Provenance

**User story:** As a sceptical user, I want to know why two records are linked, so that I can judge the link myself.

### Acceptance criteria

2.1. WHEN an edge is stored THE SYSTEM SHALL record its origin (documented or inferred) and a basis describing the textual or structural reason.
2.2. THE SYSTEM SHALL NOT create an edge from temporal proximity alone.
2.3. WHEN a record refers to an item that was not collected THE SYSTEM SHALL NOT create an edge to it.
2.4. WHEN a finding cites evidence THE SYSTEM SHALL expose that link as an edge marked documented for EXPLICIT claims and inferred otherwise.

## Requirement 3: Explore the graph

**User story:** As a user, I want an interactive graph, so that I can navigate the history visually.

### Acceptance criteria

3.1. WHEN the graph is requested THE SYSTEM SHALL return nodes and edges limited to `max_nodes`, preferring findings and well-connected evidence, and SHALL state whether it was truncated.
3.2. WHEN relationship types or finding kinds are selected THE SYSTEM SHALL filter the graph accordingly.
3.3. WHEN a citation key is given as `focus` THE SYSTEM SHALL return that record and its neighbourhood.
3.4. WHEN a node is selected THE SYSTEM SHALL show the record's content, its source link, the findings citing it and its visible edges with their basis.
