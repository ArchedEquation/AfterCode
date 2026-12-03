# Evaluation

Aftercode's claims about a repository are only useful if they hold up against the record. This
document describes how the reconstruction, the ghost's persona and the séance are evaluated, and
reports the latest results. Every number below was produced by a run of the evaluation; nothing is
estimated. A metric that was not run is reported as *not run*.

```bash
cd backend
python -m app.evaluation                    # stored investigation and persona; no model calls
python -m app.evaluation --live             # also holds real conversations with each ghost (needs an LLM)
python -m app.evaluation --repo defunkt/dotjs --out results.json
python -m app.evaluation --persona          # the conversational personality suite (needs an LLM)
python -m app.evaluation --persona --judge  # ... plus model-judged voice and a blind attribution test
```

The command prints a table and writes the full results, including every answer, every match and
every flagged sentence, to `backend/.data/evaluation/latest.json` (or `--out`). Conversations held
for the evaluation are rolled back, so the archive is not changed.

## The test set

[`backend/app/evaluation/gold.json`](../backend/app/evaluation/gold.json) holds facts, decisions and
ambitions for five real repositories, chosen to cover different kinds of history:

| Repository | Why it is in the set |
|---|---|
| `request/request` | large, established (2,270 commits) |
| `mojombo/grit` | many unfinished ambitions |
| `defunkt/dotjs` | contradictory records: a decision is titled as a replacement that never happened (PR #35 was closed unmerged) |
| `ArchedEquation/StyleForge-3d` | a research project whose README documents six failed attempts |
| `archashikamal/Blog-writing-Agent` | very little history: three commits in sixteen minutes |

Each entry names the record it was checked against (`verified`). Every one was checked by reading
that stored record (its title, state, dates and content) before it was added; nothing was taken from
Aftercode's own findings without checking the record behind it. The set is small (21 questions, 17
decisions, 7 ambitions), so treat the rates as indicative, not as benchmarks.

## Metrics

| Metric | What it measures |
|---|---|
| Evidence retrieval accuracy | Share of gold questions whose expected record is among the records retrieved to answer it |
| Citation validity (findings) | Share of citations proposed by the investigating agents that resolve to a stored record of the repository (the validator drops the rest) |
| Claim support rate (findings) | Share of stored findings whose classification rule held (status *verified*) |
| Unsupported claim rate | Findings excluded because no citation resolved, as a share of all findings proposed |
| Decision reconstruction accuracy | Share of gold decisions found among the reconstructed decisions, of the right kind where the set specifies one (for example a rejected alternative) |
| Ambition classification accuracy | Share of gold ambitions found with an acceptable status (a rejected proposal may be *proposed* or *unverified*, never *completed*) |
| Persona traits backed by a record | Share of persona traits that cite a record, rather than being marked *interpretation* |
| Name fits the repository | The name's explanation cites a record and uses words from the repository's subject (its description, README, topics, recurring commit subjects, or the gold set's subject terms) |
| Names distinct across ghosts | No two ghosts share a name |
| Conversational relevance *(live)* | Share of gold questions whose answer cites an expected record, or uses an expected term in an answer marked grounded |
| Citation validity (conversation) *(live)* | Share of the ghost's citations that resolve to a record retrieved for the question |
| Weakly supported cited sentences *(live)* | Share of cited sentences whose content words mostly do not appear in the records they cite (a lexical check) |
| Follow-up resolution *(live)* | A follow-up such as "was that a good decision?" is recognised as one and answered about the earlier subject |
| Off-topic question rejected *(live)* | "What is your favourite pizza topping?" is not answered as if the record covered it |
| Persona consistency *(live)* | Share of answers that stay in character: no stock assistant phrases and no narrating itself from outside ("the project rejected…") unless it also speaks as "I"; multiplied by whether its name is unchanged after the conversation |
| Answers using the first person *(live)* | Share of answers that use "I" or "my" at all (terse personas often answer in fragments without pronouns) |

## Latest results

Run on 2026-11-22 with `--live`, through the OpenAI-compatible provider (Cerebras, `qwen-3.8-27b`,
reasoning effort low), against the five repositories in the local archive, after the séance was
rebuilt around the persona (see [Conversational personality](#conversational-personality)). All 21
conversational answers were composed by the model.

| Metric | dotjs | grit | request | StyleForge-3d | Blog-writing-Agent | Mean |
|---|---|---|---|---|---|---|
| Evidence retrieval accuracy | 100% | 100% | 100% | 100% | 100% | 100% |
| Citation validity (findings) | 100% | 96% | 98% | 100% | 100% | 99% |
| Claim support rate (findings) | 100% | 100% | 100% | 100% | 100% | 100% |
| Unsupported claim rate (findings excluded) | 2% | 8% | 10% | 0% | 0% | 4% |
| Decision reconstruction accuracy | 100% | 100% | 100% | 100% | 100% | 100% |
| Ambition classification accuracy | 100% | 100% | 100% | no gold items | 100% | 100% |
| Persona traits backed by a record | 100% | 100% | 100% | 100% | 100% | 100% |
| Name fits the repository | 100% | 100% | 100% | 100% | 100% | 100% |
| Conversational relevance | 100% | 100% | 100% | 100% | 100% | 100% |
| Citation validity (conversation) | 100% | 100% | 92% | 100% | 100% | 98% |
| Weakly supported cited sentences | 10% | 7% | 4% | 0% | 0% | 4% |
| Follow-up resolution | 100% | 100% | 100% | 100% | 100% | 100% |
| Off-topic question rejected | 100% | 100% | 100% | 100% | 100% | 100% |
| Persona consistency (stays in character) | 100% | 100% | 100% | 100% | 100% | 100% |
| Answers using the first person | 50% | 20% | 40% | 0% | 50% | 32% |

Names distinct across ghosts: yes. The ghosts were *Default.js* (dotjs), *Loose Object* (grit),
*The Hotness* (request), *Ew* (StyleForge-3d) and *The Unpublished* (Blog-writing-Agent). Their earlier,
first-generation names (*Little Daemon*, *The Flint*, *The Shallow End*, *The Meow Forge*, *The
Sixteen-Minute Press*) are kept in each ghost's revision history.

Compared with the run before the rebuild (2026-11-21), the share of weakly supported cited sentences
fell from 16% to 4%, and staying in character rose from 93% to 100%. The first-person rate fell from
77% to 32%. That is the voice briefs at work: several personas speak in fragments by design (*Loose
Object*'s brief says to prefer "Objects written atomically." over "I made sure the objects were
written atomically."). It is reported, not targeted.

### What the runs changed

- **First run.** Persona consistency was 56% and conversational relevance 96%. Many answers were
  accurate but narrated in the third person, and one correct answer named "PR #1966" without a
  bracketed citation. Fix: a first-person instruction beside each question, and explicit record
  mentions are linked when the record was retrieved. Both rose (89%, 100%).
- **Re-named ghosts.** After the ghosts were re-named from first-hand reading, their personas became
  much terser ("speaks in 4-word fragments", "a single syllable"). Terse answers sometimes dropped
  their citations, and often their pronouns. Fix: an answer that cites nothing although records were
  retrieved is asked for once more with its citations (cited-sentence support then improved).
- **One gold correction.** `defunkt/dotjs` has two identical "first draft" commits (same author,
  second and message); the gold entry now accepts either.
- **Persona consistency, refined.** Measuring "uses I or my" penalised in-character fragments such
  as "July 26, 2018. One file. +7, -0." The metric now measures staying in character (no assistant
  phrases, no third-person self-narration), and the first-person rate is reported beside it.

**Run-to-run variance is large.** With 2 to 6 questions per repository, one answer moves a
repository's rate by 17 to 50 points. The same code gave dotjs 50% one run and 100% the next on the
earlier consistency measure, and the weak-sentence share ranged from 7% to 16% across runs.

## Conversational personality

`python -m app.evaluation --persona` asks every ghost the same eleven questions, worded the same way:
casual ("yo bruder how is being a ghost"), humorous, historical, technical, contributors,
unfinished, subjective, a follow-up pair, insufficient evidence ("what was your creator's favourite
food?") and an identity challenge. The conversations are rolled back. The definitions are in
[`personality.py`](../backend/app/evaluation/personality.py).

| Metric | What it measures |
|---|---|
| Stays in character | No stock assistant phrases, never calls itself an AI, no narrating itself from outside unless it also says "I" |
| Answers without a leading disclaimer | The first sentence is not "The records cannot establish…" (a missing-fact admission on the insufficient-evidence question does not count) |
| Specific to its repository | The answer cites one of its records or uses its own vocabulary (from its voice brief) |
| Citation validity | Share of its proposed citations that resolved to a record in context |
| Answers with uncited figures | Share of answers still stating numbers without a citation after the repair (lower is better) |
| Follow-up keeps its subject | "was that avoidable?" is read as a follow-up to the previous question |
| Admits a missing record, briefly | The insufficient-evidence answer admits the gap with no uncited figures, and no small-talk answer carries an uncertainty note |
| Humour taken from a cited record | The roast cites a record |
| Small talk shorter than history | The casual answer is shorter than the historical one |
| Cross-ghost similarity | Mean Jaccard overlap of content words between different ghosts' answers to the same question (names, citations and figures removed); they are reported as alike above 0.2 on average or 0.35 for any pair |
| Blind attribution *(--judge)* | A model is shown each ghost's persona and every ghost's anonymised answer to five of the questions, and must say which ghost said what. Chance is 1 in 5 |
| Judge scores *(--judge)* | Per answer, 1-5 for persona match, naturalness and directness, and whether the ghost as a whole sounds generic |

Answers the model failed to compose (the séance then quotes the archive) are excluded from every
metric and reported in a warning. They show nothing about the personality.

### Latest results

Run on 2026-11-22 with `--persona --judge`, same provider and model, 55 answers, all composed by the
model.

| Metric | Default.js | Loose Object | The Hotness | Ew | The Unpublished |
|---|---|---|---|---|---|
| Stays in character | 100% | 100% | 91% | 100% | 91% |
| Answers without a leading disclaimer | 100% | 100% | 100% | 100% | 100% |
| Specific to its repository | 100% | 90% | 100% | 100% | 100% |
| Citation validity | 100% | 98% | 100% | 100% | 100% |
| Answers with uncited figures | 0% | 9% | 0% | 0% | 0% |
| Follow-up keeps its subject | 100% | 100% | 100% | 100% | 100% |
| Admits a missing record, briefly | 100% | 100% | 100% | 100% | 100% |
| Humour taken from a cited record | 100% | 100% | 100% | 100% | 100% |
| Small talk shorter than history | 100% | 100% | 100% | 100% | 100% |
| Mean words per answer | 38 | 56 | 66 | 69 | 88 |
| Judge: persona match (1-5) | 4.64 | 4.45 | 4.27 | 4.73 | 4.91 |
| Judge: naturalness (1-5) | 4.64 | 4.18 | 4.27 | 4.73 | 5.00 |
| Judge: directness (1-5) | 5.00 | 4.73 | 4.45 | 5.00 | 5.00 |
| Judge: sounds generic | no | no | no | no | no |

The ghosts do not sound alike:
- **Cross-ghost similarity** was 0.043. The most similar pair (Ew and The Unpublished) scored 0.057.
- **Blind attribution:** the judge placed 25 of 25 anonymised replies with the right ghost (5/5 on
  each question; chance 20%).
- **One shared opening:** three ghosts began the insufficient-evidence answer with "Not in my log",
  a phrase the voice-brief instructions had offered as an example. The example has been removed, and
  each new voice is now shown the other ghosts' lines so it can avoid them.

Asked "yo bruder how is being a ghost" in the first live check after the rebuild:

| Ghost | Answer |
|---|---|
| Default.js | seven lines. a period. that's the whole feeling. [commit:434eaba374] |
| Loose Object | Quiet. 338 days of not writing a thing [commit:b49a6ff4cc]. Objects intact. |
| The Hotness | Like a HEAD request. Acknowledged, minimal response, nothing gets body. The silence before the note was 257 days. [commit:212570b697] |
| Ew | Ninety-seven days of nothing in the middle. That's the closest I get to haunting [commit:8777cfc973, commit:fb682d2590]. The gaps are where I actually live. |
| The Unpublished | Sixteen minutes of being alive, then the rest is just being here. [repo:metadata] I am in closed_book mode. A book that closed before it was opened. |

What the misses were:
- **One answer narrated from outside.** The Unpublished said "the repository went quiet".
- **One answer named five contributors without a citation** for that sentence (Loose Object).
- **One answer failed outright.** The Hotness's "what's still unfinished?" ran out of output tokens
  while reasoning, and the séance fell back to quoting records with "I have no language model to
  speak through". That is its 91% in character; the judge called it a leak. The suite now excludes
  such answers instead of scoring them. Two fixes followed this run:
  - séance calls now allow 8,000 output tokens, and once more the full budget when cut off;
  - a failure is now reported as "my voice gave out", not as a missing model.

### How the personality runs changed the séance

1. **Before (diagnosis).** In the stored conversation from the user's report, The Hotness answered
   "yo bruder how is being a ghost" with disclaimers, and the records panel said "Nothing cited
   yet". Six causes:
   - the system prompt and the feelings guidance *instructed* disclaimers;
   - facts reached the model through the identity text without their records, so its citations
     were dropped (5 that turn) and the drawer came back empty;
   - small talk retrieved nothing relevant;
   - the citation repair ran only for answers marked grounded;
   - the persona was a few descriptive lines, with no voice rules;
   - every answer was asked for an uncertainty sentence.
2. **Rebuild.** The changes:
   - a persona-first system prompt, with a voice brief per persona;
   - core records in every context, so self-knowledge is citable;
   - small-talk, jab and identity-challenge intents;
   - repair triggered by uncited figures, whatever the answer claims;
   - "conversational" answers that need no records;
   - a leading-disclaimer filter.

   First live check: no disclaimers, distinct voices, evidence on every answer.
3. **First suite run.** No disclaimers, cross-ghost similarity 0.050, judge persona match 4.45 to
   4.91. Uncited figures reached 27% for The Hotness, but most were false positives: digits inside
   names ("streams2"), list numbers, and fragments sharing the citation that follows them ("Five
   files. 259 lines. May 2010. [commit:…]"). The detector was corrected. Real slips (calling itself
   "the repository", hedging on "was that avoidable?") got two prompt lines.
4. **Second suite run** (the table above). Uncited figures were 0% for four ghosts and 9% for one,
   and blind attribution was 25/25.
5. **A failed run, excluded.** A further run hit `HTTP 402` from the provider part-way, so every
   answer was quoted from the archive; its "the ghosts sound alike" verdict measured the fallback,
   not the ghosts. It is kept as `.data/evaluation/personality-failed-402.json`, and the suite now
   excludes and reports such answers instead of scoring them. The same outage made the voice briefs
   being recomposed at that moment fall back to rule-composed voices. A rule-composed voice is now
   upgraded automatically once the model is reachable again (at backend start, or at the next
   re-analysis), and replaced only if the model actually answers.

## Limits — read these before trusting the numbers

- **The gold set is small** and was assembled by checking stored records, not by independent human
  annotators. Rates on five repositories do not generalise to every repository.
- **Retrieval questions name their subject** ("Did you switch from eslint to standard?"), which
  favours retrieval. Paraphrased questions that share no words with the record are harder for the
  default lexical embedder.
- **Claim support for findings is a rule check.** *Verified* means every citation resolved and the
  classification rule held. It does not prove the record supports the sentence; read the sources.
- **The weak-sentence check is lexical.** It flags genuine miscitations, such as yearly commit counts
  cited to two release records that do not contain them. It also flags correct sentences phrased
  differently from their source: "February 2014" against a record dated "2014-02-03", or a silence
  computed from two commit dates. It is a reading aid, not a verdict.
- **Persona consistency is a proxy:** no stock assistant phrases and no third-person self-narration.
  It does not judge whether the tone matches the persona's described style; the personality suite's
  judge scores and blind attribution do, and the answers are in the JSON results.
- **The personality judge is the same model that wrote the answers.** It may favour its own phrasing,
  and its scores are not human ratings. Blind attribution is the harder test: it needs no taste, only
  the ability to tell five voices apart. It can still use subject matter (each ghost's facts differ)
  as well as voice.
- **Uncited figures are found lexically:** a sentence with a number and no citation, unless one of
  the next two short fragments carries one. It does not see uncited claims made in words alone ("a
  month", "most of them").
- **Eleven questions per ghost** is a small sample; one answer moves a ghost's rate by 9 points.
- **Name fit is a coarse check:** whether the explanation cites a record and uses the repository's
  subject words. Whether a name is *good* is a matter of taste the evaluation does not score.
- Results depend on the model and on the archived data; a different model, or a re-investigation,
  will give different numbers. Re-run the command rather than relying on this table.
