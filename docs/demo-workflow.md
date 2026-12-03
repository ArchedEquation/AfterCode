# Demonstration workflow

A ten-minute walkthrough that exercises every module. Nothing here is pre-baked: results come from
whatever repository you summon, and with a language model configured the wording will differ from
run to run.

## Before you start

1. Start the stack (`docker compose up --build`, or the two local commands in the README).
2. Open <http://localhost:3000>.
3. Optional but recommended: set `GITHUB_TOKEN` so larger repositories are collected in full, and an
   LLM key for written narratives. Without a key the demo runs in **evidence-only mode**, which the UI
   labels everywhere.

Suggested repositories:

| Repository | Size | Why it demonstrates well |
|---|---|---|
| `defunkt/dotjs` | small, ~115 commits | Fast; a clear ending ("dotjs is dead. long live witchcraft") and many declined pull requests |
| `mojombo/grit` | medium, ~520 commits | Dependency history with recorded outcomes; years of unanswered requests |
| `request/request` | large, ~2,300 commits | 50+ dependency changes, structural changes, documented decisions, a dense Living Memory |

Keys `1`–`6` switch between sections at any time.

## Journey A — discover a dead project

1. In the **Summoning Chamber**, type `request/request` after `github.com /` and press **summon →**.
   - Try an invalid input first (`https://gitlab.com/a/b`): it is rejected with a clear message.
2. Watch the excavation log. Each layer is a real pipeline stage with real counts; the ghost assembles
   as the stages complete; the investigators list shows which agents are running and with which model.
   Capped collections appear under *Incomplete records*.
3. When the ghost has manifested it introduces itself: a name the language model chose after reading
   the repository (in our archive `request/request` became *The Hotness*, after a commit that
   promised "some new HOTNESS"), its archetype and a line in its own voice. Press **Meet** it.
4. On **Ghost Identity**, read its character: temperament, obsessions, how it speaks and its
   signature expression, each marked documented, inferred or interpretation, with sources. Open
   **why this name** to see the four names it considered and why it chose one. Below, its defining moments say *not established by the record* where the
   record cannot support one. Further down, the historical identity it is drawn from: choose a
   dimension (for example *Architecture*) and read the claim beside its sources.
5. Scroll to **Its story** and click a citation. The **evidence drawer** opens: what is claimed, how far
   the record goes, and each source with its excerpt, date, original link and a way to locate it in the
   Living Memory.

*Expected result: you understand what the project was and how it evolved, and can check any sentence.*

## Journey B — understand a technical decision

1. Open the **Decision Chamber** and search the case files for `hawk` (in `request/request`).
2. Read the dossier from left to right: **Discussed → Carried out → What followed**.
   - A decision with no recovered discussion says so in hatched text instead of inventing a reason.
   - The outcome is stated only when a later record shows it (for example a dependency removed again).
3. Open any source in a stage to read the original record.
4. Filter to **documented** or **inferred**; alternatives on record are drawn as a fork (chosen paths
   continue, declined ones stop).
5. Press **Explore its connections in the Living Memory**, then come back and **Ask the ghost**.

*Expected result: you can trace a decision to the commits and threads behind it.*

## Journey C — discover lost ambitions

1. Open **Lost Ambitions**. The strip at the top shows plans by recorded status; the arc fills as far
   as the record shows the work got.
2. Choose a status to filter. *Unverified* holds requests that were closed with no commit or merged pull
   request implementing them — Aftercode does not read "closed" as "done".
3. Select a plan: **Why it is classified this way**, where it was stated, work on it, the code it touches
   (as it stands at the last commit) and decisions that share a cited record.
4. Press **Explore it in the Living Memory**, or ask the ghost *"What did you always want to become?"*.

*Expected result: you know what the project intended and how far each plan got.*

## Journey D — the Living Memory

1. Open the **Living Memory**. Read the spatial grammar in its key (ⓘ): distance from the centre
   follows time (each contour is a year), direction is kind (each region is divided into the groups
   the record states), and only threads are connections. Region and group names sit round the rim;
   click one to frame it.
2. **Drag any record.** It follows the pointer, its threads follow it, its neighbourhood makes room,
   and it stays where you drop it (a pin marks it). Drag empty space to pan; scroll to zoom. Right-click
   a record for **Reset its position**, or reset the whole layout from the chip under the search box.
3. Search for `hawk` and choose a record. The panel shows the real record, the findings that cite it
   and every connection, split into incoming and outgoing. Click a thread on the map to see its type,
   direction and the record that states it.
4. Double-click a record to start an **Investigation**: the camera focuses, everything unrelated
   fades, and each record you follow is added to the trail (Backspace goes back).
5. Press **trace path**, then pick another record. The shortest chain of recorded links is drawn and
   listed step by step. **Connections only** and **expand** walk outward hop by hop.
6. Switch to **Time** and press play. The record grows outward month by month and pauses on each
   milestone with a caption; links appear only once both of their records exist. Choose a year from
   the chips to study one period.

*Expected result: you see the whole recorded history as one connected structure, and can rearrange
and walk it.*

## Journey E — converse

1. In the **Séance**, the ghost greets you by name. Pick a theme (*My origins*, *My engineering life*,
   *My unfinished ambitions*…); the questions are built from this repository's own records. The side
   panel states whether a language model is composing answers or the ghost is quoting the archive.
2. Read the reply: citations sit after the statements they support; *what the records cannot say*
   marks the limits; the right-hand column collects every record cited so far.
3. Ask a follow-up such as *Was that a good decision?*. The reply is marked *following* the earlier
   question and keeps its records. The conversation is restored if you reload the tab.
4. Ask *What do you think of your creator?* or *Do you feel lonely?*. The ghost stays in character but
   says what the records cannot establish, then offers what they do show.
5. Ask something the records cannot answer (*What is your favourite colour?*). The ghost says the
   records are silent instead of inventing an answer.

*Expected result: you can question the repository as one coherent, verifiable historical entity.*

## The Memory Archive

The landscape shows commits above the line and discussion below it; releases and structural changes
sit on the line; hatched stretches are observed silences, with their length. Drag to select a period
(the ledger below follows it), shift-drag to compare a second period, scroll to zoom, and choose a
contributor to reshape the landscape to their activity. Click any event to read its record and open its
connections in the Living Memory.

## Investigation paths

In the Living Memory, select a decision, an ambition, a release or a dependency change. Under
**Investigate a question** the panel offers what that record can answer: *Why was it decided?*,
*What happened to it?*, *What led to it?*, *Who introduced it?*. The answer is a path through the
record's own links, oldest first, each step with its relation and basis. Gaps are said plainly
("No record shows it being carried out").

## Finish

Open the **report** (the document icon at the foot of the navigation rail): the whole reconstruction
as a dossier, with each finding's classification and sources. Use **Print or save as PDF**, or
**Download as Markdown**.

## Showing the safety properties

- **Duplicate prevention** — summon the same repository again: you are offered the existing ghost
  (*Already in the archive*) rather than a second run.
- **Regeneration** — `POST /api/repositories/{id}/ingest` with `{"analysis_only": true}` re-runs the
  agents over stored evidence without calling GitHub (useful after adding an LLM key).
- **Rate limits** — without a token, a large repository shows *Incomplete records* warnings instead
  of failing.

## Journey F — the final chapter

1. Open **The Last Transmission** (key `7`, or from the Memory Archive). For `request/request` the title card
   states:
   - the last commit (11 Feb 2020) and the last observed activity (14 Aug 2024);
   - the last significant event, a typo fix in the deprecation note;
   - the final contributors and the work left open;
   - how the end can be stated: *retired by its own records*, with the records behind it.
2. Press **enter the final chapter**. Move with ← → or the progress bar:
   - each chapter has the ghost's narration, revealed as it is read;
   - readings with their records, and the real records as fragments - open any of them;
   - **hear it** reads the narration aloud.
3. In **The Unanswered Questions**, see what the records cannot establish (never people's private lives).
4. In **The Final Transmission**, choose a question. It opens the Séance, asked, with the final chapter
   carried as context.

## Journey G — the futures it never reached

1. In the **Decision Chamber**, open a decision and press **Imagine the road not taken**. The What If
   Engine opens with that decision selected and a question prefilled.
2. Look at the canvas. The ivory line is real history, solid to the last commit and dotted after it.
   Amber diamonds are real decisions; violet are unfinished ambitions; dashed violet stubs are
   suggested futures.
3. Press **simulate this future**. A cyan branch grows from the decision, its milestones materialise,
   and the panel shows:
   - what the records establish (cited);
   - the assumptions;
   - each hypothetical stage, with real components marked ◆ and new ones ◇;
   - risks and what the records cannot tell;
   - the ghost's narration, with **hear the ghost narrate**.
4. Choose a **branch point** to split this future again; the new branch leaves from the last milestone.
5. Tick two futures and press **compare the two**.
6. Ask the ghost *Would you have liked this direction?* in the panel, or continue in the Séance.
7. Pan by dragging, zoom with the wheel or + / −, drag a milestone to move its branch, press 0 to reset
   and space to pause the ambient motion.

