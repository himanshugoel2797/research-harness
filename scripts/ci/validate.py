#!/usr/bin/env python3
"""CI checks: skill/agent frontmatter, manifest, config, non-empty plugin modules."""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
errors: list[str] = []


def frontmatter(text: str) -> dict[str, str]:
    if not text.startswith("---"):
        return {}
    end = text.find("\n---", 3)
    if end < 0:
        return {}
    fm: dict[str, str] = {}
    for line in text[3:end].splitlines():
        if ":" in line:
            k, v = line.split(":", 1)
            fm[k.strip()] = v.strip()
    return fm


skills_dir = ROOT / "plugin" / "skills"
for d in sorted(p for p in skills_dir.iterdir() if p.is_dir()):
    skill = d / "SKILL.md"
    if not skill.is_file():
        errors.append(f"skill {d.name}: missing SKILL.md")
        continue
    fm = frontmatter(skill.read_text())
    for key in ("name", "description"):
        if not fm.get(key):
            errors.append(f"skill {d.name}: SKILL.md missing '{key}'")

manifest = skills_dir / "_sources.json"
if manifest.is_file():
    try:
        json.loads(manifest.read_text())
    except json.JSONDecodeError as exc:
        errors.append(f"_sources.json invalid JSON: {exc}")

for agent in sorted((ROOT / "plugin" / "agents").glob("*.md")):
    if not frontmatter(agent.read_text()).get("description"):
        errors.append(f"agent {agent.name}: missing frontmatter description")

for ts in sorted((ROOT / "plugin").glob("*.ts")):
    if not ts.read_text().strip():
        errors.append(f"plugin/{ts.name}: empty")

# Every shipped (non-test) module must be in package.json "files".
pkg = ROOT / "plugin" / "package.json"
try:
    files = set(json.loads(pkg.read_text()).get("files", []))
    for ts in sorted((ROOT / "plugin").glob("*.ts")):
        if ts.name.endswith(".test.ts"):
            continue
        if ts.name not in files:
            errors.append(f"plugin/{ts.name}: not listed in plugin/package.json 'files'")
except (OSError, json.JSONDecodeError) as exc:
    errors.append(f"plugin/package.json: {exc}")

# Domain skills must be registered in roles.ts DOMAIN_SKILLS.
roles_src = (ROOT / "plugin" / "roles.ts").read_text()
for d in sorted(p for p in skills_dir.iterdir() if p.is_dir()):
    if d.name.startswith("srw-") and f'"{d.name}"' not in roles_src:
        errors.append(f"skill {d.name}: srw-* but not in roles.ts DOMAIN_SKILLS")

# Every agent must be registered in roles.ts (ALLOW/SPAWNABLE) and hooks.ts
# (RESEARCH_AGENTS); subagents also in config.ts DEFAULT_STEPS.
hooks_src = (ROOT / "plugin" / "hooks.ts").read_text()
config_src = (ROOT / "plugin" / "config.ts").read_text()
for agent in sorted((ROOT / "plugin" / "agents").glob("*.md")):
    aid = agent.stem
    if f'"{aid}"' not in roles_src and f"{aid}:" not in roles_src:
        errors.append(f"agent {aid}: not registered in roles.ts (ALLOW/SPAWNABLE)")
    if f'"{aid}"' not in hooks_src:
        errors.append(f"agent {aid}: not in hooks.ts RESEARCH_AGENTS")
    if aid != "research" and f"{aid}:" not in config_src and f'"{aid}":' not in config_src:
        errors.append(f"agent {aid}: not in config.ts DEFAULT_STEPS")

if errors:
    print("FAIL:")
    for e in errors:
        print(" -", e)
    sys.exit(1)
print("OK: skills, agents, manifest, config validated")
