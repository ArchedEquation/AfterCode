"""Run the evaluation from the command line.

    python -m app.evaluation                      # stored investigation + persona, no model calls
    python -m app.evaluation --live               # also hold real conversations (needs an LLM)
    python -m app.evaluation --repo defunkt/dotjs --out results.json
    python -m app.evaluation --persona            # the conversational personality suite (needs an LLM)
    python -m app.evaluation --persona --judge    # ... plus model-judged voice and blind attribution

Prints a Markdown table and writes the full results (with every answer and match) as JSON.
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import select

from app.db import configure_engine, new_session
from app.evaluation import evaluate, load_gold, render_markdown
from app.evaluation.personality import evaluate_personality, render_personality
from app.llm import get_llm
from app.models import Repository


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.evaluation", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo", action="append", help="owner/name to evaluate (repeatable); default: every repository in the gold set")
    parser.add_argument("--live", action="store_true", help="hold real conversations with each ghost (needs a configured language model)")
    parser.add_argument("--persona", action="store_true", help="run the conversational personality suite instead (needs a language model)")
    parser.add_argument("--judge", action="store_true", help="with --persona: also have the model judge each voice and attribute anonymised replies")
    parser.add_argument("--out", type=Path, default=None, help="where to write the JSON results")
    args = parser.parse_args(argv)

    configure_engine()
    if (args.live or args.persona) and get_llm() is None:
        print("--live and --persona need a language model; none is configured.", file=sys.stderr)
        return 2
    if args.persona:
        return _personality(args)
    args.out = args.out or Path(".data/evaluation/latest.json")
    session = new_session()
    try:
        report = evaluate(session, load_gold(), repositories=args.repo, live=args.live)
    finally:
        session.rollback()  # the evaluation never changes the archive
        session.close()
    llm = get_llm()
    report["run_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    report["model"] = llm.model if (llm and args.live) else None
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, indent=2, default=str), encoding="utf-8")
    print(render_markdown(report))
    if report["missing"]:
        print(f"\nNot in the archive (or not ready), so not evaluated: {', '.join(report['missing'])}")
    print(f"\nGhost names: {', '.join(report['ghost_names'])}")
    print(f"Full results: {args.out}")
    return 0


def _personality(args: argparse.Namespace) -> int:
    out = args.out or Path(".data/evaluation/personality-latest.json")
    wanted = args.repo or list(load_gold()["repositories"])
    session = new_session()
    try:
        repos = [r for r in session.execute(select(Repository).where(Repository.status == "ready")).scalars()
                 if r.full_name in wanted]
        repos.sort(key=lambda r: wanted.index(r.full_name))
        report = evaluate_personality(session, repos, judge=get_llm() if args.judge else None)
    finally:
        session.rollback()  # the conversations are not kept
        session.close()
    report["run_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    report["model"] = get_llm().model
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=2, default=str), encoding="utf-8")
    print(render_personality(report))
    print(f"\nFull results, with every answer: {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
