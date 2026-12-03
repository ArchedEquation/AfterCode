---
inclusion: always
---

# Evidence-grounding policy

This is the rule set that makes Aftercode trustworthy. Code that weakens it is a regression even if
every test passes.

## Claims

Every AI-generated historical claim is stored as an `analysis_claims` row with:
claim text, classification, confidence, reasoning, status, validation record, and linked evidence
(`claim_evidence`: `supports`, `discussed_in`, `implements`, `proposes`, `contradicts`).

| Classification | Meaning | Requirement |
|---|---|---|
| `EXPLICIT` | A cited record states it directly | ≥ 1 citation that resolves to stored evidence |
| `INFERRED` | Derived from several records | ≥ 1 resolving citation **and** stated reasoning |
| `SPECULATIVE` | A hypothesis | Never shown as fact; status is always `speculative` |

## Validation (`app/evidence/validator.py`)

1. **Deterministic verification decides status**: citation keys resolve to evidence of *this*
   repository; classification rules hold; schema is intact.
2. **Semantic support is a separate, labelled heuristic.** It is reported, and never changes status.
3. Unresolved citations are dropped and recorded (`citations_dropped`).
4. A finding with **zero** resolving citations is excluded from the product entirely.
5. Contradicting evidence is kept and marks the claim contested. Never delete a contradiction.
6. The Narrative Curator may cite only evidence already vetted upstream (`allowed_keys`).

## Never

- Never fabricate a URL, commit hash, issue number, date, quotation or citation key. URLs come from
  GitHub API responses or are built from the verified owner/name/sha.
- Never create a relationship from temporal proximity alone. Edges need a textual or structural
  basis, recorded in `relationships.basis`.
- Never claim an outcome (faster, more reliable, widely adopted) without a record that says so.
  Use `"No record of the outcome was recovered."`
- Never read a closed issue as "implemented". GitHub marks every ordinary close as *completed*;
  only a resolving commit or merged pull request proves implementation.
- Never attribute motives, feelings or private circumstances to a contributor. Describe recorded
  activity ("stopped appearing in the commit record after 2019"), not reasons.
- Never impersonate a contributor. The ghost speaks as the repository.
- Never hardcode results for a demo repository, and never return a mock AI response in a real path.

## Reconciliation

When an agent's reading conflicts with the stored record (a date, an ambition's status, a decision
marked explicit without a discussion), **the record wins** and the disagreement is saved in
`analysis.conflicts` and shown to the user.

## Conversation

Retrieve before answering; answer only from retrieved context; strip any citation not in that
context; say plainly when the records fall silent (`grounded: false`). Each answer carries an evidence
drawer: source type, title, original URL, excerpt, timestamp, classification.
