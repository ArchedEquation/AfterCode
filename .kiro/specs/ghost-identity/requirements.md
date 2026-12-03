# Requirements: Ghost identity

## Introduction

Generate the repository's reconstructed identity strictly from validated findings.

## Requirement 1: An identity from evidence

**User story:** As a user meeting a dead project, I want a reconstructed identity, so that I understand what it was.

### Acceptance criteria

1.1. WHEN an investigation completes THE SYSTEM SHALL store a ghost profile with identity, biography, original vision, engineering philosophy, development personality and legacy summary.
1.2. WHEN identity attributes are generated THE SYSTEM SHALL cover, where the evidence allows: original purpose, development philosophy, architectural characteristics, development history, technical strengths, historical challenges, contributor relationships, unfinished ambitions, legacy and impact.
1.3. WHEN an attribute has no citation that resolves to stored evidence THE SYSTEM SHALL exclude it.
1.4. WHEN the biography contains an inline citation that does not resolve THE SYSTEM SHALL remove that citation before saving.

## Requirement 2: Explore each attribute

**User story:** As a user, I want to open the evidence behind any attribute, so that I can check it.

### Acceptance criteria

2.1. WHEN an attribute is displayed THE SYSTEM SHALL show its classification, verification status, confidence and a way to open its supporting evidence.
2.2. WHEN the biography is displayed THE SYSTEM SHALL render each resolved citation as a control that opens the cited record.

## Requirement 3: Honest about method

**User story:** As a user, I want to know how the identity was produced, so that I can weigh it.

### Acceptance criteria

3.1. WHEN the identity is displayed THE SYSTEM SHALL state the analysis mode (language model, mixed, or evidence-only), the number of excluded findings and any conflicts settled by the record.
3.2. THE SYSTEM SHALL NOT write in the voice of a contributor or attribute thoughts to one.

## Requirement 4: Regeneration

**User story:** As a maintainer, I want to regenerate the identity, so that it reflects new evidence or a newly configured model.

### Acceptance criteria

4.1. WHEN `analysis_only` is requested THE SYSTEM SHALL re-run the agents over stored evidence without contacting GitHub.
4.2. WHEN `force` is requested THE SYSTEM SHALL re-ingest and regenerate.
