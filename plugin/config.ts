// Config for the research mode.
//
// No marker file: the plugin is global and `research` is a primary agent you
// select like `build`/`plan`. Defaults live here and are domain-agnostic; the
// interpreter/test command are auto-detected so no per-project file is needed.

import { existsSync, readFileSync } from "node:fs"
import { isAbsolute, join, resolve } from "node:path"

export interface ResearchConfig {
  root: string
  models: Record<string, string>
  limits: {
    maxTestRunsPerTask: number
    runGateSeconds: number
    compoundShell: "allow" | "ask" | "deny"
    autoApprove: boolean
    requireSpec: boolean
    requireVerdict: boolean
    freezeSpec: boolean
    requireFrame: boolean
    requireConfirm: boolean
    requireReplication: boolean
    requireTargetConfirm: boolean
    requireAnchor: boolean
    minSeeds: number
    maxAttempts: number
    vacuousFactor: number
    subagentSteps: Record<string, number>
  }
  paths: {
    writeRoots: string[]
    roleWriteRoots: Record<string, string[]>
    stateDir: string
    /** Glob patterns (root-relative) excluded from the working-tree hash, so a run
     *  that writes transient outputs (a log/cache dir) does not invalidate the tree
     *  it just proved. A bare name matches any segment. */
    treeSkip: string[]
  }
  skillPacks?: string[]
  env: { python: string; test: string[] }
}

// Empty = no assumed directory layout: any path inside the project root is
// writable. Non-empty = restrict in-root writes to these top-level names, and
// allow absolute external trees.
const DEFAULT_WRITE_ROOTS: string[] = []

export const DEFAULT_STEPS: Record<string, number> = {
  architect: 30,
  recon: 40,
  checker: 50,
  adversary: 40,
  scout: 30,
  implementer: 50,
  verifier: 60,
  critic: 30,
  drafter: 40,
}

// A shipped write scope for `recon`: it may author the reproduction (and only that)
// before the frame exists. `[]` for a role means "use `write_roots`".
const DEFAULT_ROLE_WRITE_ROOTS: Record<string, string[]> = { recon: ["repro"] }

/** Prefer a project-local interpreter so `run`/`run_tests` just work. */
function detectPython(root: string, override?: string): string {
  if (typeof override === "string" && override.trim()) {
    const o = override.trim()
    const abs = isAbsolute(o) ? o : resolve(root, o)
    return existsSync(abs) ? abs : o
  }
  const rels = [
    ".env/bin/python",
    ".venv/bin/python",
    "venv/bin/python",
    ".env/Scripts/python.exe",
    ".venv/Scripts/python.exe",
    "venv/Scripts/python.exe",
  ]
  for (const p of rels) {
    const abs = join(root, p)
    if (existsSync(abs)) return abs
  }
  const venv = process.env.VIRTUAL_ENV // project-local wins over the ambient venv
  if (venv) for (const r of ["bin/python", "Scripts/python.exe"]) {
    const abs = join(venv, r)
    if (existsSync(abs)) return abs
  }
  return "python3"
}

/** The project's test command, so `run_tests` is not pytest-only. */
function detectTest(root: string, python: string, override?: string[]): string[] {
  if (override && override.length) return override
  const has = (f: string) => existsSync(join(root, f))
  if (has("Cargo.toml")) return ["cargo", "test", "--quiet"]
  if (has("go.mod")) return ["go", "test", "./..."]
  // Python markers before package.json: a Python repo may carry a package.json for
  // tooling but should still run pytest.
  if (
    has("pyproject.toml") ||
    has("setup.py") ||
    has("setup.cfg") ||
    has("pytest.ini") ||
    has("tox.ini")
  )
    return [python, "-m", "pytest", "-q"]
  if (has("package.json")) return ["npm", "test", "--silent", "--"]
  if (has("Makefile")) return ["make", "test"]
  return [python, "-m", "pytest", "-q"]
}

/** Coerce to a finite number; null/blank/invalid fall back to the default. */
function num(v: unknown, def: number): number {
  if (v === null || v === undefined || v === "") return def
  const n = Number(v)
  return Number.isFinite(n) ? n : def
}

/** Coerce to a boolean, accepting "false"/"0"/"no"/"off". */
function bool(v: unknown, def: boolean): boolean {
  if (v === undefined || v === null) return def
  if (typeof v === "boolean") return v
  return !["false", "0", "no", "off"].includes(String(v).toLowerCase())
}

/** Coerce to a string[] (a single string becomes a one-element list). */
function strArr(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string")
  if (typeof v === "string") return [v]
  return []
}

/** Coerce to Record<string, string[]>. */
function roleRoots(v: unknown): Record<string, string[]> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {}
  const out: Record<string, string[]> = {}
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = strArr(val)
  return out
}

/** Deep-merge `b` over `a` (b wins; plain objects recurse; arrays/scalars replace). */
function mergeOptions(a: any, b: any): any {
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const out: Record<string, any> = { ...a }
    for (const k of Object.keys(b)) out[k] = mergeOptions(a[k], b[k])
    return out
  }
  return b === undefined ? a : b
}

/** A project-local options file (`.opencode/research.json`), merged *over* the global
 *  plugin options. OpenCode's own project `opencode.json` replaces the plugin's whole
 *  `options` object, so this file lets a project add settings (e.g. `tree_skip`) without
 *  losing the global ones. Best-effort: a missing/invalid file is ignored. */
function readProjectOptions(root: string): Record<string, any> {
  for (const rel of [".opencode/research.json", ".opencode/research.jsonc"]) {
    const p = join(root, rel)
    try {
      if (!existsSync(p)) continue
      const text = readFileSync(p, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "") // block comments
        .replace(/(^|[^:])\/\/.*$/gm, "$1") // line comments (not `http://`)
      const json = JSON.parse(text)
      if (json && typeof json === "object" && !Array.isArray(json)) return json
    } catch {}
  }
  return {}
}

export function loadConfig(ctx: any): ResearchConfig {
  const root: string = ctx?.location?.directory ?? process.cwd()
  const o: Record<string, any> = mergeOptions(ctx?.options ?? {}, readProjectOptions(root))
  const compound = String(o.compound_shell ?? "ask").toLowerCase()
  const python = detectPython(root, o.python)
  const steps: Record<string, number> = { ...DEFAULT_STEPS }
  if (o.subagent_steps && typeof o.subagent_steps === "object") {
    for (const [k, v] of Object.entries(o.subagent_steps as Record<string, unknown>)) {
      const n = num(v, NaN)
      if (Number.isFinite(n)) steps[k] = Math.max(1, Math.floor(n))
    }
  }
  const models: Record<string, string> = {}
  if (o.models && typeof o.models === "object" && !Array.isArray(o.models)) {
    for (const [k, v] of Object.entries(o.models as Record<string, unknown>)) {
      if (typeof v === "string" && v) models[k] = v
    }
  }
  let stateDir = String(o.state_dir ?? ".research").replace(/^\.\//, "")
  if (!stateDir || stateDir === "." || stateDir === ".." || stateDir.startsWith("../") || isAbsolute(stateDir)) {
    stateDir = ".research"
  }
  const testOverride =
    typeof o.test_command === "string"
      ? o.test_command.trim()
        ? o.test_command.trim().split(/\s+/)
        : []
      : strArr(o.test_command)
  return {
    root,
    models,
    limits: {
      maxTestRunsPerTask: Math.max(0, Math.floor(num(o.max_test_runs_per_task, 12))),
      runGateSeconds: Math.max(0, num(o.run_gate_seconds, 600)),
      compoundShell: compound === "allow" || compound === "deny" ? compound : "ask",
      autoApprove: bool(o.auto_approve, true),
      requireSpec: bool(o.require_spec, true),
      requireVerdict: bool(o.require_verdict, true),
      freezeSpec: bool(o.freeze_spec, true),
      requireFrame: bool(o.require_frame, true),
      requireConfirm: bool(o.require_confirm, true),
      requireReplication: bool(o.require_replication, true),
      requireTargetConfirm: bool(o.require_target_confirm, true),
      requireAnchor: bool(o.require_anchor, true),
      minSeeds: Math.max(2, Math.floor(num(o.min_seeds, 3))),
      maxAttempts: Math.max(0, Math.floor(num(o.max_attempts, 5))),
      vacuousFactor: Math.max(1, num(o.vacuous_factor, 1e7)),
      subagentSteps: steps,
    },
    paths: {
      writeRoots: o.write_roots === undefined ? DEFAULT_WRITE_ROOTS : strArr(o.write_roots),
      roleWriteRoots: { ...DEFAULT_ROLE_WRITE_ROOTS, ...roleRoots(o.role_write_roots) },
      stateDir,
      treeSkip: strArr(o.tree_skip),
    },
    skillPacks: o.skill_packs === undefined ? undefined : strArr(o.skill_packs),
    env: { python, test: detectTest(root, python, testOverride) },
  }
}
