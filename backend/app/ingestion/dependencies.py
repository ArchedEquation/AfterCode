"""Dependency manifest parsers.

Manifests are parsed as *data*. `setup.py` and Gradle files are scanned with
regular expressions - they are never imported or executed.
"""

from __future__ import annotations

import json
import re
import tomllib
from dataclasses import dataclass, field
from pathlib import PurePosixPath

_REQ_LINE = re.compile(r"^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(\[[^\]]*\])?\s*(.*)$")
_PEP508 = re.compile(r"^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*([^;]*)")


@dataclass
class DependencyDiff:
    added: dict[str, str] = field(default_factory=dict)
    removed: dict[str, str] = field(default_factory=dict)
    changed: dict[str, tuple[str, str]] = field(default_factory=dict)

    def __bool__(self) -> bool:
        return bool(self.added or self.removed or self.changed)

    def summary(self, limit: int = 12) -> str:
        parts: list[str] = []
        if self.added:
            names = [f"{n} {v}".strip() for n, v in sorted(self.added.items())]
            parts.append("added " + _join(names, limit))
        if self.removed:
            parts.append("removed " + _join(sorted(self.removed), limit))
        if self.changed:
            names = [f"{n} {a or '?'} -> {b or '?'}" for n, (a, b) in sorted(self.changed.items())]
            parts.append("changed " + _join(names, limit))
        return "; ".join(parts)


def _join(items: list[str], limit: int) -> str:
    shown = ", ".join(items[:limit])
    return shown + (f" (+{len(items) - limit} more)" if len(items) > limit else "")


def ecosystem(path: str) -> str | None:
    name = PurePosixPath(path).name.lower()
    if name == "package.json":
        return "npm"
    if name in ("pyproject.toml", "pipfile", "setup.py", "setup.cfg") or (
        name.startswith("requirements") and name.endswith(".txt")
    ):
        return "python"
    if name.endswith(".gemspec"):
        return "ruby"
    return {
        "go.mod": "go",
        "cargo.toml": "rust",
        "gemfile": "ruby",
        "composer.json": "php",
        "pom.xml": "maven",
        "build.gradle": "gradle",
        "build.gradle.kts": "gradle",
    }.get(name)


def is_manifest(path: str) -> bool:
    return ecosystem(path) is not None


def parse_manifest(path: str, text: str | None) -> dict[str, str]:
    """Return {dependency name: version spec}. Never raises on malformed input."""
    if not text:
        return {}
    name = PurePosixPath(path).name.lower()
    try:
        if name == "package.json":
            return _package_json(text)
        if name == "composer.json":
            return _composer_json(text)
        if name == "pyproject.toml":
            return _pyproject(text)
        if name == "pipfile":
            return _pipfile(text)
        if name == "cargo.toml":
            return _cargo(text)
        if name.startswith("requirements") and name.endswith(".txt"):
            return _requirements(text)
        if name == "setup.py":
            return _setup_py(text)
        if name == "setup.cfg":
            return _setup_cfg(text)
        if name == "go.mod":
            return _go_mod(text)
        if name == "gemfile":
            return _gemfile(text)
        if name.endswith(".gemspec"):
            return _gemspec(text)
        if name == "pom.xml":
            return _pom(text)
        if name in ("build.gradle", "build.gradle.kts"):
            return _gradle(text)
    except (ValueError, TypeError, AttributeError, KeyError):
        return {}
    return {}


def diff_dependencies(old: dict[str, str], new: dict[str, str]) -> DependencyDiff:
    diff = DependencyDiff()
    for name, version in new.items():
        if name not in old:
            diff.added[name] = version
        elif old[name] != version:
            diff.changed[name] = (old[name], version)
    for name, version in old.items():
        if name not in new:
            diff.removed[name] = version
    return diff


def _str_map(value: object) -> dict[str, str]:
    if not isinstance(value, dict):
        return {}
    return {str(k): v if isinstance(v, str) else "" for k, v in value.items()}


def _package_json(text: str) -> dict[str, str]:
    data = json.loads(text)
    deps: dict[str, str] = {}
    for key in ("dependencies", "devDependencies", "peerDependencies", "optionalDependencies"):
        deps.update(_str_map(data.get(key)))
    return deps


def _composer_json(text: str) -> dict[str, str]:
    data = json.loads(text)
    deps = _str_map(data.get("require"))
    deps.update(_str_map(data.get("require-dev")))
    return {k: v for k, v in deps.items() if k != "php" and not k.startswith("ext-")}


def _pep508_list(items: object) -> dict[str, str]:
    deps: dict[str, str] = {}
    if isinstance(items, list):
        for item in items:
            if isinstance(item, str) and (m := _PEP508.match(item)):
                deps[m.group(1).lower()] = m.group(2).strip()
    return deps


def _pyproject(text: str) -> dict[str, str]:
    data = tomllib.loads(text)
    deps = _pep508_list(data.get("project", {}).get("dependencies"))
    for group in (data.get("project", {}).get("optional-dependencies") or {}).values():
        deps.update(_pep508_list(group))
    poetry = data.get("tool", {}).get("poetry", {})
    for section in ("dependencies", "dev-dependencies"):
        for name, spec in (poetry.get(section) or {}).items():
            if name.lower() == "python":
                continue
            deps[name.lower()] = spec if isinstance(spec, str) else str(
                spec.get("version", "") if isinstance(spec, dict) else ""
            )
    return deps


def _pipfile(text: str) -> dict[str, str]:
    data = tomllib.loads(text)
    deps: dict[str, str] = {}
    for section in ("packages", "dev-packages"):
        for name, spec in (data.get(section) or {}).items():
            deps[name.lower()] = spec if isinstance(spec, str) else ""
    return deps


def _cargo(text: str) -> dict[str, str]:
    data = tomllib.loads(text)
    deps: dict[str, str] = {}
    for section in ("dependencies", "dev-dependencies", "build-dependencies"):
        for name, spec in (data.get(section) or {}).items():
            deps[name] = spec if isinstance(spec, str) else str(
                spec.get("version", "") if isinstance(spec, dict) else ""
            )
    return deps


def _requirements(text: str) -> dict[str, str]:
    deps: dict[str, str] = {}
    for raw in text.splitlines():
        line = raw.split("#", 1)[0].strip()
        if not line or line.startswith(("-", "git+", "http:", "https:", ".")):
            continue
        if m := _REQ_LINE.match(line):
            deps[m.group(1).lower()] = m.group(3).split(";", 1)[0].strip()
    return deps


def _setup_py(text: str) -> dict[str, str]:
    deps: dict[str, str] = {}
    for block in re.findall(r"(?:install_requires|tests_require)\s*=\s*\[(.*?)\]", text, re.S):
        for item in re.findall(r"""["']([^"']+)["']""", block):
            if m := _PEP508.match(item):
                deps[m.group(1).lower()] = m.group(2).strip()
    return deps


def _setup_cfg(text: str) -> dict[str, str]:
    deps: dict[str, str] = {}
    if m := re.search(r"^install_requires\s*=\s*\n((?:[ \t]+.*\n?)+)", text, re.M):
        for line in m.group(1).splitlines():
            if pm := _PEP508.match(line.strip()):
                deps[pm.group(1).lower()] = pm.group(2).strip()
    return deps


def _go_mod(text: str) -> dict[str, str]:
    deps: dict[str, str] = {}
    in_block = False
    for raw in text.splitlines():
        line = raw.split("//", 1)[0].strip()
        if line.startswith("require ("):
            in_block = True
            continue
        if in_block and line == ")":
            in_block = False
            continue
        if line.startswith("require "):
            line = line[len("require ") :].strip()
        elif not in_block:
            continue
        cols = line.split()
        if len(cols) >= 2:
            deps[cols[0]] = cols[1]
    return deps


def _gemfile(text: str) -> dict[str, str]:
    deps: dict[str, str] = {}
    for m in re.finditer(r"""^\s*gem\s+["']([^"']+)["'](?:\s*,\s*["']([^"']+)["'])?""", text, re.M):
        deps[m.group(1)] = m.group(2) or ""
    return deps


def _gemspec(text: str) -> dict[str, str]:
    deps: dict[str, str] = {}
    pattern = re.compile(
        r"""\.add_(?:runtime_|development_)?dependency\s*\(?\s*%?q?[<"'(\[{]([^>"')\]}]+)[>"')\]}]"""
        r"""(?:\s*,\s*\[?\s*["']([^"']+)["'])?"""
    )
    for m in pattern.finditer(text):
        deps[m.group(1)] = m.group(2) or ""
    return deps


def _pom(text: str) -> dict[str, str]:
    deps: dict[str, str] = {}
    for block in re.findall(r"<dependency>(.*?)</dependency>", text, re.S):
        group = re.search(r"<groupId>([^<]+)</groupId>", block)
        artifact = re.search(r"<artifactId>([^<]+)</artifactId>", block)
        version = re.search(r"<version>([^<]+)</version>", block)
        if group and artifact:
            deps[f"{group.group(1).strip()}:{artifact.group(1).strip()}"] = (
                version.group(1).strip() if version else ""
            )
    return deps


def _gradle(text: str) -> dict[str, str]:
    deps: dict[str, str] = {}
    pattern = re.compile(
        r"""\b(?:implementation|api|compile|testImplementation|testCompile|runtimeOnly|compileOnly|"""
        r"""kapt|annotationProcessor)\s*\(?\s*["']([^"':]+):([^"':]+)(?::([^"']+))?["']"""
    )
    for m in pattern.finditer(text):
        deps[f"{m.group(1)}:{m.group(2)}"] = m.group(3) or ""
    return deps
