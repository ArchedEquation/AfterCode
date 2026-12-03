"""Static inspection of the repository's HEAD tree.

Everything here reads file *contents* as inert text. Tree-sitter parses source
to find import statements and symbol counts; when a grammar is unavailable
(e.g. offline) a regex scan takes over and the result records which was used.
"""

from __future__ import annotations

import logging
import posixpath
import re
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import PurePosixPath

from app.config import Settings
from app.ingestion.dependencies import ecosystem, is_manifest, parse_manifest
from app.ingestion.git_repo import BlobReader, TreeEntry

logger = logging.getLogger(__name__)

VENDOR_DIRS = {
    "node_modules", "vendor", "third_party", "third-party", "thirdparty", "dist", "build",
    "target", "bower_components", "__pycache__", ".venv", "venv", "site-packages", "Pods",
    ".next", "out", "coverage", ".git", "external", "deps",
}
CONTAINER_DIRS = {
    "src", "lib", "pkg", "packages", "app", "apps", "internal", "cmd", "crates", "modules",
    "services", "components", "source", "sources",
}
LANGUAGE_BY_EXT = {
    ".py": "Python", ".js": "JavaScript", ".jsx": "JavaScript", ".mjs": "JavaScript",
    ".cjs": "JavaScript", ".ts": "TypeScript", ".tsx": "TypeScript", ".go": "Go", ".rs": "Rust",
    ".java": "Java", ".kt": "Kotlin", ".rb": "Ruby", ".php": "PHP", ".c": "C", ".h": "C",
    ".cc": "C++", ".cpp": "C++", ".hpp": "C++", ".cs": "C#", ".swift": "Swift", ".scala": "Scala",
    ".m": "Objective-C", ".sh": "Shell", ".lua": "Lua", ".ex": "Elixir", ".exs": "Elixir",
    ".erl": "Erlang", ".hs": "Haskell", ".clj": "Clojure", ".dart": "Dart", ".vue": "Vue",
    ".pl": "Perl", ".r": "R", ".jl": "Julia", ".ml": "OCaml", ".coffee": "CoffeeScript",
    ".html": "HTML", ".css": "CSS", ".scss": "SCSS", ".sql": "SQL",
}
TREE_SITTER_LANG = {
    ".py": "python", ".js": "javascript", ".jsx": "javascript", ".mjs": "javascript",
    ".cjs": "javascript", ".ts": "typescript", ".tsx": "tsx", ".go": "go", ".rs": "rust",
    ".java": "java", ".rb": "ruby", ".c": "c", ".h": "c", ".cpp": "cpp", ".cc": "cpp",
    ".hpp": "cpp", ".cs": "csharp", ".php": "php", ".kt": "kotlin",
}
_DOC_STEMS = (
    "readme", "changelog", "changes", "history", "news", "roadmap", "todo", "contributing",
    "architecture", "design", "plan", "future", "status", "vision", "goals",
)
_DOC_EXTS = {".md", ".markdown", ".rst", ".txt", ".adoc", ""}
_NOTABLE_NAMES = {
    "dockerfile", "docker-compose.yml", "docker-compose.yaml", "makefile", ".travis.yml",
    ".gitlab-ci.yml", "jenkinsfile", "appveyor.yml", "tox.ini", "license", "license.md",
    "license.txt", "copying",
}
_TODO = re.compile(r"\b(TODO|FIXME|XXX|HACK)\b[\s:(\-]")
_STUB = re.compile(
    r"raise\s+NotImplementedError|unimplemented!\s*\(|todo!\s*\(|NotImplementedException"
    r"|(?:throw|panic|Error)\W{0,12}[\"'`]\s*(?:not\s+(?:yet\s+)?implemented|unimplemented)",
    re.I,
)
_PY_IMPORT = re.compile(r"^\s*(?:from\s+([.\w]+)\s+import\s+(.+)|import\s+(.+))$", re.M)
_JS_FROM = re.compile(r"""(?:\bfrom|\bimport)\s*\(?\s*["']([^"'\n]+)["']""")
_JS_REQUIRE = re.compile(r"""\brequire\(\s*["']([^"'\n]+)["']\s*\)""")
_GO_IMPORT = re.compile(r'"([^"\n]+)"')
_RUST_USE = re.compile(r"\buse\s+(?:::)?([A-Za-z_][\w]*)(?:::([A-Za-z_][\w]*))?")


@dataclass
class TodoItem:
    path: str
    line: int
    kind: str
    text: str
    context: str


@dataclass
class Document:
    path: str
    text: str


@dataclass
class ManifestInfo:
    path: str
    ecosystem: str
    dependencies: dict[str, str]


@dataclass
class ModuleInfo:
    path: str
    file_count: int = 0
    size_bytes: int = 0
    languages: Counter = field(default_factory=Counter)
    todo_count: int = 0
    symbol_count: int = 0
    internal_imports: Counter = field(default_factory=Counter)
    sample_files: list[str] = field(default_factory=list)


@dataclass
class CodeAnalysis:
    file_count: int = 0
    total_bytes: int = 0
    languages: Counter = field(default_factory=Counter)
    modules: dict[str, ModuleInfo] = field(default_factory=dict)
    documents: list[Document] = field(default_factory=list)
    manifests: list[ManifestInfo] = field(default_factory=list)
    todos: list[TodoItem] = field(default_factory=list)
    external_imports: Counter = field(default_factory=Counter)
    files_parsed: int = 0
    parser: str = "none"
    truncated: bool = False
    todo_total: int = 0

    def outline(self, max_modules: int = 40) -> str:
        lines = []
        ordered = sorted(self.modules.values(), key=lambda m: (-m.file_count, m.path))
        for mod in ordered[:max_modules]:
            langs = ", ".join(f"{n}" for n, _ in mod.languages.most_common(3)) or "no source"
            lines.append(
                f"{mod.path}/ - {mod.file_count} files, {mod.size_bytes // 1024} KB, {langs}"
                + (f", {mod.symbol_count} symbols" if mod.symbol_count else "")
                + (f", {mod.todo_count} TODO markers" if mod.todo_count else "")
            )
        if len(ordered) > max_modules:
            lines.append(f"... and {len(ordered) - max_modules} smaller directories")
        return "\n".join(lines)


def is_vendored(path: str) -> bool:
    parts = path.split("/")
    return any(p in VENDOR_DIRS for p in parts[:-1]) or path.endswith((".min.js", ".min.css", ".lock"))


def module_of(path: str) -> str:
    parts = path.split("/")
    if len(parts) == 1:
        return "(root)"
    if parts[0] in CONTAINER_DIRS and len(parts) > 2:
        return f"{parts[0]}/{parts[1]}"
    return parts[0]


def is_document(path: str) -> bool:
    p = PurePosixPath(path)
    if p.suffix.lower() not in _DOC_EXTS:
        return False
    depth = len(p.parts)
    stem = p.stem.lower()
    if depth == 1:
        return stem.startswith(_DOC_STEMS)
    if p.parts[0].lower() in ("docs", "doc", "documentation") and depth <= 3:
        return p.suffix.lower() in (".md", ".markdown", ".rst", ".adoc")
    return False


def is_roadmap_path(path: str) -> bool:
    stem = PurePosixPath(path).stem.lower()
    return stem.startswith(("roadmap", "todo", "plan", "future")) and PurePosixPath(
        path
    ).suffix.lower() in _DOC_EXTS


def is_notable_path(path: str) -> bool:
    """Files whose creation or deletion is itself a historical event."""
    p = PurePosixPath(path)
    name = p.name.lower()
    if is_manifest(path) and len(p.parts) <= 2:
        return True
    if len(p.parts) == 1 and (name in _NOTABLE_NAMES or is_document(path)):
        return True
    if path.startswith(".github/workflows/") or path.startswith(".circleci/"):
        return True
    return name.startswith("dockerfile") and len(p.parts) <= 2


def scan_markers(path: str, text: str, per_file: int = 8) -> list[TodoItem]:
    items: list[TodoItem] = []
    lines = text.splitlines()
    for i, line in enumerate(lines):
        if len(line) > 400:
            continue
        kind = None
        if m := _TODO.search(line):
            kind = m.group(1).lower()
        elif _STUB.search(line):
            kind = "stub"
        if kind is None:
            continue
        context = "\n".join(l[:200] for l in lines[max(0, i - 1) : i + 2])
        items.append(TodoItem(path=path, line=i + 1, kind=kind, text=line.strip()[:300], context=context))
        if len(items) >= per_file:
            break
    return items


class _Parser:
    """Tree-sitter front end with a per-language availability cache."""

    def __init__(self) -> None:
        self._unavailable: set[str] = set()
        self.used_tree_sitter = False
        self.used_regex = False
        try:
            import tree_sitter_language_pack as pack

            self._pack = pack
        except Exception:  # pragma: no cover - optional dependency
            self._pack = None

    def statements(self, ext: str, text: str) -> tuple[list[str] | None, int]:
        """Return (import statement texts or None if unparsed, symbol count)."""
        lang = TREE_SITTER_LANG.get(ext)
        if self._pack is None or lang is None or lang in self._unavailable:
            return None, 0
        try:
            result = self._pack.process(
                text, self._pack.ProcessConfig(lang, exports=False, parse_timeout_ms=4000)
            )
        except Exception as exc:
            name = type(exc).__name__
            if "Download" in name or "LanguageNotFound" in name or "DynamicLoad" in name:
                logger.warning("tree-sitter grammar %s unavailable (%s)", lang, name)
                self._unavailable.add(lang)
            return None, 0
        self.used_tree_sitter = True
        return [imp.source for imp in result.imports], len(result.structure)


def _python_specs(statements: list[str]) -> list[tuple[str, int, list[str]]]:
    """(module, relative level, imported names) per import."""
    specs: list[tuple[str, int, list[str]]] = []
    for stmt in statements:
        flat = " ".join(stmt.replace("(", " ").replace(")", " ").replace("\\", " ").split())
        if flat.startswith("from "):
            m = re.match(r"from\s+([.\w]+)\s+import\s+(.+)", flat)
            if not m:
                continue
            base = m.group(1)
            level = len(base) - len(base.lstrip("."))
            names = [n.split(" as ")[0].strip() for n in m.group(2).split(",") if n.strip()]
            specs.append((base.lstrip("."), level, names))
        elif flat.startswith("import "):
            for part in flat[len("import ") :].split(","):
                name = part.split(" as ")[0].strip()
                if name:
                    specs.append((name, 0, []))
    return specs


class _Resolver:
    """Maps import specifiers to in-repo module directories."""

    def __init__(self, paths: list[str], go_module: str | None):
        self.files = set(paths)
        self.dirs: set[str] = set()
        for p in paths:
            d = posixpath.dirname(p)
            while d and d not in self.dirs:
                self.dirs.add(d)
                d = posixpath.dirname(d)
        self.go_module = go_module
        self.has_src = "src" in self.dirs
        init_dirs = {posixpath.dirname(p) for p in paths if p.endswith("/__init__.py")}
        self.py_modules: dict[str, str] = {}
        for p in paths:
            if not p.endswith(".py"):
                continue
            d, name = posixpath.split(p)
            parts = [] if name == "__init__.py" else [name[:-3]]
            while d and d in init_dirs:
                d, pkg = posixpath.split(d)
                parts.insert(0, pkg)
            # Bare single-name modules only count when they sit at an import root.
            if parts and (len(parts) > 1 or d in ("", "src", "lib")):
                self.py_modules.setdefault(".".join(parts), p)

    def _path_module(self, path: str) -> str | None:
        if path in self.files:
            return module_of(path)
        if path in self.dirs:
            return module_of(path + "/_")
        return None

    def python(self, source: str, module: str, level: int, names: list[str]) -> list[str]:
        targets: list[str] = []
        if level > 0:
            base = posixpath.dirname(source)
            for _ in range(level - 1):
                base = posixpath.dirname(base)
            candidates = [module] if module else names
            for cand in candidates:
                rel = posixpath.join(base, *cand.split(".")) if cand else base
                for probe in (rel + ".py", rel + "/__init__.py"):
                    if probe in self.files:
                        targets.append(module_of(probe))
                        break
                else:
                    if base and module:
                        targets.append(module_of(posixpath.join(base, "_")))
            return targets
        parts = module.split(".")
        for end in range(len(parts), 0, -1):
            if (hit := self.py_modules.get(".".join(parts[:end]))) is not None:
                return [module_of(hit)]
        return []

    def javascript(self, source: str, spec: str) -> str | None:
        if spec.startswith("@/") or spec.startswith("~/"):
            if not self.has_src:
                return None
            resolved = posixpath.normpath("src/" + spec[2:])
        elif spec.startswith("."):
            resolved = posixpath.normpath(posixpath.join(posixpath.dirname(source), spec))
        else:
            return None
        if resolved.startswith(".."):
            return None
        for suffix in ("", ".js", ".ts", ".tsx", ".jsx", ".mjs", ".cjs", ".vue", ".json"):
            if (hit := self._path_module(resolved + suffix)) is not None:
                return hit
        return None

    def go(self, spec: str) -> str | None:
        if self.go_module and spec.startswith(self.go_module + "/"):
            return self._path_module(spec[len(self.go_module) + 1 :])
        return None

    def rust(self, source: str, first: str, second: str | None) -> str | None:
        if first != "crate" or not second:
            return None
        parts = source.split("/")
        if "src" not in parts:
            return None
        crate_src = "/".join(parts[: len(parts) - parts[::-1].index("src")])
        for probe in (f"{crate_src}/{second}.rs", f"{crate_src}/{second}"):
            if (hit := self._path_module(probe)) is not None:
                return module_of(f"{crate_src}/{second}/_") if hit else None
        return None


def _external_name(lang: str, spec: str) -> str | None:
    if lang == "python":
        return spec.split(".")[0] or None
    if lang == "javascript":
        if spec.startswith((".", "/", "node:", "@/", "~/")):
            return None
        parts = spec.split("/")
        return "/".join(parts[:2]) if spec.startswith("@") and len(parts) > 1 else parts[0]
    if lang == "go":
        return spec if "." in spec.split("/")[0] else None  # skip the standard library
    return spec


def analyze_tree(entries: list[TreeEntry], reader: BlobReader, settings: Settings) -> CodeAnalysis:
    analysis = CodeAnalysis()
    live = [e for e in entries if not is_vendored(e.path)]
    analysis.file_count = len(live)
    analysis.total_bytes = sum(e.size for e in live)
    paths = [e.path for e in live]

    go_module = None
    for e in live:
        if e.path == "go.mod":
            text = reader.read_text(e.blob_sha, max_bytes=200_000) or ""
            if m := re.search(r"^module\s+(\S+)", text, re.M):
                go_module = m.group(1)
    resolver = _Resolver(paths, go_module)
    parser = _Parser()

    modules: dict[str, ModuleInfo] = {}
    source_files: list[TreeEntry] = []
    doc_candidates: list[TreeEntry] = []
    for e in live:
        ext = PurePosixPath(e.path).suffix.lower()
        mod = modules.setdefault(module_of(e.path), ModuleInfo(path=module_of(e.path)))
        mod.file_count += 1
        mod.size_bytes += e.size
        if len(mod.sample_files) < 6:
            mod.sample_files.append(e.path)
        if lang := LANGUAGE_BY_EXT.get(ext):
            analysis.languages[lang] += e.size
            mod.languages[lang] += e.size
            if e.size <= settings.max_source_file_bytes:
                source_files.append(e)
        if is_manifest(e.path) and len(e.path.split("/")) <= 3 and e.size <= 500_000:
            text = reader.read_text(e.blob_sha, max_bytes=500_000)
            analysis.manifests.append(
                ManifestInfo(e.path, ecosystem(e.path) or "", parse_manifest(e.path, text))
            )
        if is_document(e.path) and e.size <= 400_000:
            doc_candidates.append(e)

    # Root documents first, then the most telling files under docs/.
    def _doc_rank(e: TreeEntry) -> tuple[int, int, str]:
        stem = PurePosixPath(e.path).stem.lower()
        return (len(e.path.split("/")), 0 if stem.startswith(_DOC_STEMS) else 1, e.path)

    for e in sorted(doc_candidates, key=_doc_rank)[:24]:
        if (text := reader.read_text(e.blob_sha, max_bytes=400_000)) and text.strip():
            analysis.documents.append(Document(e.path, text))

    # Largest modules first so a file cap still covers the core of the project.
    source_files.sort(key=lambda e: (len(e.path.split("/")), e.path))
    if len(source_files) > settings.max_source_files:
        analysis.truncated = True
        source_files = source_files[: settings.max_source_files]

    todos_by_kind: dict[str, list[TodoItem]] = defaultdict(list)
    for e in source_files:
        text = reader.read_text(e.blob_sha, max_bytes=settings.max_source_file_bytes)
        if text is None:
            continue
        analysis.files_parsed += 1
        ext = PurePosixPath(e.path).suffix.lower()
        src_mod = module_of(e.path)
        mod = modules[src_mod]

        markers = scan_markers(e.path, text)
        mod.todo_count += len(markers)
        analysis.todo_total += len(markers)
        for item in markers:
            todos_by_kind[item.kind].append(item)

        statements, symbols = parser.statements(ext, text)
        mod.symbol_count += symbols
        lang = TREE_SITTER_LANG.get(ext)
        targets: list[str | None] = []
        if lang == "python":
            if statements is None:
                parser.used_regex = True
                statements = [m.group(0).strip() for m in _PY_IMPORT.finditer(text)]
            for module, level, names in _python_specs(statements):
                hits = resolver.python(e.path, module, level, names)
                targets.extend(hits)
                if not hits and level == 0 and (ext_name := _external_name("python", module)):
                    analysis.external_imports[f"python:{ext_name}"] += 1
        elif lang in ("javascript", "typescript", "tsx"):
            if statements is None:
                parser.used_regex = True
                specs = _JS_FROM.findall(text)
            else:
                specs = [s for stmt in statements for s in _JS_FROM.findall(stmt)]
            specs += _JS_REQUIRE.findall(text)
            for spec in specs:
                hit = resolver.javascript(e.path, spec)
                targets.append(hit)
                if hit is None and (ext_name := _external_name("javascript", spec)):
                    analysis.external_imports[f"npm:{ext_name}"] += 1
        elif lang == "go":
            if statements is None:
                parser.used_regex = True
                block = re.search(r"\bimport\s*\((.*?)\)", text, re.S)
                statements = [block.group(1)] if block else re.findall(r'^import\s+.*$', text, re.M)
            for stmt in statements:
                for spec in _GO_IMPORT.findall(stmt):
                    hit = resolver.go(spec)
                    targets.append(hit)
                    if hit is None and (ext_name := _external_name("go", spec)):
                        analysis.external_imports[f"go:{ext_name}"] += 1
        elif lang == "rust":
            if statements is None:
                parser.used_regex = True
                statements = re.findall(r"^\s*(?:pub\s+)?use\s+[^;]+;", text, re.M)
            for stmt in statements:
                if m := _RUST_USE.search(stmt):
                    first, second = m.group(1), m.group(2)
                    hit = resolver.rust(e.path, first, second)
                    targets.append(hit)
                    if hit is None and first not in ("crate", "self", "super", "std", "core", "alloc"):
                        analysis.external_imports[f"rust:{first}"] += 1
        for target in targets:
            if target and target != src_mod:
                mod.internal_imports[target] += 1

    # Keep a bounded, varied sample of markers: stubs and FIXMEs are the most telling.
    budget = settings.max_todo_evidence
    for kind in ("stub", "fixme", "todo", "hack", "xxx"):
        take = todos_by_kind.get(kind, [])[: max(0, budget)]
        analysis.todos.extend(take)
        budget -= len(take)

    analysis.modules = modules
    if parser.used_tree_sitter and parser.used_regex:
        analysis.parser = "tree-sitter+regex"
    elif parser.used_tree_sitter:
        analysis.parser = "tree-sitter"
    elif parser.used_regex:
        analysis.parser = "regex"
    return analysis
