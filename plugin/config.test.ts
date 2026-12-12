import { afterAll, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { loadConfig } from "./config"

const dirs: string[] = []
const mkd = (p: string) => {
  const d = mkdtempSync(p)
  dirs.push(d)
  return d
}
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))

const ctx = (options: any = {}, dir = "/proj") => ({ location: { directory: dir }, options })

test("defaults are safe and self-contained (no marker file)", () => {
  const cfg = loadConfig(ctx())
  expect(cfg.root).toBe("/proj")
  expect(cfg.limits.maxTestRunsPerTask).toBe(12)
  expect(cfg.limits.compoundShell).toBe("ask")
  expect(cfg.limits.autoApprove).toBe(true)
  expect(cfg.limits.requireVerdict).toBe(true)
  expect(cfg.limits.freezeSpec).toBe(true)
  expect(cfg.paths.writeRoots).toEqual([]) // no assumed layout
  expect(cfg.paths.roleWriteRoots).toEqual({ recon: ["repro"] }) // recon is scoped to the reproduction
  expect(cfg.paths.stateDir).toBe(".research")
  expect(cfg.paths.treeSkip).toEqual([])
  expect(cfg.env.python).toBe("python3")
  expect(cfg.env.test).toEqual(["python3", "-m", "pytest", "-q"])
})

test("test_command is auto-detected per ecosystem, and overridable", () => {
  const rust = mkd(join(tmpdir(), "rh-"))
  writeFileSync(join(rust, "Cargo.toml"), "")
  expect(loadConfig(ctx({}, rust)).env.test).toEqual(["cargo", "test", "--quiet"])
  const mk = mkd(join(tmpdir(), "rh-"))
  writeFileSync(join(mk, "Makefile"), "")
  expect(loadConfig(ctx({}, mk)).env.test).toEqual(["make", "test"])
  expect(loadConfig(ctx({ test_command: ["make", "check"] })).env.test).toEqual(["make", "check"])
})

test("plugin options override the defaults", () => {
  const cfg = loadConfig(
    ctx({ max_test_runs_per_task: 3, compound_shell: "bogus", auto_approve: false, python: "/x/python" }),
  )
  expect(cfg.limits.maxTestRunsPerTask).toBe(3)
  expect(cfg.limits.compoundShell).toBe("ask") // invalid value falls back
  expect(cfg.limits.autoApprove).toBe(false)
  expect(cfg.env.python).toBe("/x/python")
})

test("subagent steps have defaults and accept overrides", () => {
  const cfg = loadConfig(ctx({ subagent_steps: { implementer: 7 } }))
  expect(cfg.limits.subagentSteps.verifier).toBe(80)
  expect(cfg.limits.subagentSteps.recon).toBe(50)
  expect(cfg.limits.subagentSteps.implementer).toBe(7)
})

test("bad options are coerced, not silently disabling limits", () => {
  const cfg = loadConfig(
    ctx({
      max_test_runs_per_task: "many",
      compound_shell: "ALLOW",
      write_roots: "src",
      role_write_roots: { implementer: "src" },
    }),
  )
  expect(cfg.limits.maxTestRunsPerTask).toBe(12) // finite, not NaN
  expect(cfg.limits.compoundShell).toBe("allow") // case-insensitive
  expect(cfg.paths.writeRoots).toEqual(["src"]) // string -> [string]
  expect(cfg.paths.roleWriteRoots).toEqual({ recon: ["repro"], implementer: ["src"] })
})

test("state_dir is normalised so git-ignore works", () => {
  expect(loadConfig(ctx({ state_dir: "./.research" })).paths.stateDir).toBe(".research")
  expect(loadConfig(ctx({ state_dir: "./state" })).paths.stateDir).toBe("state")
  expect(loadConfig(ctx({ state_dir: ".." })).paths.stateDir).toBe(".research")
})

test("tree_skip accepts a string or list and stays out of the tree hash", () => {
  expect(loadConfig(ctx({ tree_skip: "**/__logs__" })).paths.treeSkip).toEqual(["**/__logs__"])
  expect(loadConfig(ctx({ tree_skip: ["a/**", "b"] })).paths.treeSkip).toEqual(["a/**", "b"])
  expect(loadConfig(ctx()).paths.treeSkip).toEqual([])
})

test("a project .opencode/research.json merges over (not replaces) the global options", () => {
  const root = mkd(join(tmpdir(), "rh-projopts-"))
  mkdirSync(join(root, ".opencode"), { recursive: true })
  writeFileSync(
    join(root, ".opencode", "research.json"),
    '{\n  // project-specific: skip a log dir the run writes\n  "tree_skip": ["**/__logs__"],\n  "min_seeds": 4\n}\n',
  )
  const cfg = loadConfig(ctx({ min_seeds: 2, models: { verifier: "p/v" } }, root))
  expect(cfg.paths.treeSkip).toEqual(["**/__logs__"]) // project adds it
  expect(cfg.limits.minSeeds).toBe(4) // project overrides
  expect(cfg.models.verifier).toBe("p/v") // the global option is not lost
})

test("models can target a specific role (e.g. the verifier) and vacuous_factor is configurable", () => {
  const root = mkd(join(tmpdir(), "rh-cfg-"))
  const cfg = loadConfig({ location: { directory: root }, options: { models: { verifier: "anthropic/claude-opus-4", main: "x/y" }, vacuous_factor: 1e4 } })
  expect(cfg.models.verifier).toBe("anthropic/claude-opus-4")
  expect(cfg.models.main).toBe("x/y")
  expect(cfg.limits.vacuousFactor).toBe(1e4)
  const dflt = loadConfig({ location: { directory: root }, options: {} })
  expect(dflt.limits.vacuousFactor).toBe(1e7)
})
