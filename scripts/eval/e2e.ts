// End-to-end eval: drive the research *tools* (run / anchor / poll / record /
// verdict) through the two terminal outcomes the loop must reach — a `supported`
// chapter and a `refuted` one — against a real oracle/reference/anchor. This
// complements the per-gate unit tests by exercising the wiring, not just the
// gate functions. It uses a real program (no `sh -c`), so it mirrors the agent path.
//
//   npx --yes bun scripts/eval/e2e.ts
//
// Exit code is non-zero if any scenario's expected outcome is not reached.

import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { ResearchConfig } from "../../plugin/config"
import { registerHooks } from "../../plugin/hooks"
import { registerTools, statePaths } from "../../plugin/tools"

const dirs: string[] = []
const mkd = (p: string) => {
  const d = mkdtempSync(p)
  dirs.push(d)
  return d
}
process.on("exit", () => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))

const c = (agent = "verifier") => ({ sessionID: "ses_eval", agent, messageID: "m", id: "i" })

function setup(root: string, limits: Record<string, any> = {}) {
  const tools: Record<string, any> = {}
  const hooks: Record<string, Function> = {}
  const ctx = {
    tool: { transform: (f: Function) => f({ add: (t: any) => (tools[t.name] = t) }), hook: (n: string, f: Function) => (hooks["tool:" + n] = f) },
    permission: { assert: async () => {}, hook: (n: string, f: Function) => (hooks["permission:" + n] = f) },
    shell: { hook: (n: string, f: Function) => (hooks["shell:" + n] = f) },
    session: { hook: (n: string, f: Function) => (hooks["session:" + n] = f) },
  }
  const cfg = {
    root,
    paths: { writeRoots: [root], roleWriteRoots: {}, stateDir: ".research" },
    limits: { runGateSeconds: 60, requireReplication: true, minSeeds: 2, requireAnchor: true, vacuousFactor: 1e7, ...limits },
    env: { python: "python3", test: ["true"] },
  } as unknown as ResearchConfig
  registerTools(ctx, cfg)
  registerHooks(ctx, cfg)
  return { tools, cfg, hooks }
}

/** Run the permission "evaluate" hook for an edit and return the effect. */
function editEffect(hooks: Record<string, Function>, agent: string, root: string, file: string): string | undefined {
  const event: any = { agent, action: "edit", resources: [join(root, file)], effect: undefined }
  hooks["permission:evaluate"](event)
  return event.effect
}

const raw = (p: string, rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")

/** The reproduction program (a real entry point, so no `sh -c`): prints its first
 *  arg, or fails on the word `fail` (the negative control reuses the same command). */
const BENCH = "import sys\nv = sys.argv[1]\nif v == 'fail':\n    print('1.0')\n    print('ORACLE: FAIL')\n    sys.exit(1)\nprint(v)\n"

/** Build a fully grounded world via the real tools (recon -> prediction -> run -> frame). */
async function world(root: string, cand: { a: number; b: number; dir?: string }) {
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  mkdirSync(join(root, ".research", "logs"), { recursive: true })
  const ref = join(root, "ref.py")
  writeFileSync(ref, "import sys; print(sys.argv[1])")
  const crossPy = join(root, "cross.py")
  writeFileSync(crossPy, `print(${(cand.a + cand.b) / 2})`)
  const bench = join(root, "bench.py")
  writeFileSync(bench, BENCH)
  const repro = ["python3", "bench.py"]
  // reference executed via `run` (a produced run whose argv names it)
  raw(p, { kind: "run", log_path: ref, argv: ["python", ref], exit_code: 0 })
  await tools.record.execute({ kind: "brief", params: { raw: "task", interpretation: "restate", success_criterion: "done", open_ended: false } }, c("research"))
  raw(p, { kind: "question", agent: "research", text: "which target?" })
  raw(p, { kind: "answer", via: "tool", agent: "research", text: "this one" })
  raw(p, { kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  // recon maps the problem and names the reproduction command (the frame binds to it)
  await tools.record.execute({ kind: "recon", params: { problem: "reproduce the baseline", components: ["bench.py"], entry_points: ["python3 bench.py"], repro_cmd: repro, quantities: ["value"], unknowns: [] } }, c("recon"))
  // baseline: mean 1.0 (two produced runs, distinct argv)
  const baseLogs: string[] = []
  for (const [i, r] of [1.0, 1.0].entries()) {
    const res = await tools.run.execute({ command: "python3", args: ["bench.py", String(r), `seed${i}`] }, c())
    baseLogs.push(JSON.parse(String(res.content)).log_path)
  }
  raw(p, { kind: "baseline", params: { cmd: repro, seeds: [0, 1], results: [1.0, 1.0], logs: baseLogs } })
  // predict the baseline BEFORE running it (the comprehension lever)
  raw(p, { ts: new Date().toISOString(), kind: "expectation", agent: "research", params: { log_path: ".research/logs/frame.log", expected: 1.0, domain: "eval", tol: 0.5 } })
  await tools.run.execute({ command: "python3", args: ["bench.py", "1.0", "frame"], log_path: ".research/logs/frame.log" }, c())
  const flog = join(root, ".research", "logs", "frame.log")
  raw(p, { ts: new Date().toISOString(), kind: "model", agent: "research", note: "the mechanism" })
  raw(p, { ts: new Date().toISOString(), kind: "skill", agent: "research", id: "srw-api" })
  await tools.record.execute(
    { kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: repro, result: "1.0", expected: "1.0", log: flog }, milestones: ["m"], alternatives: ["a", "b"], direction: cand.dir ?? "higher" } },
    c("research"),
  )
  await tools.record.execute(
    { kind: "spec", params: { task_class: "numeric", files: ["src"], reference: ref, oracle_cmd: repro, tolerances: 3, min_effect: 0.05, allow_relay: true, external_reference: { cmd: ["expr", "2", "+", "3"], parse: "(\\d+)", source: "expr", tol: 1e6 }, reference_source_exempt: { reason: "eval" } } },
    c("research"),
  )
  // a post-spec hypothesis prediction (the verdict requires one), predict before the run
  const exLog = join(root, ".research", "logs", "expect.log")
  raw(p, { ts: new Date().toISOString(), kind: "expectation", params: { log_path: exLog, expected: 1.0, domain: "eval", tol: 0.5 } })
  await tools.run.execute({ command: "python3", args: ["bench.py", "1.0", "expect"], log_path: ".research/logs/expect.log" }, c())
  // the anchor via the real tool, by a role other than the oracle's author
  await tools.anchor.execute({}, c("research"))
  // candidate seed runs via `run` (distinct argv per seed)
  const seedLogs: string[] = []
  for (const [i, f] of ["a", "b"].entries()) {
    const res = await tools.run.execute({ command: "python3", args: ["bench.py", String(cand[f]), `seed${i}`] }, c())
    seedLogs.push(JSON.parse(String(res.content)).log_path)
  }
  // failing negative control (same command, wrong solution) + an independent cross-check on a *different* command
  const nc = await tools.run.execute({ command: "python3", args: ["bench.py", "fail"] }, c())
  const ncLog = JSON.parse(String(nc.content)).log_path
  const xr = await tools.run.execute({ command: "python3", args: [crossPy] }, c("verifier"))
  const xLog = JSON.parse(String(xr.content)).log_path
  return { tools, cfg, p, ref, repro, seedLogs, ncLog, xLog, results: [cand.a, cand.b] }
}

async function scenarioSupported(): Promise<void> {
  const root = mkd(join(tmpdir(), "rh-eval-ok-"))
  const { tools, p, ref, repro, seedLogs, ncLog, xLog, results } = await world(root, { a: 2.0, b: 2.0 })
  await tools.record.execute({ kind: "oracle", params: { cmd: repro, reference: ref, seeds: [1, 2], results, logs: seedLogs, reference_results: results, reference_logs: await refRuns(tools, root, results), tolerance: 0.01 } }, c("implementer"))
  // the verifier re-executes the oracle itself
  await tools.run.execute({ command: "python3", args: ["bench.py", "2.0", "vrerun"] }, c())
  await tools.verdict.execute({ pass: true, claim: "supported", parity: "match", oracle_log: seedLogs[0], negative_control_log: ncLog, cross_check_log: xLog, attest: { reference_independent: true, anchor_external: true, control_valid: true, log_confirms: true } }, c())
  const v = readFileSync(p, "utf8").trim().split("\n").map((l) => JSON.parse(l)).find((r) => r.kind === "verdict")
  if (!v || v.claim !== "supported") throw new Error("expected a recorded `supported` verdict")
}

async function scenarioRefuted(): Promise<void> {
  const root = mkd(join(tmpdir(), "rh-eval-no-"))
  const { tools, p, ref, repro, seedLogs, ncLog, xLog, results } = await world(root, { a: 0.5, b: 0.6 })
  await tools.record.execute({ kind: "oracle", params: { cmd: repro, reference: ref, seeds: [1, 2], results, logs: seedLogs, reference_results: results, reference_logs: await refRuns(tools, root, results) } }, c("implementer"))
  await tools.run.execute({ command: "python3", args: ["bench.py", "0.55", "vrerun"] }, c())
  await tools.verdict.execute({ pass: true, claim: "refuted", oracle_log: seedLogs[0], negative_control_log: ncLog, cross_check_log: xLog, attest: { reference_independent: true, anchor_external: true, control_valid: true, log_confirms: true } }, c())
  const v = readFileSync(p, "utf8").trim().split("\n").map((l) => JSON.parse(l)).find((r) => r.kind === "verdict")
  if (!v || v.claim !== "refuted") throw new Error("expected a recorded `refuted` verdict")
}

/** A detached run + poll (exercises the detach/poll wiring). */
async function scenarioDetach(): Promise<void> {
  const root = mkd(join(tmpdir(), "rh-eval-detach-"))
  const { tools, cfg } = setup(root)
  writeFileSync(join(root, "sleepy.py"), "import time, sys\ntime.sleep(0.2); print(7); sys.exit(3)\n")
  const r = await tools.run.execute({ command: "python3", args: ["sleepy.py"], detach: true }, c())
  const lp = JSON.parse(String(r.content)).log_path
  let out: any = {}
  for (let i = 0; i < 100 && out.exit_code == null; i++) {
    out = JSON.parse(String((await tools.poll.execute({ log_path: lp }, c())).content))
    if (out.exit_code == null) await new Promise((res) => setTimeout(res, 50))
  }
  if (out.exit_code !== 3) throw new Error(`expected exit_code 3 from the detached job, got ${out.exit_code}`)
  void statePaths(cfg)
}

/** The permission hook: an implementer edit is denied before the frame/spec, allowed after. */
async function scenarioHooks(): Promise<void> {
  const root = mkd(join(tmpdir(), "rh-eval-hooks-"))
  const { hooks } = setup(root, { requireFrame: true, requireSpec: true })
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  const before = editEffect(hooks, "implementer", root, "scripts/x.py")
  if (before !== "deny") throw new Error(`expected the implementer's first edit to be denied (no frame/spec), got ${before}`)
  await world(root, { a: 2.0, b: 2.0 })
  const after = editEffect(hooks, "implementer", root, "scripts/x.py")
  if (after === "deny") throw new Error("expected the implementer's edit to be allowed once the frame+spec exist")
}

let refC = 0
async function refRuns(tools: any, root: string, results: number[]) {
  const ref = join(root, "ref.py")
  const tag = refC++
  const logs: string[] = []
  for (const [i, r] of results.entries()) {
    const res = await tools.run.execute({ command: "python3", args: [ref, String(r), `ref${tag}_${i}`] }, c())
    logs.push(JSON.parse(String(res.content)).log_path)
  }
  return logs
}

const scenarios: [string, () => Promise<void>][] = [
  ["supported chapter", scenarioSupported],
  ["refuted chapter", scenarioRefuted],
  ["detach + poll", scenarioDetach],
  ["permission hook", scenarioHooks],
]

let failed = 0
for (const [name, fn] of scenarios) {
  try {
    await fn()
    console.log(`PASS  ${name}`)
  } catch (e: any) {
    failed++
    console.log(`FAIL  ${name}: ${e?.message ?? e}`)
  }
}
console.log(`${scenarios.length - failed}/${scenarios.length} scenarios passed`)
process.exit(failed ? 1 : 0)
