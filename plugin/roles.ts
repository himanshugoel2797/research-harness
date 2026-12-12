// Role → tool allowlist and permission ruleset. No @opencode/plugin import, so it
// is unit-testable without the plugin runtime.

import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

// Domain skills (the SRW/physical-optics pack): registered only when the project
// looks like it uses them, so a generic project isn't flooded with SRW guides.
export const DOMAIN_SKILLS = new Set([
  "srw-api", "srw-scripting", "srw-conventions", "srw-build",
  "srw-propagation", "srw-tuning", "srw-analysis", "run-diff", "skill-maintenance",
])

/** Heuristic: does the project look like it uses SRW (so its skill pack applies)? */
export function looksLikeSrw(root: string, maxDepth = 3): boolean {
  for (const m of ["pyproject.toml", "requirements.txt", "setup.py", "setup.cfg", "environment.yml"]) {
    try {
      if (readFileSync(join(root, m), "utf8").includes("srwpy")) return true
    } catch {}
  }
  for (const v of [".venv", "venv", ".env"]) {
    let vers: string[] = []
    try {
      vers = readdirSync(join(root, v, "lib"))
    } catch {
      continue
    }
    for (const pv of vers) if (existsSync(join(root, v, "lib", pv, "site-packages", "srwpy"))) return true
  }
  const skip = new Set([".git", "node_modules", ".research", ".venv", ".env", "venv", "__pycache__", ".pytest_cache"])
  const walk = (dir: string, depth: number): boolean => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return false
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (/^srwpy$/i.test(e.name)) return true
        if (depth < maxDepth && !skip.has(e.name) && walk(join(dir, e.name), depth + 1)) return true
      } else if (/^srwpy/i.test(e.name)) return true
    }
    return false
  }
  return walk(root, 0)
}

export const ALLOW: Record<string, string[]> = {
  // The orchestrator delegates; it does not implement directly (no `edit`, no `shell`,
  // and no Code-Mode `execute` — so when it has nothing to do it emits a *no-tool*
  // message and actually yields, instead of looping `execute{return "end"}`).
  research: [
    "read", "glob", "grep", "run", "run_tests", "poll", "yield", "log", "anchor", "record", "verdict",
    "skill", "question", "subagent", "webfetch", "websearch",
  ],
  architect: ["read", "glob", "grep", "edit", "shell", "run", "poll", "log", "anchor", "record", "skill", "execute", "question"],
  recon: ["read", "glob", "grep", "edit", "record", "skill", "webfetch", "websearch"],
  checker: ["read", "glob", "grep", "edit", "shell", "run", "run_tests", "poll", "log", "record", "skill", "execute"],
  adversary: ["read", "glob", "grep", "edit", "shell", "run", "run_tests", "poll", "log", "record", "skill", "execute"],
  scout: ["read", "glob", "grep", "webfetch", "websearch", "record", "skill", "execute"],
  "critic": ["read", "glob", "grep", "run", "run_tests", "poll", "webfetch", "websearch", "record", "skill", "execute"],
  implementer: ["read", "glob", "grep", "edit", "shell", "run", "run_tests", "poll", "log", "record", "skill", "execute", "question"],
  verifier: ["read", "glob", "grep", "run", "run_tests", "poll", "log", "record", "verdict", "skill", "execute"],
  drafter: ["read", "glob", "grep", "edit", "shell", "run", "run_tests", "poll", "log", "record", "skill", "execute"],
}

// The only subagents the orchestrator may spawn (an explicit allowlist, not `*`).
// `explore` is the built-in read-only codebase explorer (fresh-context recon).
export const SPAWNABLE = [
  "explore", "architect", "recon", "checker", "adversary", "implementer", "verifier", "scout", "critic", "drafter",
]

export interface PermissionRule {
  action: string
  resource: string
  effect: "allow" | "deny"
}

export function permissionsFor(id: string): PermissionRule[] {
  const rules: PermissionRule[] = [
    { action: "*", resource: "*", effect: "deny" },
    // External paths are checked against `external_directory` *before* read/edit;
    // allow it so the evaluate hook (temp dir / write_roots policy) can run.
    { action: "external_directory", resource: "*", effect: "allow" },
  ]
  for (const action of ALLOW[id] ?? ["read", "glob", "grep"]) {
    if (action === "subagent") {
      for (const s of SPAWNABLE) rules.push({ action, resource: s, effect: "allow" })
    } else {
      rules.push({ action, resource: "*", effect: "allow" })
    }
  }
  return rules
}
