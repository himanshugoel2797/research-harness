import { afterAll, expect, test } from "bun:test"
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { ResearchConfig } from "./config"
import { registerTools, statePaths } from "./tools"

const dirs: string[] = []
const mkd = (p: string) => {
  const d = mkdtempSync(p)
  dirs.push(d)
  return d
}
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))

function setup(root: string) {
  const tools: Record<string, any> = {}
  const ctx = {
    tool: { transform: (f: Function) => f({ add: (t: any) => (tools[t.name] = t) }) },
    permission: { assert: async () => {} },
  }
  const cfg = {
    root,
    paths: { writeRoots: [], roleWriteRoots: {}, stateDir: ".research" },
    limits: { runGateSeconds: 60, requireReplication: true },
    env: { python: "python3", test: ["true"] },
  } as unknown as ResearchConfig
  registerTools(ctx, cfg)
  return { tools, cfg }
}

const c = (agent = "verifier") => ({ sessionID: "ses_test", agent, messageID: "m", id: "i" })

test("record and verdict append provenance with a tree_hash", async () => {
  const root = mkd(join(tmpdir(), "rh-tools-"))
  const { tools, cfg } = setup(root)
  await tools.record.execute({ kind: "spec", outputs: ["specs/x.md"] }, c("architect"))
  writeFileSync(join(root, "o.log"), "ORACLE: PASS")
  writeFileSync(join(root, "n.log"), "ORACLE: FAIL")
  // produced run logs that the verdict will cite
  appendFileSync(statePaths(cfg).provPath, JSON.stringify({ kind: "run", log_path: join(root, "o.log") }) + "\n")
  appendFileSync(statePaths(cfg).provPath, JSON.stringify({ kind: "run", log_path: join(root, "n.log") }) + "\n")
  await tools.record.execute({ kind: "oracle", params: { seeds: [1, 2], results: [0.1, 0.2], logs: [join(root, "o.log"), join(root, "n.log")] } }, c("checker"))
  await tools.verdict.execute(
    { pass: true, claim: "supported", oracle_log: join(root, "o.log"), negative_control_log: join(root, "n.log"), note: "ok" },
    c(),
  )
  const lines = readFileSync(statePaths(cfg).provPath, "utf8").trim().split("\n").map((l) => JSON.parse(l))
  expect(lines.find((l) => l.kind === "spec")?.tree_hash).toBeDefined()
  const v = lines.find((l) => l.kind === "verdict")
  expect(v?.pass).toBe(true)
  expect(v?.tree_hash).toBeDefined()
})

test("verdict rejects nc===ol and a non-produced log", async () => {
  const root = mkd(join(tmpdir(), "rh-vj-"))
  const { tools } = setup(root)
  writeFileSync(join(root, "o.log"), "x")
  await expect(
    tools.verdict.execute(
      { pass: true, claim: "supported", oracle_log: join(root, "o.log"), negative_control_log: join(root, "o.log") },
      c(),
    ),
  ).rejects.toThrow(/differ/)
  writeFileSync(join(root, "n.log"), "y")
  await expect(
    tools.verdict.execute(
      { pass: true, claim: "supported", oracle_log: join(root, "o.log"), negative_control_log: join(root, "n.log") },
      c(),
    ),
  ).rejects.toThrow(/produced/)
})

test("verdict records out_of_scope vs the spec base (works after a commit)", async () => {
  const root = mkd(join(tmpdir(), "rh-oos-"))
  const { tools, cfg } = setup(root)
  const g = (a: string) => Bun.spawnSync(["git", "-C", root, ...a.split(" ")])
  g("init -q")
  g("config user.email a@b")
  g("config user.name t")
  writeFileSync(join(root, "base.py"), "1")
  g("add -A")
  g("commit -qm x")
  await tools.record.execute({ kind: "spec", agent: "architect", params: { files: ["base.py"] } }, c("architect"))
  writeFileSync(join(root, "base.py"), "2") // in scope
  writeFileSync(join(root, "evil.py"), "1") // out of scope
  g("add -A")
  g("commit -qm y")
  writeFileSync(join(root, "o.log"), "ORACLE: PASS")
  writeFileSync(join(root, "n.log"), "FAIL")
  appendFileSync(statePaths(cfg).provPath, JSON.stringify({ kind: "run", log_path: join(root, "o.log") }) + "\n")
  appendFileSync(statePaths(cfg).provPath, JSON.stringify({ kind: "run", log_path: join(root, "n.log") }) + "\n")
  await tools.record.execute({ kind: "oracle", params: { seeds: [1, 2], results: [0.1, 0.2], logs: [join(root, "o.log"), join(root, "n.log")] } }, c("checker"))
  await tools.verdict.execute(
    { pass: true, claim: "supported", oracle_log: join(root, "o.log"), negative_control_log: join(root, "n.log") },
    c(),
  )
  const v = readFileSync(statePaths(cfg).provPath, "utf8").trim().split("\n").map((l) => JSON.parse(l)).find((l) => l.kind === "verdict")
  expect(v.out_of_scope).toContain("evil.py")
  expect(v.out_of_scope).not.toContain("base.py")
  expect(v.out_of_scope).not.toContain("o.log")
})

test("record rejects an ungrounded frame; accepts a grounded one", async () => {
  const root = mkd(join(tmpdir(), "rh-framerec-"))
  const { tools } = setup(root)
  const base = { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "0" }, milestones: ["m"] }
  await expect(tools.record.execute({ kind: "frame", params: base }, c())).rejects.toThrow(/not grounded/)
  await tools.record.execute({ kind: "lit", params: { sources: ["s"] }, note: "x" }, c())
  const r = await tools.run.execute({ command: "true" }, c())
  const log = JSON.parse(String(r.content)).log_path
  const params = { ...base, baseline: { cmd: "true", result: "0", log } }
  const ok = await tools.record.execute({ kind: "frame", params }, c())
  expect(String(ok.content)).toContain("recorded")
})

test("verdict pass requires an oracle record with >=2 seeds", async () => {
  const root = mkd(join(tmpdir(), "rh-repl-"))
  const { tools, cfg } = setup(root)
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "o.log"), "x")
  writeFileSync(join(root, "n.log"), "y")
  appendFileSync(statePaths(cfg).provPath, JSON.stringify({ kind: "run", log_path: join(root, "o.log") }) + "\n")
  appendFileSync(statePaths(cfg).provPath, JSON.stringify({ kind: "run", log_path: join(root, "n.log") }) + "\n")
  const v = { pass: true, claim: "supported", oracle_log: join(root, "o.log"), negative_control_log: join(root, "n.log") }
  await expect(tools.verdict.execute(v, c())).rejects.toThrow(/oracle/)
  // a seed list with no per-seed results is rejected at record time
  await expect(tools.record.execute({ kind: "oracle", params: { seeds: [1] } }, c("checker"))).rejects.toThrow(/results/)
  // results with no logs are rejected (the seed runs must be produced)
  await expect(tools.record.execute({ kind: "oracle", params: { seeds: [1], results: [0.1] } }, c("checker"))).rejects.toThrow(/logs/)
  // one seed with a result+log: recorded, but a PASS needs >=2
  await tools.record.execute({ kind: "oracle", params: { seeds: [1], results: [0.1], logs: [join(root, "o.log")] } }, c("checker"))
  await expect(tools.verdict.execute(v, c())).rejects.toThrow(/oracle/)
  // a fresh oracle with >=2 distinct seeds, results, and produced logs unblocks the pass
  await tools.record.execute({ kind: "oracle", params: { seeds: [1, 2], results: [0.1, 0.2], logs: [join(root, "o.log"), join(root, "n.log")] } }, c("checker"))
  await expect(tools.verdict.execute(v, c())).resolves.toBeDefined()
})

test("after an inconclusive verdict, a new frame may reuse the lit/run (record uses lastDone)", async () => {
  const root = mkd(join(tmpdir(), "rh-inconframe-"))
  const { tools, cfg } = setup(root)
  await tools.record.execute({ kind: "lit", params: { sources: ["s"] } }, c("scout"))
  const r = await tools.run.execute({ command: "true" }, c())
  const log = JSON.parse(String(r.content)).log_path
  const frame = { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "0", log }, milestones: ["m"] }
  await tools.record.execute({ kind: "frame", params: frame }, c())
  appendFileSync(statePaths(cfg).provPath, JSON.stringify({ ts: "z", kind: "verdict", pass: true, claim: "inconclusive", agent: "verifier" }) + "\n")
  await expect(tools.record.execute({ kind: "frame", params: frame }, c())).resolves.toBeDefined()
})

test("log reads a captured file", async () => {  const root = mkd(join(tmpdir(), "rh-log-"))
  const { tools, cfg } = setup(root)
  await tools.record.execute({ kind: "note", note: "hello" }, c())
  const out = await tools.log.execute({ path: statePaths(cfg).provPath, grep: "hello" })
  expect(String(out.content)).toContain("hello")
})
