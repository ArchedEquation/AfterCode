"""Agent 2 - the Architect: reconstructs structure and how it changed."""

from __future__ import annotations

from app.agents.base import AgentResult, PromptBuilder, clip, execute, system_prompt
from app.agents.contracts import ArchitectOutput, DatedObservation, ModuleFinding, Observation
from app.agents.dataset import Dataset
from app.config import Settings
from app.llm.base import LLMClient

NAME = "architect"

TASK = """\
Reconstruct the software architecture of this repository and how it evolved.
- modules: the main directories and what each is responsible for, judged from file names, \
imports and documentation. Cite the module:<path> record (and any document that describes it).
- patterns: architectural patterns or structural conventions the evidence shows (layering, \
plugin systems, monorepo layout, test strategy, build and deployment setup, and so on).
- evolution: dated structural changes - directories introduced or removed, restructurings, \
major dependency adoptions or removals. Cite the arch:, dep: and commit: records.
- coupling: notable dependencies between modules, taken from the import graph.
- summary: 3 to 5 sentences describing the architecture as it stands at the last commit.
Describe what the structure is. Do not claim performance, scalability or quality outcomes that \
no record states."""


def _dir_artifacts(ds: Dataset) -> list[dict]:
    mods = [a for a in ds.artifacts if a["type"] == "module"]
    mods.sort(key=lambda a: -a["meta"].get("file_count", 0))
    return mods


def build_prompt(ds: Dataset, settings: Settings) -> str:
    pb = PromptBuilder(settings.agent_context_char_budget)
    code = ds.history.get("code", {})
    langs = code.get("languages", {})
    total = sum(langs.values()) or 1
    pb.section(
        "Languages at HEAD (share of source bytes)",
        [f"{name}: {size * 100 // total}%" for name, size in list(langs.items())[:10]],
    )
    pb.section(
        "Directories at HEAD",
        [f"[module:{a['path']}] {clip(ds.evidence[f'module:{a['path']}'].content, 420)}"
         for a in _dir_artifacts(ds)[:40] if f"module:{a['path']}" in ds.evidence],
        share=0.25,
    )
    pb.section("Dependency manifests at HEAD",
               [f"[{e.key}] {clip(e.content, 900)}" for e in ds.by_type("manifest")[:8]], share=0.12)
    pb.section("Most imported external packages (import statements counted at HEAD)",
               [f"{name}: {count}" for name, count in list(code.get("external_imports", {}).items())[:40]])
    pb.section(
        "Import graph between directories",
        [f"[{e.source}] -> [{e.target}]: {e.basis}" for e in ds.edges if e.relationship_type == "DEPENDS_ON"][:80],
        share=0.12,
    )
    arch = sorted(ds.by_type("architecture_change"), key=lambda e: e.date)
    pb.section("Source tree changes over time (computed from diffs)",
               [f"{e.line()} - {clip(e.content, 260)}" for e in arch[:60]], share=0.25)
    deps = sorted(ds.by_type("dependency_change"), key=lambda e: e.date)
    pb.section("Dependency changes over time", [e.line(220) for e in deps[:80]], share=0.3)
    docs = [e for e in ds.by_type("document")
            if any(w in e.title.lower() for w in ("architect", "design", "how it works", "overview", "structure"))]
    pb.section("Documentation about structure",
               [f"[{e.key}]\n{clip(e.content, 1800)}" for e in docs[:6]], share=0.5)
    readme = ds.evidence.get("doc:README.md")
    if readme:
        pb.section("README (opening) [doc:README.md]", [clip(readme.content, 2500)])
    return (
        f"Repository under investigation: {ds.full_name}\n\n{pb.render()}\n\n"
        "Produce the architectural reconstruction now."
    )


def _obs(title: str, description: str, evidence: list[str], *, classification: str = "EXPLICIT",
         confidence: float = 0.85, reasoning: str = "") -> Observation:
    return Observation(title=title, description=description, classification=classification,  # type: ignore[arg-type]
                       confidence=confidence, evidence_ids=evidence, contradicting_evidence_ids=[],
                       reasoning=reasoning)


def deterministic(ds: Dataset) -> ArchitectOutput:
    """Structure as measured: file counts, languages, imports, recorded changes."""
    code = ds.history.get("code", {})
    langs = code.get("languages", {})
    total = sum(langs.values()) or 1
    mods = _dir_artifacts(ds)
    top_langs = ", ".join(f"{n} ({s * 100 // total}%)" for n, s in list(langs.items())[:3])
    summary = (
        f"At its last commit {ds.full_name} holds {code.get('file_count', 0)} files in "
        f"{len(mods)} directories. " + (f"Source is mainly {top_langs}. " if top_langs else "")
        + f"{len(ds.by_type('manifest'))} dependency manifest(s) were found."
    )

    patterns: list[Observation] = []
    by_path = {a["path"]: a for a in mods}
    test_dirs = [p for p in by_path if p.split("/")[-1].lower() in ("test", "tests", "spec", "specs", "__tests__")]
    if test_dirs:
        n = sum(by_path[p]["meta"].get("file_count", 0) for p in test_dirs)
        patterns.append(_obs(
            "Dedicated test directories",
            f"Tests live in {', '.join(p + '/' for p in test_dirs)} ({n} files).",
            [f"module:{p}" for p in test_dirs], confidence=0.9,
        ))
    containers = sorted({p.split("/")[0] for p in by_path if "/" in p})
    for container in containers[:2]:
        children = [p for p in by_path if p.startswith(container + "/")]
        if len(children) >= 2:
            patterns.append(_obs(
                f"Code grouped under {container}/",
                f"{container}/ contains {len(children)} sub-directories: "
                + ", ".join(c.split("/", 1)[1] for c in children[:10]) + ".",
                [f"module:{c}" for c in children[:6]], confidence=0.85,
            ))
    for manifest in ds.by_type("manifest")[:3]:
        patterns.append(_obs(
            f"Dependencies declared in {manifest.meta.get('path')}",
            clip(manifest.content, 380), [manifest.key], confidence=0.95,
        ))
    if ci := [e for e in ds.events if e.event_type == "file_created" and e.evidence_key and
              (".github/workflows" in e.title or ".travis" in e.title or ".circleci" in e.title
               or "Dockerfile" in e.title or "docker-compose" in e.title)]:
        patterns.append(_obs(
            "Build and delivery configuration is versioned",
            "Commits added: " + "; ".join(e.title.replace("Added ", "") for e in ci[:6]) + ".",
            list(dict.fromkeys(e.evidence_key for e in ci[:6] if e.evidence_key)), confidence=0.9,
        ))

    modules = [
        ModuleFinding(
            path=a["path"],
            responsibility=(
                f"{a['meta'].get('file_count', 0)} files"
                + (f", mostly {a['language']}" if a["language"] else "")
                + (f"; imports from {', '.join(list(a['meta'].get('internal_imports', {}))[:5])}"
                   if a["meta"].get("internal_imports") else "")
                + ". Purpose not interpreted in evidence-only mode."
            ),
            classification="EXPLICIT", confidence=0.9, evidence_ids=[f"module:{a['path']}"], reasoning="",
        )
        for a in mods[:14] if f"module:{a['path']}" in ds.evidence
    ]

    evolution: list[DatedObservation] = []
    for e in sorted(ds.by_type("architecture_change"), key=lambda e: e.date)[:14]:
        evolution.append(DatedObservation(
            title=e.title, description=clip(e.content, 400), date=e.date, classification="EXPLICIT",
            confidence=0.88, evidence_ids=[e.key], contradicting_evidence_ids=[], reasoning="",
        ))
    deps = sorted(
        ds.by_type("dependency_change"),
        key=lambda e: -(len(e.meta.get("added", [])) + len(e.meta.get("removed", []))),
    )[:8]
    for e in sorted(deps, key=lambda e: e.date):
        evolution.append(DatedObservation(
            title=f"Dependencies changed in {e.meta.get('path')}", description=clip(e.content, 400),
            date=e.date, classification="EXPLICIT", confidence=0.9, evidence_ids=[e.key],
            contradicting_evidence_ids=[], reasoning="",
        ))
    evolution.sort(key=lambda o: o.date or "")

    coupling = [
        _obs(f"{e.source.split(':', 1)[1]}/ depends on {e.target.split(':', 1)[1]}/",
             f"Code in {e.source.split(':', 1)[1]}/ imports from {e.target.split(':', 1)[1]}/ ({e.basis}).",
             [e.source, e.target], confidence=0.85)
        for e in sorted((e for e in ds.edges if e.relationship_type == "DEPENDS_ON"),
                        key=lambda e: -int((e.basis.split() or ["0"])[0]) if e.basis.split()[0].isdigit() else 0)[:8]
    ]
    return ArchitectOutput(summary=summary, patterns=patterns, modules=modules, evolution=evolution,
                           coupling=coupling)


def run(ds: Dataset, llm: LLMClient | None, settings: Settings) -> AgentResult[ArchitectOutput]:
    return execute(
        NAME, llm=llm,
        system=system_prompt("the Architect", TASK),
        user=lambda: build_prompt(ds, settings),
        schema=ArchitectOutput,
        deterministic=lambda: deterministic(ds),
    )
