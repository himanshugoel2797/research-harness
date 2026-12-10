// Enforcement hooks. Everything the model cannot self-apply lives here.

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"

import type { ResearchConfig } from "./config"
import { isWithinWriteRoots, writeScopeHint } from "./paths"

export const RESEARCH_AGENTS = new Set([
  "research",
  "architect",
  "checker",
  "scout",
  "implementer",
  "verifier",
  "critic",
  "drafter",
])

// The orchestrator (`research`) is free to range; only the delegated roles are
// confined to the project. Keeps a nonstandard-layout project workable.
const CONFINED_AGENTS = new Set([...RESEARCH_AGENTS].filter((a) => a !== "research"))

// These roles must not write before a spec exists (the `architect` writes it).
const SPEC_FIRST_AGENTS = new Set(["implementer", "checker", "drafter"])

/** A filename that looks like a task spec: a `spec`/`specs`/`specification` token. */
const SPEC_NAME = /(^|[^a-z])spec(s|ification)?([^a-z]|$)|[a-z]spec(s|ification)?([^a-z]|$)/i

/** Read provenance records (best-effort). */
function readProv(root: string, stateDir: string): any[] {
  try {
    return readFileSync(join(root, stateDir, "prov", "runs.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l)
        } catch {
          return null
        }
      })
      .filter(Boolean)
  } catch {
    return []
  }
}
const lastTs = (recs: any[], pred: (r: any) => boolean) =>
  recs.filter(pred).map((r) => String(r.ts ?? "")).sort().at(-1) ?? ""

/**
 * Is there a spec for the *current* task? True when a spec was recorded at/after
 * the last PASS verdict (a task reset), or — for a first task — a spec file exists.
 */
function hasCurrentSpec(root: string, stateDir: string): boolean {
  const recs = readProv(root, stateDir)
  const lastPass = lastTs(recs, (r) => r.kind === "verdict" && r.pass === true && r.agent === "verifier")
  if (!lastPass) return hasSpec(root, stateDir)
  return lastTs(recs, (r) => r.kind === "spec") >= lastPass
}

/** The spec gate: the drafter may write with any spec (it runs after verify). */
function specOk(agent: string, root: string, stateDir: string): boolean {
  return agent === "drafter" ? hasSpec(root, stateDir) : hasCurrentSpec(root, stateDir)
}

/**
 * Is there a task spec? True when the architect *recorded* one (`kind:"spec"`), or
 * there is a `*.md|txt|rst|adoc` file named `*spec*` / under a `spec(s)/` dir.
 * Deliberately NOT any `design.md`/`plan.md` (so e.g. `docs/design-notes.md`
 * doesn't silently open the gate).
 */
function hasSpec(root: string, stateDir: string, maxDepth = 3): boolean {
  for (const r of readProv(root, stateDir)) {
    if (r.kind === "spec") return true // trusted
  }
  const skip = new Set([stateDir, ".git", "node_modules", "__pycache__", ".pytest_cache", ".venv", ".env", "venv"])
  const walk = (dir: string, depth: number, inSpecDir: boolean): boolean => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return false
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (skip.has(e.name)) continue
        const spec = inSpecDir || /^specs?$/i.test(e.name)
        if (depth < maxDepth && walk(join(dir, e.name), depth + 1, spec)) return true
      } else if (e.isFile() && /\.(md|txt|rst|adoc)$/i.test(e.name) && (inSpecDir || SPEC_NAME.test(e.name))) {
        return true
      }
    }
    return false
  }
  return walk(root, 0, false)
}

/** Does a path look like a spec file (so it may be written before a spec exists)? */
function looksLikeSpecPath(p: string): boolean {
  const base = basename(p)
  return /\.(md|txt|rst|adoc)$/i.test(base) && (SPEC_NAME.test(base) || /(^|[\\/])specs?[\\/]/i.test(p))
}

const DESTRUCTIVE = [
  /\brm\s+-[a-z]*r/i,
  /\bgit\s+(push|reset|clean)\b/,
  /\b(npm|pnpm|yarn|bun)\s+(install|add|ci)\b/i,
  /\b(pip|pip3|uv|poetry|conda|mamba)\s+(install|add)\b/i,
  /\b(cargo|go)\s+(install|add|get)\b/i,
  /\b(apt|apt-get|dnf|pacman|brew|gem)\s+(install|update|upgrade)\b/i,
]

export function registerHooks(ctx: any, cfg: ResearchConfig) {
  // Deny/ask path. Runs for allow/ask decisions (an explicit deny is final).
  ctx.permission.hook("evaluate", (event: any) => {
    const agent = event.agent
    if (!agent || !RESEARCH_AGENTS.has(agent)) return
    const resources: string[] = event.resources ?? []
    const cmd = resources.join(" ")

    // Any file access outside the project requires explicit permission, so a fresh
    // research run can't silently peek at prior work in a sibling folder. The
    // auto-approver leaves these asks to the user (confine_reads=false to allow).
    if (event.action === "external_directory" && cfg.limits.confineReads !== false) {
      const list = resources.slice(0, 3).join(", ") + (resources.length > 3 ? ", …" : "")
      event.effect = "ask"
      event.message = `outside the project: ${list} — allow? (confine_reads=false to skip)`
      return
    }

    // Keep restricted subagents inside the project. `deny` (not `ask`) so it
    // still bites under the auto-approver.
    if (event.action === "edit" && CONFINED_AGENTS.has(agent)) {
      const roots = cfg.paths.roleWriteRoots?.[agent] ?? cfg.paths.writeRoots
      const bad = resources.filter(
        (r) => !isWithinWriteRoots(cfg.root, roots, cfg.paths.stateDir, r),
      )
      if (bad.length) {
        event.effect = "deny"
        event.message = `write outside the project: ${bad.join(", ")} (${writeScopeHint(roots)})`
        return
      }
      // Spec frozen: once a spec *file* exists, only the architect may revise it.
      // A not-yet-existing spec path may still be created (bootstrap / new task).
      if (
        cfg.limits.freezeSpec !== false &&
        SPEC_FIRST_AGENTS.has(agent) &&
        resources.some((r) => looksLikeSpecPath(r) && existsSync(resolve(cfg.root, r)))
      ) {
        event.effect = "deny"
        event.message = "spec is frozen — have the architect revise + re-record it (freeze_spec=false to skip)"
        return
      }
      // Spec before code: an implementer/oracle/drafter may not write until a
      // *current* spec exists — except a spec file itself (bootstrap).
      if (
        cfg.limits.requireSpec &&
        SPEC_FIRST_AGENTS.has(agent) &&
        !specOk(agent, cfg.root, cfg.paths.stateDir) &&
        !(resources.length > 0 && resources.every(looksLikeSpecPath))
      ) {
        event.effect = "deny"
        event.message = "no spec found — have the architect write AND `record` the spec (e.g. specs/<task>.md) first (require_spec=false to skip)"
      }
      return
    }

    // Spec before *any* work, not just edits: a spec-first agent may not `run`
    // or `shell` either until a spec exists (covers the run/shell bypass).
    if (
      (event.action === "run" || event.action === "run_tests" || event.action === "shell") &&
      cfg.limits.requireSpec &&
      SPEC_FIRST_AGENTS.has(agent) &&
      !specOk(agent, cfg.root, cfg.paths.stateDir)
    ) {
      event.effect = "deny"
      event.message = "no spec found — have the architect write the spec (e.g. specs/<task>.md) first (require_spec=false to skip)"
      return
    }

    if (event.action === "shell") {
      if (resources.length > 1 && cfg.limits.compoundShell !== "allow") {
        event.effect = cfg.limits.compoundShell
        event.message = `compound shell (${resources.length} commands): prefer run(argv), or split`
        return
      }
    }
    if (event.action === "shell" || event.action === "run" || event.action === "run_tests") {
      if (DESTRUCTIVE.some((r) => r.test(cmd))) {
        event.effect = "ask"
        event.message = "destructive command — confirm"
      }
    }
  })

  // Real exit codes even with pipes. The shell event has no agent (and the stream is
  // server-global), so pipefail is applied unconditionally; shell provenance is
  // recorded for research agents via tool.execute.before (which does carry agent).
  try {
    ctx.tool.hook("execute.before", (event: any) => {
      if (!event.agent || !RESEARCH_AGENTS.has(event.agent)) return
      if (event.tool !== "bash" && event.tool !== "shell") return
      try {
        const prov = join(cfg.root, cfg.paths.stateDir, "prov", "runs.jsonl")
        mkdirSync(dirname(prov), { recursive: true })
        appendFileSync(
          prov,
          JSON.stringify({ ts: new Date().toISOString(), kind: "shell", agent: event.agent, command: String(event.input?.command ?? "") }) + "\n",
        )
      } catch {}
    })
  } catch {}
  ctx.shell.hook("create.before", (event: any) => {
    const cmd = String(event.command ?? "")
    if (/bash|zsh/.test(event.shell ?? "") && !/^\s*set\s+-o\s+pipefail\b/.test(cmd)) {
      event.command = "set -o pipefail; " + cmd
    }
  })

  // Keep the verifier honest (hide write tools) and keep harness tools out of
  // non-research agents' tool list (so `build`/`plan` aren't surprised).
  ctx.session.hook("context", (event: any) => {
    if (!event.tools) return
    if (event.agent === "verifier") {
      for (const t of ["write", "edit", "patch", "multiedit", "apply_patch", "notebook_edit"]) {
        delete event.tools[t]
      }
    } else if (event.agent && !RESEARCH_AGENTS.has(event.agent)) {
      for (const t of ["run", "log", "run_tests", "record", "verdict"]) delete event.tools[t]
    }
  })
}
