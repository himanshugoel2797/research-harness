// End-to-end eval: drive the research gate through the two terminal outcomes it
// must be able to reach — a `supported` chapter and a `refuted` one — against a
// real oracle/reference/anchor. This is the "does the whole loop actually run"
// check, complementing the per-gate unit tests.
//
//   npx --yes bun scripts/eval/e2e.ts
//
// Exit code is non-zero if any scenario's expected outcome is not reached.

import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { ResearchConfig } from "../../plugin/config"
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
  const ctx = {
    tool: { transform: (f: Function) => f({ add: (t: any) => (tools[t.name] = t) }) },
    permission: { assert: async () => {} },
  }
  const cfg = {
    root,
    paths: { writeRoots: [], roleWriteRoots: {}, stateDir: ".research" },
    limits: { runGateSeconds: 60, requireReplication: true, minSeeds: 2, requireAnchor: true, ...limits },
    env: { python: "python3", test: ["true"] },
  } as unknown as ResearchConfig
  registerTools(ctx, cfg)
  return { tools, cfg }
}

let refC = 0
function refRuns(p: string, root: string, results: number[]) {
  const ref = join(root, "ref.py")
  const tag = refC++
  return results.map((r, i) => {
    const lp = join(root, `ref${tag}_${i}.log`)
    writeFileSync(lp, `ref ${r}`)
    appendFileSync(p, JSON.stringify({ kind: "run", log_path: lp, argv: ["python", ref, "--seed", String(i)], exit_code: 0 }) + "\n")
    return lp
  })
}

/** Build a fully grounded world (spec + anchor + frame + control) for a candidate. */
function world(root: string, candidate: { a: number; b: number; ref: number[]; dir?: string }) {
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  const ref = join(root, "ref.py")
  writeFileSync(ref, "reference")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: ref, argv: ["python", ref], exit_code: 0 }) + "\n")
  // A literal external anchor: the value 1 computed by `expr` (not relayed).
  appendFileSync(p, JSON.stringify({ kind: "anchor", agent: "verifier", values: [1], source: "expr", cmd: ["expr", "1", "+", "0"] }) + "\n")
  appendFileSync(
    p,
    JSON.stringify({
      kind: "spec",
      params: {
        task_class: "numeric",
        files: ["src"],
        reference: ref,
        oracle_cmd: "true",
        tolerances: 3,
        min_effect: 0.05,
        external_reference: { cmd: ["expr", "1", "+", "0"], parse: "(\\d+)", source: "expr", tol: 1e6 },
        reference_source_exempt: { reason: "eval" },
      },
    }) + "\n",
  )
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "brief", agent: "research", params: { raw: "task", interpretation: "restate", success_criterion: "done", open_ended: false } })
  w({ kind: "question", agent: "research", text: "which target?" })
  w({ kind: "answer", via: "tool", agent: "research", text: "this one" })
  w({ kind: "lit", agent: "scout", params: { sources: ["s"] } })
  // baseline: mean 1.0, zero spread
  for (const [i, r] of [1.0, 1.0].entries()) {
    const lp = join(root, `base${i}.log`)
    writeFileSync(lp, `baseline ${r}`)
    w({ ts: `0run${i}`, kind: "run", log_path: lp, argv: ["true"], exit_code: 0 })
  }
  appendFileSync(p, JSON.stringify({ ts: "0base", kind: "baseline", params: { cmd: "true", seeds: [0, 1], results: [1.0, 1.0], logs: [join(root, "base0.log"), join(root, "base1.log")] } }) + "\n")
  writeFileSync(join(root, "f.log"), "1.0")
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({
    kind: "frame",
    params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: candidate.dir ?? "higher" },
  })
  for (const f of ["a", "b"]) {
    writeFileSync(join(root, `${f}.log`), `result ${candidate[f]}`)
    w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  }
  // failing negative control + independent cross-check
  writeFileSync(join(root, "control.log"), "ORACLE: FAIL")
  w({ kind: "run", log_path: join(root, "control.log"), argv: ["true"], exit_code: 1 })
  writeFileSync(join(root, "cross.log"), `cross ${(candidate.a + candidate.b) / 2}`)
  w({ kind: "run", log_path: join(root, "cross.log"), argv: ["cross.py"], exit_code: 0 })
  return { tools, cfg, p, ref }
}

async function scenarioSupported(): Promise<void> {
  const root = mkd(join(tmpdir(), "rh-eval-ok-"))
  const { tools, p, ref } = world(root, { a: 2.0, b: 2.0, ref: [2.0, 2.0] })
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: ref, seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.01 } }, c("checker"))
  await tools.verdict.execute({ pass: true, claim: "supported", parity: "match", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log") }, c())
  const v = readFileSync(p, "utf8").trim().split("\n").map((l) => JSON.parse(l)).find((r) => r.kind === "verdict")
  if (!v || v.claim !== "supported") throw new Error("expected a recorded `supported` verdict")
}

async function scenarioRefuted(): Promise<void> {
  const root = mkd(join(tmpdir(), "rh-eval-no-"))
  const { tools, p, ref } = world(root, { a: 0.5, b: 0.6, ref: [0.5, 0.6] })
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: ref, seeds: [1, 2], results: [0.5, 0.6], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [0.5, 0.6], reference_logs: refRuns(p, root, [0.5, 0.6]) } }, c("checker"))
  await tools.verdict.execute({ pass: true, claim: "refuted", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log") }, c())
  const v = readFileSync(p, "utf8").trim().split("\n").map((l) => JSON.parse(l)).find((r) => r.kind === "verdict")
  if (!v || v.claim !== "refuted") throw new Error("expected a recorded `refuted` verdict")
}

const scenarios: [string, () => Promise<void>][] = [
  ["supported chapter", scenarioSupported],
  ["refuted chapter", scenarioRefuted],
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
