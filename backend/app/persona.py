"""The ghost's persona: creation, persistence and revision.

- `ensure_persona` runs at the end of every investigation. The first run creates version 1.
  Later runs (re-analysis) keep the existing name and persona, re-checking its citations against
  the evidence now stored, so a ghost does not change its name every time the record is refreshed.
- `regenerate_persona` is the visitor's explicit "revise the identity". It stores a new version and
  keeps every earlier one, so the original name is never lost.

Each version carries a voice brief (`profile["voice"]`): how the character talks, composed once by
`persona_curator.compose_voice` and stored, so a conversation never regenerates the character. A
persona from before voice briefs gets one added without changing its name.
"""

from __future__ import annotations

import logging
import threading
import uuid
from typing import Any

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app.agents import persona_curator
from app.agents.contracts import PersonaOutput
from app.config import Settings
from app.llm.base import LLMClient
from app.models import EvidenceSource, GhostPersona, Repository, utcnow

logger = logging.getLogger(__name__)


def current_persona(session: Session, repository_id: Any) -> GhostPersona | None:
    return session.execute(
        select(GhostPersona).where(GhostPersona.repository_id == repository_id, GhostPersona.current.is_(True))
        .order_by(GhostPersona.version.desc()).limit(1)
    ).scalar_one_or_none()


def persona_revisions(session: Session, repository_id: Any) -> list[GhostPersona]:
    return list(session.execute(
        select(GhostPersona).where(GhostPersona.repository_id == repository_id).order_by(GhostPersona.version)
    ).scalars())


def _other_ghosts(session: Session, repository_id: Any) -> list[dict[str, Any]]:
    """The other ghosts in the archive, as characters the new one must not resemble."""
    rows = session.execute(
        select(GhostPersona).where(GhostPersona.repository_id != repository_id, GhostPersona.current.is_(True))
    ).scalars()
    return [{"ghost_name": r.ghost_name, "archetype": (r.profile or {}).get("archetype"),
             "temperament": [t.get("label") for t in (r.profile or {}).get("temperament", [])]} for r in rows]


def _other_voices(session: Session, repository_id: Any) -> list[dict[str, Any]]:
    """The other ghosts' voices, so a new voice does not borrow their lines."""
    rows = session.execute(
        select(GhostPersona).where(GhostPersona.repository_id != repository_id, GhostPersona.current.is_(True))
    ).scalars()
    return [{"ghost_name": r.ghost_name, **{k: ((r.profile or {}).get("voice") or {}).get(k, "")
                                            for k in ("uncertainty_style", "casual_register")}}
            for r in rows if (r.profile or {}).get("voice")]


def needs_voice(row: GhostPersona | None) -> bool:
    return row is not None and not (row.profile or {}).get("voice")


def voice_by_rule(row: GhostPersona | None) -> bool:
    """A voice composed by rule because the model was unreachable; upgraded once it is reachable."""
    return row is not None and ((row.profile or {}).get("voice") or {}).get("mode") == "rule"


def _store(session: Session, repo: Repository, persona: PersonaOutput, *, mode: str, model: str | None,
           notes: list[str], reason: str, voice: dict[str, Any] | None = None) -> GhostPersona:
    version = (session.execute(
        select(func.max(GhostPersona.version)).where(GhostPersona.repository_id == repo.id)
    ).scalar_one() or 0) + 1
    session.execute(update(GhostPersona).where(GhostPersona.repository_id == repo.id).values(current=False))
    row = GhostPersona(
        repository_id=repo.id, version=version, current=True, ghost_name=persona.ghost_name, alias=persona.alias,
        profile={**persona.model_dump(), **({"voice": voice} if voice else {}), "validation_notes": notes},
        mode=mode, model=model, reason=reason,
        created_at=utcnow(),
    )
    session.add(row)
    session.flush()
    return row


def _generate(session: Session, repo: Repository, llm: LLMClient | None,
              settings: Settings) -> tuple[PersonaOutput, str, str | None, list[str], dict[str, Any]]:
    dossier = persona_curator.build_dossier(session, repo)
    persona, result, notes = persona_curator.synthesize(
        dossier, llm, settings, repo_name=repo.name, others=_other_ghosts(session, repo.id))
    if result.error:
        notes.append(f"Language model unavailable ({result.error[:160]}); composed by rule")
    voice, voice_notes = persona_curator.compose_voice(persona.model_dump(), dossier, llm, _other_voices(session, repo.id))
    return persona, result.mode, result.model, notes + voice_notes, voice


def _recheck_voice(voice: dict[str, Any], keys: set[str]) -> dict[str, Any]:
    """After re-analysis: keep the voice, dropping humour whose records are gone."""
    humour = []
    for item in voice.get("humour_material", []):
        ids = [k for k in item.get("evidence_ids", []) if k in keys]
        if ids:
            humour.append({**item, "evidence_ids": ids})
    return {**voice, "humour_material": humour}


def ensure_persona(session: Session, repo: Repository, llm: LLMClient | None, settings: Settings) -> GhostPersona:
    """Create the ghost's persona if it has none; otherwise keep it and re-check its citations."""
    existing = current_persona(session, repo.id)
    if existing is None:
        persona, mode, model, notes, voice = _generate(session, repo, llm, settings)
        return _store(session, repo, persona, mode=mode, model=model, notes=notes, reason="initial", voice=voice)
    keys = set(session.execute(
        select(EvidenceSource.external_id).where(EvidenceSource.repository_id == repo.id)
    ).scalars())
    profile = {k: v for k, v in (existing.profile or {}).items() if k != "validation_notes"}
    try:
        persona = PersonaOutput.model_validate(profile)
    except ValueError:
        logger.warning("stored persona for %s is malformed; regenerating", repo.full_name)
        generated, mode, model, notes, voice = _generate(session, repo, llm, settings)
        return _store(session, repo, generated, mode=mode, model=model, notes=notes, reason="regenerated", voice=voice)
    dossier = persona_curator.Dossier(full_name=f"{repo.owner}/{repo.name}", text="", keys=keys)
    revalidated, notes = persona_curator.validate(persona, dossier)
    voice = (existing.profile or {}).get("voice")
    if voice and voice.get("mode") == "rule" and llm is not None:
        # composed by rule while the model was unreachable: try the model again, and keep the
        # rule voice unless the model actually answered
        upgraded, voice_notes = persona_curator.compose_voice(revalidated.model_dump(), persona_curator.build_dossier(session, repo),
                                                              llm, _other_voices(session, repo.id))
        if upgraded.get("mode") == "llm":
            voice, notes = upgraded, notes + voice_notes + ["Voice recomposed by the language model (it was composed by rule)"]
        else:
            voice = _recheck_voice(voice, keys)
    elif voice:
        voice = _recheck_voice(voice, keys)
    else:
        # a persona from before voice briefs: give it one, keeping its name and character
        voice, voice_notes = persona_curator.compose_voice(revalidated.model_dump(), persona_curator.build_dossier(session, repo),
                                                           llm, _other_voices(session, repo.id))
        notes += voice_notes
    existing.profile = {**revalidated.model_dump(), "voice": voice,
                        "validation_notes": (existing.profile or {}).get("validation_notes", []) + notes}
    session.flush()
    return existing


def regenerate_persona(session: Session, repo: Repository, llm: LLMClient | None, settings: Settings) -> GhostPersona:
    """A visitor asked for a revised identity: a new version; earlier ones are kept."""
    persona, mode, model, notes, voice = _generate(session, repo, llm, settings)
    previous = current_persona(session, repo.id)
    if previous is not None:
        notes.insert(0, f"Revised identity; formerly known as \"{previous.ghost_name}\" (version {previous.version})")
    return _store(session, repo, persona, mode=mode, model=model, notes=notes, reason="regenerated", voice=voice)


def persona_payload(session: Session, row: GhostPersona) -> dict[str, Any]:
    """The persona for the API: profile, revisions and how it was made."""
    revisions = persona_revisions(session, row.repository_id)
    return {
        **{k: v for k, v in (row.profile or {}).items() if k != "validation_notes"},
        "ghost_name": row.ghost_name,
        "alias": row.alias,
        "version": row.version,
        "mode": row.mode,
        "model": row.model,
        "reason": row.reason,
        "created_at": row.created_at,
        "validation_notes": (row.profile or {}).get("validation_notes", []),
        "revisions": [
            {"version": r.version, "ghost_name": r.ghost_name, "alias": r.alias, "reason": r.reason,
             "created_at": r.created_at, "current": r.current}
            for r in revisions
        ],
    }


def persona_keys(profile: dict[str, Any]) -> set[str]:
    """Every citation key a persona refers to, in evidence lists or inline in any of its prose."""
    import re

    citation = re.compile(r"[\w]+:[^\s,\]\[]+")
    keys: set[str] = set()

    def walk(node: Any, field: str = "") -> None:
        if isinstance(node, dict):
            for k, v in node.items():
                walk(v, k)
        elif isinstance(node, list):
            if field.endswith("evidence_ids"):
                keys.update(str(v) for v in node)
            else:
                for v in node:
                    walk(v, field)
        elif isinstance(node, str) and field not in ("created_at", "model", "mode", "reason"):
            keys.update(k.rstrip(".") for k in citation.findall(node) if not k.startswith(("http", "https")))

    walk({k: v for k, v in profile.items() if k not in ("revisions", "validation_notes")})
    return keys


# ------------------------------------------------------------------- composing in the background
#
# A ghost is named by the language model as soon as it can be, without anyone asking: at the end of
# every investigation, at startup for ghosts that have none (older archives), and on the first visit
# if neither happened. Composing takes several seconds, so it runs off the request thread.

_lock = threading.Lock()
_composing: dict[uuid.UUID, str | None] = {}  # repository id -> None while running, or the error


def persona_status(repository_id: uuid.UUID) -> tuple[str, str | None]:
    """("composing", None), ("failed", error) or ("idle", None) for a ghost without a persona."""
    with _lock:
        if repository_id not in _composing:
            return "idle", None
        error = _composing[repository_id]
    return ("failed", error) if error else ("composing", None)


def _compose(repository_ids: list[uuid.UUID]) -> None:
    from app.config import get_settings
    from app.db import session_scope
    from app.llm import get_llm

    for repository_id in repository_ids:
        try:
            with session_scope() as session:
                repo = session.get(Repository, repository_id)
                current = current_persona(session, repository_id) if repo is not None else None
                llm = get_llm()
                if repo is not None and (current is None or needs_voice(current) or (llm is not None and voice_by_rule(current))):
                    row = ensure_persona(session, repo, llm, get_settings())
                    logger.info("composed the ghost of %s: %s", repo.full_name, row.ghost_name)
            with _lock:
                _composing.pop(repository_id, None)
        except Exception as exc:  # noqa: BLE001 - reported to the visitor, never raised
            logger.exception("could not compose a persona for %s", repository_id)
            with _lock:
                _composing[repository_id] = str(exc)[:300] or exc.__class__.__name__


def compose_in_background(repository_ids: list[uuid.UUID]) -> None:
    """Start naming these ghosts (one after another, off the request thread) unless already running."""
    with _lock:
        todo = [r for r in repository_ids if _composing.get(r, "x") is not None]
        for r in todo:
            _composing[r] = None
    if todo:
        threading.Thread(target=_compose, args=(todo,), name="persona-composer", daemon=True).start()


def name_unnamed_ghosts(session: Session) -> list[uuid.UUID]:
    """At startup: ready repositories whose ghost has no persona or no voice yet - or, when a model is
    configured, a voice composed by rule while it was unreachable. Starts composing them."""
    from app.llm import get_llm

    upgrade = get_llm() is not None
    current = {row.repository_id: row for row in session.execute(
        select(GhostPersona).where(GhostPersona.current.is_(True))).scalars()}
    todo = [r for r in session.execute(select(Repository.id).where(Repository.status == "ready")).scalars()
            if r not in current or needs_voice(current[r]) or (upgrade and voice_by_rule(current[r]))]
    compose_in_background(todo)
    return todo
