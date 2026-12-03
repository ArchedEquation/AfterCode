# Requirements: Decision archaeology (the Decision Chamber)

## Introduction

Recover engineering decisions and separate documented decisions from inferred ones.

## Requirement 1: Recover decisions

**User story:** As a developer evaluating old software, I want the important engineering decisions reconstructed, so that I understand why the code looks the way it does.

### Acceptance criteria

1.1. WHEN the Decision Archaeologist runs THE SYSTEM SHALL consider dependency changes, source-tree changes, debated or design-related threads and first build/delivery configuration as decision candidates.
1.2. WHEN a decision is stored THE SYSTEM SHALL record title, problem context, decision summary, alternatives, observed implementation, known outcome, type, explicit-or-inferred classification and confidence.
1.3. WHEN a decision is stored THE SYSTEM SHALL link discussion evidence, implementation evidence and contradicting evidence separately.

## Requirement 2: Documented versus inferred

**User story:** As a careful reader, I want to know which decisions are documented, so that I do not mistake a guess for a record.

### Acceptance criteria

2.1. WHEN a recovered discussion is linked to the change THE SYSTEM SHALL classify the decision as explicit.
2.2. WHEN only the change survives THE SYSTEM SHALL classify the decision as inferred and state its reasoning.
2.3. WHEN a decision is marked explicit but none of its cited discussions resolves THE SYSTEM SHALL downgrade it to inferred and record the conflict.
2.4. WHEN no discussion was recovered THE SYSTEM SHALL say so in the problem context instead of supplying a rationale.

## Requirement 3: Outcomes only from records

**User story:** As a careful reader, I want outcomes stated only when recorded, so that I am not told a change succeeded without proof.

### Acceptance criteria

3.1. WHEN later records show a dependency was removed again or is still declared THE SYSTEM SHALL report that as the outcome and cite it.
3.2. WHEN no later record shows the outcome THE SYSTEM SHALL state "No record of the outcome was recovered."
3.3. THE SYSTEM SHALL NOT claim performance, reliability or adoption outcomes without a cited record.

## Requirement 4: Search and follow up

**User story:** As a user, I want to find a decision and ask about it, so that I can trace it to the original evidence.

### Acceptance criteria

4.1. WHEN decisions are requested THE SYSTEM SHALL support search text, type and classification filters with pagination.
4.2. WHEN a decision is opened THE SYSTEM SHALL show its context, implementation, alternatives, outcome and evidence.
4.3. WHEN the user chooses to ask about a decision THE SYSTEM SHALL open the séance with a question about it.
