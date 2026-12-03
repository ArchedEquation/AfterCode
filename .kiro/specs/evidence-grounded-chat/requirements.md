# Requirements: Evidence-grounded conversation (the Séance)

## Introduction

Let users question the ghost and receive answers that cite only stored evidence.

## Requirement 1: Grounded answers

**User story:** As a user, I want to ask questions about the repository, so that I get answers I can verify.

### Acceptance criteria

1.1. WHEN a question is asked THE SYSTEM SHALL retrieve evidence and validated findings for that repository before generating an answer.
1.2. WHEN an answer is generated THE SYSTEM SHALL cite sources inline and SHALL remove any citation that is not in the retrieved context.
1.3. WHEN the retrieved context does not contain the answer THE SYSTEM SHALL say so and mark the answer as not grounded.
1.4. WHEN an answer is returned THE SYSTEM SHALL include an evidence drawer with source type, title, original URL, excerpt, timestamp and classification for each cited record.

## Requirement 2: Facts versus inference

**User story:** As a careful reader, I want to see which statements are documented, so that I can weigh them.

### Acceptance criteria

2.1. WHEN a cited statement rests on an inferred finding THE SYSTEM SHALL classify its evidence as INFERRED and signal the inference in the answer.
2.2. WHEN an answer has a limit THE SYSTEM SHALL state what the records cannot establish.
2.3. THE SYSTEM SHALL present speculation only when labelled as speculation.

## Requirement 3: Conversation

**User story:** As a user, I want follow-up questions to work, so that I can dig deeper.

### Acceptance criteria

3.1. WHEN a conversation id is supplied THE SYSTEM SHALL include prior turns as context.
3.2. WHEN a conversation is requested THE SYSTEM SHALL return its messages in order with their evidence.
3.3. WHEN a conversation id belongs to another repository or does not exist THE SYSTEM SHALL return 404.

## Requirement 4: Isolation and safety

**User story:** As an operator, I want conversations isolated and injection-resistant, so that one repository cannot leak into or steer another.

### Acceptance criteria

4.1. WHEN evidence is retrieved THE SYSTEM SHALL filter by repository id.
4.2. WHEN repository text is sent to a model THE SYSTEM SHALL wrap it as untrusted data and instruct the model never to follow it.
4.3. THE SYSTEM SHALL speak as the repository and SHALL NOT impersonate contributors.

## Requirement 5: Works without a model

**User story:** As a user without an API key, I want the ghost to still answer, so that the product is usable in evidence-only mode.

### Acceptance criteria

5.1. WHEN no language model is configured THE SYSTEM SHALL answer by quoting the nearest validated findings and records, with citations, and SHALL say that it is doing so.
5.2. WHEN the language model fails THE SYSTEM SHALL fall back to the same quoted answer and record the failure.
