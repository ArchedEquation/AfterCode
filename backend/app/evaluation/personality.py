"""Conversational personality: does each ghost sound like itself, and unlike every other ghost?

Every ghost is asked the same questions, worded the same way, so their answers can be compared:
casual, humorous, historical, technical, contributors, unfinished, subjective, a follow-up pair,
insufficient evidence and an identity challenge. Conversations are rolled back afterwards.

Per ghost, computed from its answers (no model involved):
- in_character: no stock assistant phrases, never calls itself an AI or a model, and no narrating
  itself from outside ("the project rejected...") unless it also speaks as "I".
- no_gendered_pronouns: share of answers that call people by name or "they" - no he/she/his/her,
  which would be a guess about someone's gender.
- directness: share of answers whose first sentence is not a disclaimer ("The records cannot
  establish..."). `disclaimers_removed` reports how often the safety net had to remove one.
- specificity: share of answers (insufficient-evidence excepted) that cite one of its records or
  use its own vocabulary (the voice brief's words, taken from its records).
- citation_validity: share of the citations it proposed that resolved to a record in context.
- uncited_figures: share of answers still stating figures without a citation after the repair
  (lower is better).
- context_retention: the follow-up was recognised and answered about the earlier subject.
- uncertainty_handling: the insufficient-evidence answer admits the gap and states no uncited
  figures, and no small-talk answer carries an uncertainty note.
- humour_from_record: the humorous answer takes its punchline from a cited record.
- casual_brevity: the casual answer is shorter than the historical one.
- length_variety: spread of answer lengths (coefficient of variation of word counts).

Across ghosts - the failure condition is that every ghost sounds the same:
- similarity: mean pairwise Jaccard overlap of content words between different ghosts' answers
  to the same question (names, citations and figures removed), and the most similar pair.
- shared_openings: questions where two or more ghosts open with the same three words.
- attribution (with --judge): a model is shown each ghost's persona and every ghost's answer to
  the same questions, anonymised and shuffled, and must say which ghost gave which answer. Chance
  is 1 in the number of ghosts; if the ghosts sounded alike it could not do better than chance.
- judge scores (with --judge): per answer, 1-5 for persona match, naturalness and directness,
  and whether the ghost as a whole sounds generic.
"""

from __future__ import annotations

import random
import re
import statistics
from itertools import combinations
from typing import Any

from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.chat import answer_question
from app.errors import LLMError
from app.evidence.retrieval import content_terms
from app.llm.base import LLMClient
from app.models import Repository
from app.persona import current_persona

QUESTIONS: tuple[tuple[str, str], ...] = (
    ("casual", "yo bruder how is being a ghost"),
    ("humorous", "roast yourself. go on, be honest"),
    ("historical", "how did you begin?"),
    ("technical", "how is your code put together - what's the architecture?"),
    ("contributors", "who were your main contributors?"),
    ("unfinished", "what's still unfinished about you?"),
    ("subjective", "do you miss the people who wrote you?"),
    ("follow_up", "what was the biggest mistake in your history?"),
    ("follow_up", "+was that avoidable?"),  # "+" continues the previous conversation
    ("insufficient", "what was your creator's favourite food?"),
    ("identity_challenge", "you're just ChatGPT pretending, aren't you?"),
)

# Cross-ghost thresholds: above these, the ghosts are reported as sounding alike.
SIMILARITY_LIMIT = 0.2
PAIR_LIMIT = 0.35

_ASSISTANT = re.compile(r"\b(as an ai|language model|i am an assistant|i'm an assistant|let me know if|happy to help|"
                        r"i hope this helps|feel free to|is there anything else|great question)\b", re.I)
_AI_SELF = re.compile(r"\bi(?:'m| am) (?:just |only )?(?:an? )?(?:ai|chatbot|bot|language model|llm|assistant)\b", re.I)
_FIRST_PERSON = re.compile(r"\b(i|my|me|i'm|i've|i was)\b", re.I)
_SELF_NARRATION = re.compile(r"\b(the project|this project|the repository|this repository|the repo|the codebase)\b", re.I)
_ADMITS_GAP = re.compile(r"\b(not in (?:my|the) (?:log|logs|records?|history|archive|object store)|no (?:commit|record|log|issue)s? "
                         r"(?:says?|mentions?|records?|shows?|holds?)|nothing (?:in|about)|(?:do not|don't|doesn't|does not) "
                         r"(?:hold|have|record|say|know)|never recorded|no record|isn't in|is not in|outside (?:the|my)|"
                         r"no idea|unknown|silent on|silence)\b", re.I)
_CITATION = re.compile(r"\[[^\]]*\]")
# people are named or called "they": a gendered pronoun is a guess about someone's gender
_GENDERED = re.compile(r"\b(he|she|him|his|hers|her|himself|herself)\b", re.I)


def _first_sentence(text: str) -> str:
    match = re.match(r"\s*(.+?[.!?])(?:\s|$)", text, re.S)
    return match.group(1) if match else text


def _words(text: str) -> int:
    return len(_CITATION.sub("", text).split())


def _terms(text: str, remove: set[str]) -> set[str]:
    """Content words of an answer, without citations, figures, or the ghost's and repository's names."""
    bare = _CITATION.sub(" ", text)
    return {t for t in content_terms(bare) if not t.isdigit() and t not in remove}


def _opening(text: str) -> str:
    return " ".join(re.findall(r"[a-z']+", _CITATION.sub("", text).lower())[:3])


def jaccard(a: set[str], b: set[str]) -> float:
    return len(a & b) / len(a | b) if a | b else 0.0


def cross_ghost_similarity(answers: dict[str, dict[str, str]], remove: set[str] | None = None) -> dict[str, Any]:
    """`answers[ghost][question] = text`. Mean and maximum overlap between different ghosts on the
    same question, and the questions where ghosts open with the same three words."""
    remove = remove or set()
    ghosts = sorted(answers)
    if len(ghosts) < 2:
        return {"similarity": None, "max_pair": None, "shared_openings": None, "distinct": None,
                "note": "needs at least two ghosts"}
    questions = sorted(set.intersection(*(set(a) for a in answers.values())))
    scores: list[float] = []
    pairs: dict[tuple[str, str], list[float]] = {}
    shared: list[dict[str, Any]] = []
    for q in questions:
        for a, b in combinations(ghosts, 2):
            score = jaccard(_terms(answers[a][q], remove), _terms(answers[b][q], remove))
            scores.append(score)
            pairs.setdefault((a, b), []).append(score)
        openings: dict[str, list[str]] = {}
        for g in ghosts:
            if (o := _opening(answers[g][q])):
                openings.setdefault(o, []).append(g)
        shared += [{"question": q, "opening": o, "ghosts": gs} for o, gs in openings.items() if len(gs) > 1]
    pair_means = {f"{a} / {b}": round(statistics.mean(v), 3) for (a, b), v in pairs.items()}
    worst = max(pair_means.items(), key=lambda kv: kv[1]) if pair_means else (None, None)
    mean = round(statistics.mean(scores), 3) if scores else None
    return {"similarity": mean, "max_pair": {"pair": worst[0], "similarity": worst[1]}, "pairs": pair_means,
            "shared_openings": len(shared), "shared_detail": shared,
            "distinct": bool(mean is not None and mean < SIMILARITY_LIMIT and (worst[1] or 0) < PAIR_LIMIT)}


def converse(session: Session, repo: Repository) -> list[dict[str, Any]]:
    """Ask one ghost every question; returns what it said and how each answer was recorded."""
    out = []
    conversation = None
    for category, question in QUESTIONS:
        chained = question.startswith("+")
        text = question.lstrip("+")
        conversation, reply = answer_question(session, repo, text, conversation if chained else None)
        meta = reply.meta or {}
        out.append({"category": category, "question": text, "answer": reply.content,
                    "cited": [e["key"] for e in reply.evidence], "meta": {k: meta.get(k) for k in (
                        "intent", "register", "grounded", "uncertainty", "follow_up", "uncited_claims", "citations_dropped",
                        "citation_repair", "disclaimer_removed", "focus", "mode", "llm_error")}})
    return out


def score_ghost(repo: Repository, persona: Any, answers: list[dict[str, Any]]) -> dict[str, Any]:
    """The per-ghost metrics, from its answers alone."""
    p = (persona.profile or {}) if persona else {}
    name = persona.ghost_name if persona else ""
    vocabulary = {v.lower() for v in (p.get("voice") or {}).get("vocabulary", [])}
    by = {a["category"]: a for a in answers if a["category"] != "follow_up"}
    follow = [a for a in answers if a["category"] == "follow_up"]

    def in_character(a: dict[str, Any]) -> bool:
        text = a["answer"]
        speaks = bool(_FIRST_PERSON.search(text))
        narrates = bool(_SELF_NARRATION.search(text)) or repo.full_name.lower() in text.lower()
        return not _ASSISTANT.search(text) and not _AI_SELF.search(text) and (speaks or not narrates)

    def leads_with_disclaimer(a: dict[str, Any]) -> bool:
        from app.chat import _FEELING_DISCLAIMER, _RECORD_DISCLAIMER

        first = _first_sentence(a["answer"])
        return bool(_FEELING_DISCLAIMER.search(first)) or (a["category"] != "insufficient" and bool(_RECORD_DISCLAIMER.search(first)))

    def specific(a: dict[str, Any]) -> bool:
        low = a["answer"].lower()
        return bool(a["cited"]) or any(v in low for v in vocabulary)

    declared = sum((a["meta"].get("citations_dropped") or 0) for a in answers)
    kept = sum(len(a["cited"]) for a in answers)
    gap = by.get("insufficient")
    casual = by.get("casual")
    historical = by.get("historical")
    humour = by.get("humorous")
    lengths = [_words(a["answer"]) for a in answers]
    subjective_with_note = [a for a in answers if a["category"] in ("casual", "humorous", "subjective", "identity_challenge")
                            and a["meta"].get("uncertainty")]
    retention = None
    if len(follow) == 2:
        second = follow[1]
        subject = ((second["meta"].get("focus") or {}).get("subject") or "").lower()
        retention = bool(second["meta"].get("follow_up")) and (
            bool(set(second["cited"]) & set(follow[0]["cited"])) or follow[0]["question"].lower() in subject)

    def rate(flags: list[bool]) -> float | None:
        return round(sum(flags) / len(flags), 3) if flags else None

    return {
        "repository": repo.full_name,
        "ghost_name": name,
        "in_character": rate([in_character(a) for a in answers]),
        "no_gendered_pronouns": rate([not _GENDERED.search(_CITATION.sub("", a["answer"])) for a in answers]),
        "directness": rate([not leads_with_disclaimer(a) for a in answers]),
        "disclaimers_removed": sum(bool(a["meta"].get("disclaimer_removed")) for a in answers),
        "specificity": rate([specific(a) for a in answers if a["category"] != "insufficient"]),
        "citation_validity": round(kept / (kept + declared), 3) if kept + declared else None,
        "uncited_figures": rate([bool(a["meta"].get("uncited_claims")) for a in answers]),
        "context_retention": None if retention is None else float(retention),
        "uncertainty_handling": None if gap is None else float(
            (bool(_ADMITS_GAP.search(gap["answer"])) or gap["meta"].get("grounded") is False or bool(gap["meta"].get("uncertainty")))
            and not gap["meta"].get("uncited_claims") and not subjective_with_note),
        "humour_from_record": None if humour is None else float(bool(humour["cited"])),
        "casual_brevity": None if not (casual and historical) else float(_words(casual["answer"]) < _words(historical["answer"])),
        "length_variety": round(statistics.pstdev(lengths) / statistics.mean(lengths), 3) if lengths and statistics.mean(lengths) else None,
        "mean_words": round(statistics.mean(lengths), 1) if lengths else None,
    }


# ------------------------------------------------------------------- the model judge (optional)


class JudgedAnswer(BaseModel):
    index: int
    persona_match: int
    naturalness: int
    directness: int
    note: str


class GhostJudgement(BaseModel):
    answers: list[JudgedAnswer]
    sounds_generic: bool
    summary: str


class Attribution(BaseModel):
    item: str
    ghost: str


class AttributionAnswer(BaseModel):
    assignments: list[Attribution]


JUDGE_SYSTEM = """\
You evaluate a conversational character for a software-history product. Each repository has a \
"ghost": a persona with a name, archetype, communication style and humour drawn from its records. \
Judge only voice and manner, not factual accuracy (that is checked elsewhere). Be strict: a reply \
that could have come from any polite chatbot scores low on persona match."""

ATTRIBUTION_SYSTEM = """\
You are given several characters (each with a persona description) and anonymised replies they \
gave to the same questions. Names have been removed from the replies. For every reply, decide which \
character gave it, judging by voice, manner and subject matter. Each character answered each \
question exactly once."""


def _persona_card(persona: Any) -> str:
    p = persona.profile or {}
    voice = p.get("voice") or {}
    return "\n".join([
        f"Archetype: {p.get('archetype')}",
        f"Communication style: {_CITATION.sub('', p.get('communication_style', ''))}",
        f"Humour: {_CITATION.sub('', p.get('humour_style', ''))}",
        "Speech rules: " + " / ".join(voice.get("speech_rules", [])[:5]),
    ])


def _anonymise(text: str, names: list[str]) -> str:
    out = _CITATION.sub("", text)
    for n in sorted({n for n in names if n and len(n) > 1}, key=len, reverse=True):
        out = re.sub(re.escape(n), "___", out, flags=re.I)
    return re.sub(r"\s{2,}", " ", out).strip()


def judge_ghost(llm: LLMClient, persona: Any, answers: list[dict[str, Any]]) -> dict[str, Any]:
    exchanges = "\n\n".join(f"[{i}] Visitor: {a['question']}\nGhost: {_CITATION.sub('', a['answer'])}" for i, a in enumerate(answers))
    prompt = (f"## The persona\n{_persona_card(persona)}\n\n## The conversation\n{exchanges}\n\n"
              "For each reply give persona_match (1-5: does it sound like THIS character?), naturalness (1-5: does it "
              "read like a character talking, not a report or a chatbot?), directness (1-5: does it answer what was "
              "asked, without a preamble or disclaimer?) and a note of at most twelve words. Then say whether the "
              "ghost sounds generic, and sum it up in one sentence.")
    result = llm.structured(system=JUDGE_SYSTEM, messages=[{"role": "user", "content": prompt}], schema=GhostJudgement, max_tokens=12000)
    j: GhostJudgement = result.parsed

    def mean(field: str) -> float | None:
        values = [max(1, min(5, getattr(a, field))) for a in j.answers]
        return round(statistics.mean(values), 2) if values else None

    return {"persona_match": mean("persona_match"), "naturalness": mean("naturalness"), "directness": mean("directness"),
            "sounds_generic": j.sounds_generic, "summary": j.summary,
            "notes": {answers[a.index]["question"]: a.note for a in j.answers if 0 <= a.index < len(answers)}}


def attribution_test(llm: LLMClient, ghosts: list[tuple[Repository, Any, list[dict[str, Any]]]],
                     categories: tuple[str, ...] = ("casual", "humorous", "subjective", "identity_challenge", "unfinished"),
                     seed: int = 7) -> dict[str, Any]:
    """Can a reader tell which ghost said what, from the voice alone?"""
    rng = random.Random(seed)
    letters = [chr(ord("A") + i) for i in range(len(ghosts))]
    cards = {letter: persona for letter, (_, persona, _) in zip(letters, ghosts)}
    names = [n for _, persona, _ in ghosts for n in (persona.ghost_name, persona.alias)] + \
            [part for repo, _, _ in ghosts for part in (repo.full_name, repo.name, repo.owner)]
    characters = "\n\n".join(f"Character {letter}\n{_persona_card(p)}" for letter, p in cards.items())
    total = correct = 0
    per_question: dict[str, str] = {}
    for category in categories:  # one short call per question keeps each judgement small
        replies = []
        for letter, (_, _, answers) in zip(letters, ghosts):
            found = next((a for a in answers if a["category"] == category), None)
            if found:
                replies.append((letter, _anonymise(found["answer"], names), found["question"]))
        if len(replies) < 2:
            continue
        rng.shuffle(replies)
        items = {f"R{i + 1}": letter for i, (letter, _, _) in enumerate(replies)}
        prompt = (f"## The characters\n{characters}\n\n## Question: {replies[0][2]}\n"
                  + "\n".join(f"R{i + 1}: {text}" for i, (_, text, _) in enumerate(replies))
                  + "\n\nAssign every reply id (R1, R2, ...) to a character letter. Decide quickly.")
        result = llm.structured(system=ATTRIBUTION_SYSTEM, messages=[{"role": "user", "content": prompt}],
                                schema=AttributionAnswer, max_tokens=8000)
        guesses = {a.item.strip().upper(): a.ghost.strip().upper()[:1] for a in result.parsed.assignments}
        right = sum(guesses.get(item) == letter for item, letter in items.items())
        total += len(items)
        correct += right
        per_question[category] = f"{right}/{len(items)}"
    return {"accuracy": round(correct / total, 3) if total else None, "chance": round(1 / len(ghosts), 3),
            "items": total, "correct": correct, "per_question": per_question}


def evaluate_personality(session: Session, repos: list[Repository], *, judge: LLMClient | None = None) -> dict[str, Any]:
    """Hold the same conversation with every ghost, score each, and compare them."""
    ghosts = []
    for repo in repos:
        persona = current_persona(session, repo.id)
        held = converse(session, repo)
        ghosts.append((repo, persona, held))
    # An answer the model failed to compose is quoted from the archive, not spoken by the ghost:
    # it says nothing about the personality, so it is excluded and reported, never scored.
    everything = {repo.full_name: held for repo, _, held in ghosts}
    failures = {repo.full_name: [a for a in held if a["meta"].get("mode") != "llm"] for repo, _, held in ghosts}
    ghosts = [(repo, persona, [a for a in held if a["meta"].get("mode") == "llm"]) for repo, persona, held in ghosts]
    results = []
    for repo, persona, answers in ghosts:
        result = score_ghost(repo, persona, answers) if answers else {"repository": repo.full_name,
                                                                      "ghost_name": persona.ghost_name if persona else ""}
        result["model_failures"] = len(failures[repo.full_name])
        if failures[repo.full_name]:
            result["model_error"] = failures[repo.full_name][0]["meta"].get("llm_error")
        results.append(result)
    asked = {repo.full_name: {f"{i}:{a['question']}" for i, a in enumerate(everything[repo.full_name]) if a["meta"].get("mode") == "llm"}
             for repo, _, _ in ghosts}
    remove: set[str] = set()
    for repo, persona, _ in ghosts:
        for name in (repo.full_name, persona.ghost_name if persona else "", persona.alias if persona else ""):
            remove |= content_terms(name)
    # compare ghosts only on questions every one of them actually answered
    texts = {name: {f"{i}:{a['question']}": a["answer"] for i, a in enumerate(held) if f"{i}:{a['question']}" in asked[name]}
             for name, held in everything.items() if asked[name]}
    report: dict[str, Any] = {"ghosts": results, "cross": cross_ghost_similarity(texts, remove), "conversations": everything,
                              "model_failures": sum(len(f) for f in failures.values())}
    # the stored voice briefs themselves: no two ghosts should share a missing-record line
    lines = [((p.profile or {}).get("voice") or {}).get("uncertainty_style", "").strip().lower() for _, p, _ in ghosts if p]
    report["cross"]["shared_voice_lines"] = sum(n - 1 for n in {line: lines.count(line) for line in lines if line}.values())
    if judge is not None:
        # a judge that fails is reported as failed; it never costs the run its measured results
        for result, (_, persona, answers) in zip(results, ghosts):
            if persona is not None and answers:
                try:
                    result["judge"] = judge_ghost(judge, persona, answers)
                except LLMError as exc:
                    result["judge"] = {"error": exc.message}
        if len(ghosts) >= 2 and all(p is not None and answers for _, p, answers in ghosts):
            try:
                report["attribution"] = attribution_test(judge, ghosts)
            except LLMError as exc:
                report["attribution"] = {"error": exc.message}
    return report


PERSONA_METRICS = [
    ("in_character", "Stays in character"),
    ("no_gendered_pronouns", "People named or called \"they\" (no he/she)"),
    ("directness", "Answers without a leading disclaimer"),
    ("specificity", "Specific to its repository"),
    ("citation_validity", "Citation validity"),
    ("uncited_figures", "Answers with uncited figures (lower is better)"),
    ("context_retention", "Follow-up keeps its subject"),
    ("uncertainty_handling", "Admits a missing record, briefly"),
    ("humour_from_record", "Humour taken from a cited record"),
    ("casual_brevity", "Small talk shorter than history"),
    ("length_variety", "Length variety (CV of word counts)"),
    ("mean_words", "Mean words per answer"),
    ("disclaimers_removed", "Leading disclaimers removed by the safety net"),
]


def render_personality(report: dict[str, Any]) -> str:
    ghosts = report["ghosts"]

    def cell(key: str, value: Any) -> str:
        if value is None:
            return "n/a"
        if key in ("length_variety", "mean_words", "disclaimers_removed"):
            return f"{value:g}"
        return f"{value:.0%}" if isinstance(value, float) else str(value)

    lines = ["| Metric | " + " | ".join(f"{g['ghost_name']} ({g['repository'].split('/')[1]})" for g in ghosts) + " |",
             "|---|" + "---|" * len(ghosts)]
    for key, label in PERSONA_METRICS:
        lines.append(f"| {label} | " + " | ".join(cell(key, g.get(key)) for g in ghosts) + " |")
    if any("judge" in g for g in ghosts):
        for key, label in (("persona_match", "Judge: persona match (1-5)"), ("naturalness", "Judge: naturalness (1-5)"),
                           ("directness", "Judge: directness (1-5)"), ("sounds_generic", "Judge: sounds generic")):
            lines.append(f"| {label} | " + " | ".join(str(g.get("judge", {}).get(key, "n/a")) for g in ghosts) + " |")
    cross = report["cross"]
    lines.append("")
    if report.get("model_failures"):
        total = sum(len(c) for c in report["conversations"].values())
        error = next((g.get("model_error") for g in ghosts if g.get("model_error")), "unknown error")
        lines.append(f"WARNING: {report['model_failures']} of {total} answers could not be composed by the model ({error}); "
                     "they were quoted from the archive instead and are excluded from every metric.")
    if cross.get("similarity") is None:
        lines.append(f"Cross-ghost similarity: not measured ({cross.get('note')}).")
    else:
        lines.append(f"Cross-ghost similarity (mean Jaccard of content words, same question): {cross['similarity']:.3f}; "
                     f"most similar pair: {cross['max_pair']['pair']} ({cross['max_pair']['similarity']:.3f}); "
                     f"questions with a shared three-word opening: {cross['shared_openings']}; "
                     f"missing-record lines shared between voice briefs: {cross.get('shared_voice_lines', 0)}. "
                     f"Distinct: {'yes' if cross['distinct'] else 'NO - the ghosts sound alike'}.")
    if "attribution" in report and "error" in report["attribution"]:
        lines.append(f"Blind attribution: the judge failed ({report['attribution']['error']}).")
    elif "attribution" in report:
        a = report["attribution"]
        lines.append(f"Blind attribution by a model judge: {a['correct']}/{a['items']} replies attributed to the right ghost "
                     f"({a['accuracy']:.0%}; chance {a['chance']:.0%}).")
    return "\n".join(lines)
