import { afterAll, expect, test } from "bun:test"
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import type { ResearchConfig } from "./config"
import { registerTools, statePaths } from "./tools"

const ATT = { reference_independent: true, anchor_external: true, control_valid: true, log_confirms: true }

/** A run by the verifier itself — the re-execution a verdict now requires. */
function verifierRerun(p: string, root: string, cmd = "true") {
  // Report the oracle's mean, so the re-run actually *reproduces* the result.
  const recs = readFileSync(p, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
  const results = (recs.filter((r) => r.kind === "oracle").at(-1)?.params?.results ?? []).map(Number)
  const mean = results.length ? results.reduce((a: number, b: number) => a + b, 0) / results.length : 0
  const lp = join(dirname(dirname(p)), "logs", "vrerun.log")
  mkdirSync(dirname(lp), { recursive: true })
  writeFileSync(lp, `result ${mean}`)
  appendFileSync(p, JSON.stringify({ ts: new Date().toISOString(), kind: "run", agent: "verifier", log_path: lp, argv: cmd.split(" "), exit_code: 0 }) + "\n")
  return lp
}

const dirs: string[] = []
const mkd = (p: string) => {
  const d = mkdtempSync(p)
  dirs.push(d)
  return d
}
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))

function setup(root: string, limits: Record<string, any> = {}) {
  const tools: Record<string, any> = {}
  const ctx = {
    tool: { transform: (f: Function) => f({ add: (t: any) => (tools[t.name] = t) }) },
    permission: { assert: async () => {} },
  }
  const cfg = {
    root,
    paths: { writeRoots: [], roleWriteRoots: {}, stateDir: ".research", treeSkip: [] },
    limits: { runGateSeconds: 60, requireReplication: true, minSeeds: 2, vacuousFactor: 1e7, ...limits },
    env: { python: "python3", test: ["true"] },
  } as unknown as ResearchConfig
  registerTools(ctx, cfg)
  return { tools, cfg }
}

const c = (agent = "verifier") => ({ sessionID: "ses_test", agent, messageID: "m", id: "i" })

/** A replicated baseline: one run per seed (argv = cmd) + a `baseline` record.
 *  Also emits the `recon` map and the pre-run prediction the frame now requires. */
function addBaseline(p: string, root: string, cmd: string, results: number[]) {
  appendFileSync(p, JSON.stringify({ kind: "brief", agent: "research", params: { raw: "task", interpretation: "restate", success_criterion: "done", open_ended: false } }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "question", agent: "research", text: "which target?" }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "answer", via: "tool", agent: "research", text: "this one" }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "recon", agent: "recon", params: { problem: "p", components: ["c"], entry_points: ["e"], repro_cmd: cmd, quantities: ["q"], unknowns: [] } }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "skill", agent: "research", id: "srw-api" }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "expectation", agent: "research", params: { log_path: join(root, "f.log"), expected: results[0], domain: "d", tol: 0.5 } }) + "\n")
  const logs = results.map((r, i) => {
    const lp = join(root, `base${i}.log`)
    writeFileSync(lp, `baseline ${r}`)
    appendFileSync(p, JSON.stringify({ ts: `0run${i}`, kind: "run", log_path: lp, argv: cmd.split(" "), exit_code: 0 }) + "\n")
    return lp
  })
  appendFileSync(p, JSON.stringify({ ts: "0base", kind: "baseline", params: { cmd, seeds: results.map((_, i) => i), results, logs } }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "model", agent: "research", note: "the mechanism" }) + "\n")
}

/** A failing control run + an independent cross-check run (a different command). */
function addControl(p: string, root: string, ccAgent?: string) {
  const lp = join(root, "control.log")
  writeFileSync(lp, "ORACLE: FAIL")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: lp, argv: ["true"], exit_code: 1 }) + "\n")
  const xp = join(root, "cross.log")
  writeFileSync(xp, "cross 1.0")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: xp, argv: ["cross.py"], exit_code: 0, agent: ccAgent }) + "\n")
  return lp
}

/** Append a run per seed (distinct argv that executes `cmd`) and write the logs. */
function addSeeds(p: string, root: string, cmd: string, results: number[], names = ["a.log", "b.log"]) {
  return results.map((r, i) => {
    const lp = join(root, names[i])
    writeFileSync(lp, `result ${r}`)
    appendFileSync(p, JSON.stringify({ kind: "run", log_path: lp, argv: [...cmd.split(" "), "--seed", String(i)], exit_code: 0 }) + "\n")
    return lp
  })
}

let refC = 0
/** Append a reference run per seed (argv contains the reference) and return the logs. */
function refRuns(p: string, root: string, results: number[], ref = join(root, "ref.py")) {
  const tag = refC++
  return results.map((r, i) => {
    const lp = join(root, `ref${tag}_${i}.log`)
    writeFileSync(lp, `ref ${r}`)
    appendFileSync(p, JSON.stringify({ kind: "run", log_path: lp, argv: ["python", ref, "--seed", String(i)], exit_code: 0 }) + "\n")
    return lp
  })
}

/** Append a grounded frame + replicated baseline (lit, baseline, frame). */
function addFrame(p: string, root: string, cmd: string, result: number, direction = "higher") {
  const lp = join(root, "frame.log")
  writeFileSync(lp, `baseline ${result}`)
  appendFileSync(p, JSON.stringify({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } }) + "\n")
  addBaseline(p, root, cmd, [result, result])
  appendFileSync(p, JSON.stringify({ kind: "expectation", agent: "research", params: { log_path: lp, expected: result, domain: "d", tol: 0.5 } }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: lp, argv: cmd.split(" "), exit_code: 0 }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd, result: String(result), expected: String(result), log: lp }, milestones: ["m"], alternatives: ["a", "b"], direction } }) + "\n")
}

/** A per-run expectation (the predict-then-test artifact the verdict now requires). */
function addExpectation(p: string, root: string, expected = 1) {
  const lp = join(root, "expect.log")
  writeFileSync(lp, `expected ${expected}`)
  // Predict BEFORE the run: the gate enforces ts(expectation) <= ts(cited run).
  appendFileSync(p, JSON.stringify({ ts: new Date().toISOString(), kind: "expectation", params: { log_path: lp, expected, domain: "test" } }) + "\n")
  appendFileSync(p, JSON.stringify({ ts: new Date().toISOString(), kind: "run", log_path: lp, argv: ["true", "expect"], exit_code: 0 }) + "\n")
}

/** Append a `spec` record (the contract) with a trusted reference under root. */
function addSpec(p: string, root: string, oracle_cmd = "true", tolerances: any = 3) {
  const ref = join(root, "ref.py")
  writeFileSync(ref, "reference")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: ref, argv: ["python", ref], exit_code: 0 }) + "\n")
  // An external anchor (harness-run, machine-read) + the spec's external_reference.
  appendFileSync(p, JSON.stringify({ kind: "anchor", agent: "verifier", values: [1], source: "test", cmd: ["true"] }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "numeric", files: ["src"], reference: ref, oracle_cmd, tolerances, min_effect: 0.1, external_reference: { cmd: ["true"], parse: "(\\d+)", source: "test", tol: 1e6 }, reference_source_exempt: { reason: "t" } } }) + "\n")
  addExpectation(p, root)
  return ref
}

/** The framing is critiqued, the target questioned, and signed off (before the spec). */
function addSignoff(p: string) {
  mkdirSync(dirname(p), { recursive: true })
  appendFileSync(p, JSON.stringify({ kind: "critique", agent: "recon", note: "reviewed the target" }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "question", agent: "research", text: "confirm target?" }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "answer", via: "tool", agent: "research", text: "yes" }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "target_confirmed", agent: "research", note: "user ok" }) + "\n")
}

test("record and verdict append provenance with a tree_hash", async () => {
  const root = mkd(join(tmpdir(), "rh-tools-"))
  const { tools, cfg } = setup(root)
  addSignoff(statePaths(cfg).provPath)
  writeFileSync(join(root, "ref.py"), "reference")
  await tools.record.execute({ kind: "spec", outputs: ["specs/x.md"], params: { task_class: "numeric", files: ["x"], reference: join(root, "ref.py"), oracle_cmd: "true", tolerances: "1", min_effect: 0.01, anchor_exempt: { reason: "t" } } }, c("research"))
  addExpectation(statePaths(cfg).provPath, root)
  appendFileSync(statePaths(cfg).provPath, JSON.stringify({ kind: "run", log_path: join(root, "ref.py"), argv: ["python", join(root, "ref.py")], exit_code: 0 }) + "\n")
  writeFileSync(join(root, "o.log"), "result 0.1")
  writeFileSync(join(root, "n.log"), "result 0.2")
  // produced run logs that the verdict will cite
  appendFileSync(statePaths(cfg).provPath, JSON.stringify({ kind: "run", log_path: join(root, "o.log"), argv: ["true", "o"], exit_code: 0 }) + "\n")
  appendFileSync(statePaths(cfg).provPath, JSON.stringify({ kind: "run", log_path: join(root, "n.log"), argv: ["true", "n"], exit_code: 0 }) + "\n")
  addFrame(statePaths(cfg).provPath, root, "true", 0)
  addControl(statePaths(cfg).provPath, root)
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [0.1, 0.2], logs: [join(root, "o.log"), join(root, "n.log")], reference_results: [0.1, 0.2], reference_logs: refRuns(statePaths(cfg).provPath, root, [0.1, 0.2]) } }, c("implementer"))
  verifierRerun(statePaths(cfg).provPath, root)
  await tools.verdict.execute(
    { pass: true, claim: "supported", oracle_log: join(root, "o.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT, note: "ok" },
    c(),
  )
  const lines = readFileSync(statePaths(cfg).provPath, "utf8").trim().split("\n").map((l) => JSON.parse(l))
  expect(lines.find((l) => l.kind === "spec")?.tree_hash).toBeDefined()
  const v = lines.find((l) => l.kind === "verdict")
  expect(v?.pass).toBe(true)
  expect(v?.tree_hash).toBeDefined()
})

test("a verdict requires a per-run expectation (predict-then-test)", async () => {
  const root = mkd(join(tmpdir(), "rh-expect-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  addSignoff(p)
  writeFileSync(join(root, "ref.py"), "reference")
  await tools.record.execute({ kind: "spec", outputs: ["specs/x.md"], params: { task_class: "numeric", files: ["x"], reference: join(root, "ref.py"), oracle_cmd: "true", tolerances: "1", min_effect: 0.01, anchor_exempt: { reason: "t" } } }, c("research"))
  writeFileSync(join(root, "o.log"), "result 0.1")
  writeFileSync(join(root, "n.log"), "result 0.2")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: join(root, "ref.py"), argv: ["python", join(root, "ref.py")], exit_code: 0 }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: join(root, "o.log"), argv: ["true", "o"], exit_code: 0 }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: join(root, "n.log"), argv: ["true", "n"], exit_code: 0 }) + "\n")
  addFrame(p, root, "true", 0)
  addControl(p, root)
  const oracle = () => tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [0.1, 0.2], logs: [join(root, "o.log"), join(root, "n.log")], reference_results: [0.1, 0.2], reference_logs: refRuns(p, root, [0.1, 0.2]) } }, c("implementer"))
  await oracle()
  verifierRerun(p, root)
  const v = { pass: true, claim: "supported", oracle_log: join(root, "o.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }
  // no expectation yet -> the verdict rejects
  await expect(tools.verdict.execute(v, c())).rejects.toThrow(/expectation/)
  // recording one writes a log (a tree change) -> re-run the oracle, then it resolves
  addExpectation(p, root)
  await oracle()
  verifierRerun(p, root)
  await expect(tools.verdict.execute(v, c())).resolves.toBeDefined()
})

test("an expectation recorded after its run is rejected (predict first)", async () => {
  const root = mkd(join(tmpdir(), "rh-precede-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  addSignoff(p)
  writeFileSync(join(root, "ref.py"), "reference")
  await tools.record.execute({ kind: "spec", outputs: ["specs/x.md"], params: { task_class: "numeric", files: ["x"], reference: join(root, "ref.py"), oracle_cmd: "true", tolerances: "1", min_effect: 0.01, anchor_exempt: { reason: "t" } } }, c("research"))
  writeFileSync(join(root, "o.log"), "result 0.1")
  writeFileSync(join(root, "n.log"), "result 0.2")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: join(root, "ref.py"), argv: ["python", join(root, "ref.py")], exit_code: 0 }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: join(root, "o.log"), argv: ["true", "o"], exit_code: 0 }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: join(root, "n.log"), argv: ["true", "n"], exit_code: 0 }) + "\n")
  addFrame(p, root, "true", 0)
  addControl(p, root)
  // run FIRST, then the expectation citing it -> the prediction post-dates the run
  // (write the log before the oracle so the oracle's tree stays stable)
  const lp = join(root, "post.log")
  writeFileSync(lp, "expected 1")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: lp, argv: ["true", "post"], exit_code: 0 }) + "\n")
  appendFileSync(p, JSON.stringify({ ts: new Date(Date.now() + 5000).toISOString(), kind: "expectation", params: { log_path: lp, expected: 1, domain: "test" } }) + "\n")
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [0.1, 0.2], logs: [join(root, "o.log"), join(root, "n.log")], reference_results: [0.1, 0.2], reference_logs: refRuns(p, root, [0.1, 0.2]) } }, c("implementer"))
  verifierRerun(p, root)
  const v = { pass: true, claim: "supported", oracle_log: join(root, "o.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }
  await expect(tools.verdict.execute(v, c())).rejects.toThrow(/PRECEDE/)
})

test("a reused expectation log_path matches its latest run", async () => {
  const root = mkd(join(tmpdir(), "rh-reuse-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  addSignoff(p)
  writeFileSync(join(root, "ref.py"), "reference")
  await tools.record.execute({ kind: "spec", outputs: ["specs/x.md"], params: { task_class: "numeric", files: ["x"], reference: join(root, "ref.py"), oracle_cmd: "true", tolerances: "1", min_effect: 0.01, anchor_exempt: { reason: "t" } } }, c("research"))
  writeFileSync(join(root, "o.log"), "result 0.1")
  writeFileSync(join(root, "n.log"), "result 0.2")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: join(root, "ref.py"), argv: ["python", join(root, "ref.py")], exit_code: 0 }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: join(root, "o.log"), argv: ["true", "o"], exit_code: 0 }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: join(root, "n.log"), argv: ["true", "n"], exit_code: 0 }) + "\n")
  addFrame(p, root, "true", 0)
  addControl(p, root)
  // the same path used twice: run (early), then the expectation, then a later run.
  const lp = join(root, "reuse.log")
  writeFileSync(lp, "expected 1")
  const t = (ms: number) => new Date(Date.now() + ms).toISOString()
  appendFileSync(p, JSON.stringify({ ts: t(1000), kind: "run", log_path: lp, argv: ["true", "reuse"], exit_code: 0 }) + "\n")
  appendFileSync(p, JSON.stringify({ ts: t(2000), kind: "expectation", params: { log_path: lp, expected: 1, domain: "t" } }) + "\n")
  appendFileSync(p, JSON.stringify({ ts: t(3000), kind: "run", log_path: lp, argv: ["true", "reuse"], exit_code: 0 }) + "\n")
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [0.1, 0.2], logs: [join(root, "o.log"), join(root, "n.log")], reference_results: [0.1, 0.2], reference_logs: refRuns(p, root, [0.1, 0.2]) } }, c("implementer"))
  verifierRerun(p, root)
  const v = { pass: true, claim: "supported", oracle_log: join(root, "o.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }
  await expect(tools.verdict.execute(v, c())).resolves.toBeDefined()
})

test("verdict rejects nc===ol and a non-produced log", async () => {
  const root = mkd(join(tmpdir(), "rh-vj-"))
  const { tools } = setup(root)
  writeFileSync(join(root, "o.log"), "x")
  await expect(
    tools.verdict.execute(
      { pass: true, claim: "supported", oracle_log: join(root, "o.log"), negative_control_log: join(root, "o.log"), cross_check_log: join(root, "cross.log"), attest: ATT },
      c(),
    ),
  ).rejects.toThrow(/differ/)
  writeFileSync(join(root, "control.log"), "FAIL")
  await expect(
    tools.verdict.execute(
      { pass: true, claim: "supported", oracle_log: join(root, "o.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT },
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
  addSignoff(statePaths(cfg).provPath)
  await tools.record.execute({ kind: "spec", agent: "research", params: { task_class: "numeric", files: ["base.py"], reference: join(root, "ref.py"), oracle_cmd: "true", tolerances: "1", min_effect: 0.01, anchor_exempt: { reason: "t" } } }, c("research"))
  addExpectation(statePaths(cfg).provPath, root)
  writeFileSync(join(root, "ref.py"), "reference")
  appendFileSync(statePaths(cfg).provPath, JSON.stringify({ kind: "run", log_path: join(root, "ref.py"), argv: ["python", join(root, "ref.py")], exit_code: 0 }) + "\n")
  writeFileSync(join(root, "base.py"), "2") // in scope
  writeFileSync(join(root, "evil.py"), "1") // out of scope
  g("add -A")
  g("commit -qm y")
  writeFileSync(join(root, "o.log"), "result 0.1")
  writeFileSync(join(root, "n.log"), "result 0.2")
  appendFileSync(statePaths(cfg).provPath, JSON.stringify({ kind: "run", log_path: join(root, "o.log"), argv: ["true", "o"], exit_code: 0 }) + "\n")
  appendFileSync(statePaths(cfg).provPath, JSON.stringify({ kind: "run", log_path: join(root, "n.log"), argv: ["true", "n"], exit_code: 0 }) + "\n")
  addFrame(statePaths(cfg).provPath, root, "true", 0)
  addControl(statePaths(cfg).provPath, root)
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [0.1, 0.2], logs: [join(root, "o.log"), join(root, "n.log")], reference_results: [0.1, 0.2], reference_logs: refRuns(statePaths(cfg).provPath, root, [0.1, 0.2]) } }, c("implementer"))
  verifierRerun(statePaths(cfg).provPath, root)
  await tools.verdict.execute(
    { pass: true, claim: "supported", oracle_log: join(root, "o.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT },
    c(),
  )
  const v = readFileSync(statePaths(cfg).provPath, "utf8").trim().split("\n").map((l) => JSON.parse(l)).find((l) => l.kind === "verdict")
  expect(v.out_of_scope).toContain("evil.py")
  expect(v.out_of_scope).not.toContain("base.py")
  expect(v.out_of_scope).not.toContain("o.log")
})

test("record rejects an ungrounded frame; accepts a grounded one", async () => {
  const root = mkd(join(tmpdir(), "rh-framerec-"))
  const { tools, cfg } = setup(root)
  const base = { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "echo 0", result: "0", expected: "0" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" }
  await expect(tools.record.execute({ kind: "frame", params: base }, c())).rejects.toThrow(/not grounded/)
  await tools.record.execute({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" }, note: "x" }, c("recon"))
  addBaseline(statePaths(cfg).provPath, root, "echo 0", [0, 0])
  const r = await tools.run.execute({ command: "echo", args: ["0"] }, c())
  const log = JSON.parse(String(r.content)).log_path
  appendFileSync(statePaths(cfg).provPath, JSON.stringify({ kind: "expectation", agent: "research", params: { log_path: log, expected: 0, domain: "d", tol: 0.5 } }) + "\n")
  const params = { ...base, baseline: { cmd: "echo 0", result: "0", expected: "0", log } }
  const ok = await tools.record.execute({ kind: "frame", params }, c())
  expect(String(ok.content)).toContain("recorded")
})

test("verdict pass requires an oracle record with >=2 seeds", async () => {
  const root = mkd(join(tmpdir(), "rh-repl-"))
  const { tools, cfg } = setup(root)
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(statePaths(cfg).provPath, root)
  writeFileSync(join(root, "o.log"), "0.1")
  writeFileSync(join(root, "n.log"), "0.2")
  appendFileSync(statePaths(cfg).provPath, JSON.stringify({ kind: "run", log_path: join(root, "o.log"), argv: ["true", "o"], exit_code: 0 }) + "\n")
  appendFileSync(statePaths(cfg).provPath, JSON.stringify({ kind: "run", log_path: join(root, "n.log"), argv: ["true", "n"], exit_code: 0 }) + "\n")
  addFrame(statePaths(cfg).provPath, root, "true", 0)
  addControl(statePaths(cfg).provPath, root)
  const v = { pass: true, claim: "supported", oracle_log: join(root, "o.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }
  await expect(tools.verdict.execute(v, c())).rejects.toThrow(/oracle/)
  // a seed list with no per-seed results is rejected at record time
  await expect(tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2] } }, c("implementer"))).rejects.toThrow(/results/)
  verifierRerun(statePaths(cfg).provPath, root)
  // results with no logs are rejected (the seed runs must be produced)
  await expect(tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [0.1, 0.2] } }, c("implementer"))).rejects.toThrow(/logs/)
  verifierRerun(statePaths(cfg).provPath, root)
  // one seed with a result+log: rejected at record time (the floor is minSeeds)
  await expect(tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1], results: [0.1], logs: [join(root, "o.log")], reference_results: [0.1], reference_logs: refRuns(statePaths(cfg).provPath, root, [0.1]) } }, c("implementer"))).rejects.toThrow(/seed/)
  verifierRerun(statePaths(cfg).provPath, root)
  await expect(tools.verdict.execute(v, c())).rejects.toThrow(/oracle/)
  // a fresh oracle with >=2 distinct seeds, results, and produced logs unblocks the pass
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [0.1, 0.2], logs: [join(root, "o.log"), join(root, "n.log")], reference_results: [0.1, 0.2], reference_logs: refRuns(statePaths(cfg).provPath, root, [0.1, 0.2]) } }, c("implementer"))
  verifierRerun(statePaths(cfg).provPath, root)
  await expect(tools.verdict.execute(v, c())).resolves.toBeDefined()
})

test("oracle replication is executed evidence: distinct produced logs, numeric results in the log", async () => {
  const root = mkd(join(tmpdir(), "rh-oracle-"))
  const { tools, cfg } = setup(root)
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "a.log"), "0.1")
  writeFileSync(join(root, "b.log"), "0.1")
  appendFileSync(statePaths(cfg).provPath, JSON.stringify({ kind: "run", log_path: join(root, "a.log"), argv: ["true", "a"], exit_code: 0 }) + "\n")
  appendFileSync(statePaths(cfg).provPath, JSON.stringify({ kind: "run", log_path: join(root, "b.log"), argv: ["true", "b"], exit_code: 0 }) + "\n")
  const rec = (params: any) => tools.record.execute({ kind: "oracle", params }, c("implementer"))
  verifierRerun(statePaths(cfg).provPath, root)
  // one log cited twice is not two executed seeds
  await expect(rec({ cmd: "true", seeds: [1, 2], results: [0.1, 0.2], logs: [join(root, "a.log"), join(root, "a.log")], reference_results: [0.1, 0.2], reference_logs: refRuns(statePaths(cfg).provPath, root, [0.1, 0.2]) })).rejects.toThrow(/distinct/)
  // non-numeric results
  await expect(rec({ cmd: "true", seeds: [1, 2], results: ["x", "y"], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: ["x", "y"], reference_logs: refRuns(statePaths(cfg).provPath, root, ["x", "y"]) })).rejects.toThrow(/numeric/)
  // a result absent from its log
  await expect(rec({ cmd: "true", seeds: [1, 2], results: [0.1, 0.9], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [0.1, 0.9], reference_logs: refRuns(statePaths(cfg).provPath, root, [0.1, 0.9]) })).rejects.toThrow(/appear/)
  // identical results with no stated tolerance
  await expect(rec({ cmd: "true", seeds: [1, 2], results: [0.1, 0.1], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [0.1, 0.1], reference_logs: refRuns(statePaths(cfg).provPath, root, [0.1, 0.1]) })).rejects.toThrow(/tolerance/)
  // identical results + a stated tolerance is fine
  await expect(rec({ cmd: "true", seeds: [1, 2], results: [0.1, 0.1], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [0.1, 0.1], reference_logs: refRuns(statePaths(cfg).provPath, root, [0.1, 0.1]), tolerance: 0.01 })).resolves.toBeDefined()
  // a tolerance far larger than the data is rejected
  await expect(rec({ cmd: "true", seeds: [1, 2], results: [0.1, 0.1], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [0.1, 0.1], reference_logs: refRuns(statePaths(cfg).provPath, root, [0.1, 0.1]), tolerance: 1e9 })).rejects.toThrow(/vacuous|larger/)
})

test("verdict pass requires the effect to beat the spread (or reproduce within tolerance)", async () => {
  const root = mkd(join(tmpdir(), "rh-spread-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "1.05")
  writeFileSync(join(root, "b.log"), "0.95")
  writeFileSync(join(root, "o.log"), "x")
  writeFileSync(join(root, "n.log"), "y")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b", "o", "n"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  const v = { pass: true, claim: "supported", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }
  // mean 1.0, spread 0.1, baseline 1.0 -> effect 0 is within the spread
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [1.05, 0.95], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [1.05, 0.95], reference_logs: refRuns(statePaths(cfg).provPath, root, [1.05, 0.95]) } }, c("implementer"))
  verifierRerun(p, root)
  await expect(tools.verdict.execute(v, c())).rejects.toThrow(/support|noise/)
})

test("the effect is directional when the frame states params.direction", async () => {
  const root = mkd(join(tmpdir(), "rh-dir-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "0.5")
  writeFileSync(join(root, "b.log"), "0.6")
  writeFileSync(join(root, "o.log"), "x")
  writeFileSync(join(root, "n.log"), "y")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b", "o", "n"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  const v = { pass: true, claim: "supported", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }
  // mean 0.55 vs baseline 1.0, spread 0.1: |diff| 0.45 > spread but it is LOWER, want higher
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [0.5, 0.6], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [0.5, 0.6], reference_logs: refRuns(statePaths(cfg).provPath, root, [0.5, 0.6]) } }, c("implementer"))
  verifierRerun(p, root)
  await expect(tools.verdict.execute(v, c())).rejects.toThrow(/higher|spread/)
})

test("attempt budget bounds the undetermined→replicate loop", async () => {
  const root = mkd(join(tmpdir(), "rh-budget-"))
  const { tools, cfg } = setup(root, { maxAttempts: 2 })
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "o.log"), "x")
  writeFileSync(join(root, "n.log"), "y")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  w({ kind: "run", log_path: join(root, "o.log") })
  w({ kind: "run", log_path: join(root, "n.log") })
  addControl(p, root)
  // A candidate whose mean equals the baseline but whose spread reaches min_effect
  // makes every verdict `undetermined` — the replicate loop the budget bounds.
  const results = [0.8, 1.0, 1.2]
  const und = (i: number) => ({ pass: true, claim: "undetermined", oracle_log: join(root, `s${i}a.log`), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT, seeds_needed: 20 })
  const oracle = async (i: number) => {
    const logs = ["a", "b", "c"].map((x, j) => {
      const lp = join(root, `s${i}${x}.log`)
      writeFileSync(lp, `result ${results[j]}`)
      w({ kind: "run", log_path: lp, argv: ["true", `s${i}${x}`], exit_code: 0 })
      return lp
    })
    await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [i, i + 10, i + 20], results, logs, reference_results: results, reference_logs: refRuns(statePaths(cfg).provPath, root, results), tolerance: 0.5 } }, c("implementer"))
  verifierRerun(p, root)
  }
  // two undetermined verdicts are allowed; the third exceeds max_attempts=2
  await oracle(0)
  await tools.verdict.execute(und(0), c())
  await oracle(1)
  await tools.verdict.execute(und(1), c())
  await oracle(2)
  await expect(tools.verdict.execute(und(2), c())).rejects.toThrow(/budget/)
})

test("after an undetermined verdict, a new frame may reuse the lit/run (record uses lastDone)", async () => {
  const root = mkd(join(tmpdir(), "rh-inconframe-"))
  const { tools, cfg } = setup(root)
  await tools.record.execute({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } }, c("recon"))
  addBaseline(statePaths(cfg).provPath, root, "echo 0", [0, 0])
  const r = await tools.run.execute({ command: "echo", args: ["0"] }, c())
  const log = JSON.parse(String(r.content)).log_path
  appendFileSync(statePaths(cfg).provPath, JSON.stringify({ kind: "expectation", agent: "research", params: { log_path: log, expected: 0, domain: "d", tol: 0.5 } }) + "\n")
  const frame = { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "echo 0", result: "0", expected: "0", log }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" }
  await tools.record.execute({ kind: "frame", params: frame }, c())
  appendFileSync(statePaths(cfg).provPath, JSON.stringify({ kind: "verdict", pass: true, claim: "undetermined", agent: "verifier" }) + "\n")
  await expect(tools.record.execute({ kind: "frame", params: frame }, c())).resolves.toBeDefined()
})

test("the effect is two-sided: a noisy baseline widens the noise", async () => {
  const root = mkd(join(tmpdir(), "rh-twoside-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  writeFileSync(join(root, "f.log"), "1.2")
  writeFileSync(join(root, "a.log"), "1.15")
  writeFileSync(join(root, "b.log"), "1.25")
  writeFileSync(join(root, "o.log"), "x")
  writeFileSync(join(root, "n.log"), "y")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.4]) // baseline mean 1.2, spread 0.4
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.2", expected: "1.2", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b", "o", "n"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  const v = { pass: true, claim: "supported", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }
  // candidate mean 1.2 spread 0.1; baseline mean 1.2 spread 0.4 -> diff 0 < 0.5 noise
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [1.15, 1.25], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [1.15, 1.25], reference_logs: refRuns(statePaths(cfg).provPath, root, [1.15, 1.25]) } }, c("implementer"))
  verifierRerun(p, root)
  await expect(tools.verdict.execute(v, c())).rejects.toThrow(/spread|noise|effect/)
})

test("a refuted claim is reachable when the candidate goes the wrong way", async () => {
  const root = mkd(join(tmpdir(), "rh-refutec-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "0.5")
  writeFileSync(join(root, "b.log"), "0.6")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  // mean 0.55 vs 1.0, noise 0.1 -> opposite beyond noise -> refuted is honest
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [0.5, 0.6], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [0.5, 0.6], reference_logs: refRuns(statePaths(cfg).provPath, root, [0.5, 0.6]) } }, c("implementer"))
  verifierRerun(p, root)
  await expect(
    tools.verdict.execute({ pass: true, claim: "refuted", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c()),
  ).resolves.toBeDefined()
})

test("oracle_log must be one of the fresh oracle's own seed logs", async () => {
  const root = mkd(join(tmpdir(), "rh-ownlog-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  writeFileSync(join(root, "extra.log"), "9.9")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b", "extra"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(statePaths(cfg).provPath, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  await expect(
    tools.verdict.execute({ pass: true, claim: "supported", oracle_log: join(root, "extra.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c()),
  ).rejects.toThrow(/own params\.logs/)
})

test("the negative control must be a run that actually failed", async () => {
  const root = mkd(join(tmpdir(), "rh-ncfail-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  writeFileSync(join(root, "control.log"), "OK") // no FAIL marker
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  w({ kind: "run", log_path: join(root, "control.log"), argv: ["true"], exit_code: 0 })
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(statePaths(cfg).provPath, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  await expect(
    tools.verdict.execute({ pass: true, claim: "supported", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c()),
  ).rejects.toThrow(/FAILED/)
})

test("a stale oracle (code changed after it ran) is rejected", async () => {
  const root = mkd(join(tmpdir(), "rh-stale-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(statePaths(cfg).provPath, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  writeFileSync(join(root, "f.log"), "1.0 changed") // an EXISTING file changes after the oracle ran
  await expect(
    tools.verdict.execute({ pass: true, claim: "supported", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c()),
  ).rejects.toThrow(/stale/)
})

test("adding a NEW file does not make the oracle stale (containment)", async () => {
  const root = mkd(join(tmpdir(), "rh-add-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(statePaths(cfg).provPath, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  writeFileSync(join(root, "new_test.py"), "a new untracked script") // ADD a file — must not invalidate
  await expect(
    tools.verdict.execute({ pass: true, claim: "supported", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c()),
  ).resolves.toBeDefined()
})

test("the cross-check must come from a different role than the oracle author", async () => {
  const root = mkd(join(tmpdir(), "rh-ccrole-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root, "implementer") // cross-check authored by the same role as the oracle
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(statePaths(cfg).provPath, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  await expect(
    tools.verdict.execute({ pass: true, claim: "supported", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c()),
  ).rejects.toThrow(/different.*role/)
})

test("record({kind:'verdict'}) clears the same gate (no bypass)", async () => {
  const root = mkd(join(tmpdir(), "rh-recverdict-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  await expect(tools.record.execute({ kind: "verdict", params: { pass: true, claim: "supported" } }, c())).rejects.toThrow(/oracle_log/)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(statePaths(cfg).provPath, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  await expect(
    tools.record.execute({ kind: "verdict", params: { pass: true, claim: "supported", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT } }, c()),
  ).resolves.toBeDefined()
})

test("tolerance cannot make a wrong-direction result 'supported'", async () => {
  const root = mkd(join(tmpdir(), "rh-tolopp-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "0.5")
  writeFileSync(join(root, "b.log"), "0.6")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  // mean 0.55 vs 1.0, noise 0.1, tolerance 0.6: reproduce, but it is opposite -> not supported
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [0.5, 0.6], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [0.5, 0.6], reference_logs: refRuns(statePaths(cfg).provPath, root, [0.5, 0.6]), tolerance: 0.6 } }, c("implementer"))
  verifierRerun(p, root)
  const v = (claim: string) => ({ pass: true, claim, oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT })
  await expect(tools.verdict.execute(v("supported"), c())).rejects.toThrow(/support/)
  await expect(tools.verdict.execute(v("refuted"), c())).resolves.toBeDefined()
})

test("a control with no exit code and no FAIL marker is not a failing control", async () => {
  const root = mkd(join(tmpdir(), "rh-ncexit-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  writeFileSync(join(root, "control.log"), "OK")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  w({ kind: "run", log_path: join(root, "control.log") }) // no exit_code, no FAIL marker
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(statePaths(cfg).provPath, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  await expect(
    tools.verdict.execute({ pass: true, claim: "supported", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c()),
  ).rejects.toThrow(/FAILED/)
})

test("oracle seed logs must be produced by the oracle's cmd", async () => {
  const root = mkd(join(tmpdir(), "rh-ocmd-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "a.log"), "1.0")
  writeFileSync(join(root, "b.log"), "2.0")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: join(root, "a.log"), argv: ["true", "a"], exit_code: 0 }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: join(root, "b.log"), argv: ["true", "b"], exit_code: 0 }) + "\n")
  await expect(
    tools.record.execute({ kind: "oracle", params: { cmd: "python x.py", seeds: [1, 2], results: [1.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [1.0, 2.0], reference_logs: refRuns(statePaths(cfg).provPath, root, [1.0, 2.0]) } }, c("implementer")),
  verifierRerun(p, root)
  ).rejects.toThrow(/produced by/)
})

test("identical results need distinct seed invocations", async () => {
  const root = mkd(join(tmpdir(), "rh-sameargv-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "a.log"), "1.0")
  writeFileSync(join(root, "b.log"), "1.0")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: join(root, "a.log"), argv: ["true"], exit_code: 0 }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: join(root, "b.log"), argv: ["true"], exit_code: 0 }) + "\n")
  await expect(
    tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [1.0, 1.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [1.0, 1.0], reference_logs: refRuns(statePaths(cfg).provPath, root, [1.0, 1.0]), tolerance: 0.01 } }, c("implementer")),
  verifierRerun(p, root)
  ).rejects.toThrow(/distinct invocations/)
})

test("a concluding verdict needs a grounded frame", async () => {
  const root = mkd(join(tmpdir(), "rh-noframe-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "run", log_path: join(root, "a.log"), argv: ["true", "a"], exit_code: 0 })
  w({ kind: "run", log_path: join(root, "b.log"), argv: ["true", "b"], exit_code: 0 })
  addControl(p, root)
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(statePaths(cfg).provPath, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  await expect(
    tools.verdict.execute({ pass: true, claim: "supported", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c()),
  ).rejects.toThrow(/frame/)
})

test("a null result is reproduced, not refuted", async () => {
  const root = mkd(join(tmpdir(), "rh-null-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "0.98")
  writeFileSync(join(root, "b.log"), "1.02")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  w({ kind: "run", log_path: join(root, "a.log"), argv: ["true", "a"], exit_code: 0 })
  w({ kind: "run", log_path: join(root, "b.log"), argv: ["true", "b"], exit_code: 0 })
  addControl(p, root)
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [0.98, 1.02], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [0.98, 1.02], reference_logs: refRuns(statePaths(cfg).provPath, root, [0.98, 1.02]) } }, c("implementer"))
  verifierRerun(p, root)
  const v = (claim: string) => ({ pass: true, claim, oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT })
  await expect(tools.verdict.execute(v("refuted"), c())).rejects.toThrow(/support/)
  await expect(tools.verdict.execute(v("reproduced"), c())).resolves.toBeDefined()
})

test("a spec must carry its contract fields", async () => {
  const root = mkd(join(tmpdir(), "rh-specval-"))
  const { tools, cfg } = setup(root)
  await expect(tools.record.execute({ kind: "spec" }, c("research"))).rejects.toThrow(/spec must carry/)
  addSignoff(statePaths(cfg).provPath)
  await expect(
    tools.record.execute({ kind: "spec", params: { task_class: "numeric", files: ["x"], reference: "r", oracle_cmd: "true", tolerances: "1e-3", min_effect: 0.01, anchor_exempt: { reason: "t" } } }, c("research")),
  ).resolves.toBeDefined()
})

test("cmd must be the program (prefix), not a bare argument token", async () => {
  const root = mkd(join(tmpdir(), "rh-prefix-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "3.0")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: join(root, "a.log"), argv: ["echo", "2.0"], exit_code: 0 }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: join(root, "b.log"), argv: ["echo", "3.0"], exit_code: 0 }) + "\n")
  await expect(
    tools.record.execute({ kind: "oracle", params: { cmd: "2.0", seeds: [1, 2], results: [2.0, 3.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 3.0], reference_logs: refRuns(statePaths(cfg).provPath, root, [2.0, 3.0]) } }, c("implementer")),
  verifierRerun(p, root)
  ).rejects.toThrow(/produced by/)
  await expect(
    tools.record.execute({ kind: "oracle", params: { cmd: "echo", seeds: [1, 2], results: [2.0, 3.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 3.0], reference_logs: refRuns(statePaths(cfg).provPath, root, [2.0, 3.0]) } }, c("implementer")),
  verifierRerun(p, root)
  ).resolves.toBeDefined()
})

test("the oracle cmd must match the spec's oracle_cmd", async () => {
  const root = mkd(join(tmpdir(), "rh-speccmd-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  w({ kind: "run", log_path: join(root, "a.log"), argv: ["true", "a"], exit_code: 0 })
  w({ kind: "run", log_path: join(root, "b.log"), argv: ["true", "b"], exit_code: 0 })
  addControl(p, root)
  w({ kind: "spec", params: { task_class: "numeric", files: ["x"], reference: "r", oracle_cmd: "python run.py", tolerances: "1e-3", min_effect: 0.01, anchor_exempt: { reason: "t" } } })
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(statePaths(cfg).provPath, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  await expect(
    tools.verdict.execute({ pass: true, claim: "supported", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c()),
  ).rejects.toThrow(/oracle_cmd/)
})

test("a concluding verdict needs a spec record, and the oracle must cite its reference and bound", async () => {
  const mk = (name: string) => {
    const root = mkd(join(tmpdir(), name))
    const { tools, cfg } = setup(root)
    const p = statePaths(cfg).provPath
    mkdirSync(join(root, ".research", "prov"), { recursive: true })
    writeFileSync(join(root, "f.log"), "1.0")
    writeFileSync(join(root, "a.log"), "2.0")
    writeFileSync(join(root, "b.log"), "2.0")
    const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
    w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
    addBaseline(p, root, "true", [1.0, 1.0])
    w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
    w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
    for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
    addControl(p, root)
    return { root, tools, p, w }
  }
  const v = (root: string, ref: string, tol?: number) => ({
    pass: true,
    claim: "supported",
    oracle_log: join(root, "a.log"),
    negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT,
    ...(ref ? {} : {}),
  })
  void v
  // no spec record
  {
    const { root, tools, p } = mk("rh-nospec-")
    await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
    await expect(tools.verdict.execute({ pass: true, claim: "supported", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c())).rejects.toThrow(/spec/)
  }
  // reference must be the spec's
  {
    const { root, tools, p } = mk("rh-refmis-")
    addSpec(p, root)
    writeFileSync(join(root, "other.py"), "other")
    await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "other.py"), seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0], join(root, "other.py")), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
    await expect(tools.verdict.execute({ pass: true, claim: "supported", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c())).rejects.toThrow(/reference/)
  }
  // tolerance must not exceed the spec's
  {
    const { root, tools, p } = mk("rh-tolover-")
    addSpec(p, root, "true", 0.01)
    await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.5 } }, c("implementer"))
  verifierRerun(p, root)
    await expect(tools.verdict.execute({ pass: true, claim: "supported", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c())).rejects.toThrow(/tolerances/)
  }
})

test("spec tolerances may be an object but must be numeric", async () => {
  const root = mkd(join(tmpdir(), "rh-tolobj-"))
  const { tools, cfg } = setup(root)
  const spec = (tolerances: any) => tools.record.execute({ kind: "spec", params: { task_class: "numeric", files: ["x"], reference: "r", oracle_cmd: "true", tolerances, min_effect: 0.01, anchor_exempt: { reason: "t" } } }, c("research"))
  addSignoff(statePaths(cfg).provPath)
  await expect(spec("loose")).rejects.toThrow(/tolerances/)
  await expect(spec({ rel: 0.5 })).resolves.toBeDefined()
})

test("a verdict needs an independent cross-check on a different command", async () => {
  const mk = (name: string) => {
    const root = mkd(join(tmpdir(), name))
    const { tools, cfg } = setup(root)
    const p = statePaths(cfg).provPath
    mkdirSync(join(root, ".research", "prov"), { recursive: true })
    addSpec(p, root)
    writeFileSync(join(root, "f.log"), "1.0")
    writeFileSync(join(root, "a.log"), "2.0")
    writeFileSync(join(root, "b.log"), "2.0")
    const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
    w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
    addBaseline(p, root, "true", [1.0, 1.0])
    w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
    w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
    for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
    addControl(p, root)
    return { root, tools, p, w }
  }
  const base = (root: string) => ({ pass: true, claim: "supported", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT })
  const oracle = (root: string, p: string) => ({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.01 } })
  // missing cross log
  {
    const { root, tools, p } = mk("rh-nocross-")
    await tools.record.execute(oracle(root, p), c("implementer"))
    verifierRerun(p, root)
    await expect(tools.verdict.execute({ ...base(root), cross_check_log: join(root, "nope.log") }, c())).rejects.toThrow(/cross_check_log/)
  }
  // a cross-check that runs the same command as the oracle
  {
    const { root, tools, p, w } = mk("rh-samecross-")
    writeFileSync(join(root, "cross2.log"), "x")
    w({ kind: "run", log_path: join(root, "cross2.log"), argv: ["true", "x"], exit_code: 0 })
    await tools.record.execute(oracle(root, p), c("implementer"))
    verifierRerun(p, root)
    await expect(tools.verdict.execute({ ...base(root), cross_check_log: join(root, "cross2.log") }, c())).rejects.toThrow(/different.*command/)
  }
  // a distinct cross-check command passes
  {
    const { root, tools, p } = mk("rh-goodcross-")
    await tools.record.execute(oracle(root, p), c("implementer"))
    verifierRerun(p, root)
    await expect(tools.verdict.execute(base(root), c())).resolves.toBeDefined()
  }
})

test("the cross-check must confirm the oracle's result", async () => {
  const root = mkd(join(tmpdir(), "rh-crossconfirm-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root, "true", 1)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  writeFileSync(join(root, "cross.log"), "cross 9.9") // off by 7.9, far beyond tolerance 1
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(statePaths(cfg).provPath, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  await expect(
    tools.verdict.execute({ pass: true, claim: "supported", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c()),
  ).rejects.toThrow(/confirm/)
})

test("the reference must be executed, not merely cited", async () => {
  const root = mkd(join(tmpdir(), "rh-refexec-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "ref.py"), "reference")
  appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "numeric", files: ["src"], reference: join(root, "ref.py"), oracle_cmd: "true", tolerances: 1, min_effect: 0.01, anchor_exempt: { reason: "t" } } }) + "\n")
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  // the reference run's argv names other.py, so no run executes the cited reference
  await expect(
    tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0], join(root, "other.py")), tolerance: 0.01 } }, c("implementer")),
  verifierRerun(p, root)
  ).rejects.toThrow(/reference/)
})

test("the cross-check must be produced by a run record", async () => {
  const root = mkd(join(tmpdir(), "rh-cckind-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  writeFileSync(join(root, "control.log"), "FAIL")
  writeFileSync(join(root, "cross.log"), "cross 2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  w({ kind: "run", log_path: join(root, "control.log"), argv: ["true"], exit_code: 1 })
  w({ kind: "note", log_path: join(root, "cross.log") }) // NOT a run record
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(statePaths(cfg).provPath, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  await expect(
    tools.verdict.execute({ pass: true, claim: "supported", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c()),
  ).rejects.toThrow(/run\/run_tests/)
})

test("a brief must restate the task and success criterion", async () => {
  const root = mkd(join(tmpdir(), "rh-brief-"))
  const { tools } = setup(root)
  await expect(tools.record.execute({ kind: "brief", params: { raw: "x" } }, c())).rejects.toThrow(/brief/)
  await expect(tools.record.execute({ kind: "brief", params: { raw: "x", interpretation: "i", success_criterion: "s" } }, c())).resolves.toBeDefined()
})

test("a verdict must be recorded by the verifier", async () => {
  const root = mkd(join(tmpdir(), "rh-vauth-"))
  const { tools } = setup(root)
  writeFileSync(join(root, "o.log"), "x")
  const v = { pass: true, claim: "supported", oracle_log: join(root, "o.log"), negative_control_log: join(root, "o.log"), cross_check_log: join(root, "o.log") }
  await expect(tools.verdict.execute(v, c("research"))).rejects.toThrow(/verifier/)
})

test("record(answer) is the headless escape — an `assumed` reply; a question is still the tool's", async () => {
  const root = mkd(join(tmpdir(), "rh-qrec-"))
  const { tools, cfg } = setup(root)
  await expect(tools.record.execute({ kind: "question" }, c())).rejects.toThrow(/question tool/)
  await expect(tools.record.execute({ kind: "answer", params: {} }, c())).rejects.toThrow(/text/)
  await tools.record.execute({ kind: "answer", params: { text: "assume faster", assumed: true, reason: "headless" } }, c())
  const recs = readFileSync(statePaths(cfg).provPath, "utf8").trim().split("\n").map((l) => JSON.parse(l))
  const ans = recs.find((r) => r.kind === "answer")
  expect(ans?.via).toBe("assumed")
  expect(String(ans?.text)).toContain("faster")
})

test("the negative control must run the oracle command", async () => {
  const root = mkd(join(tmpdir(), "rh-nccmd-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  writeFileSync(join(root, "control.log"), "FAIL")
  writeFileSync(join(root, "cross.log"), "cross 2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  w({ kind: "run", log_path: join(root, "control.log"), argv: ["false"], exit_code: 1 }) // wrong command
  w({ kind: "run", log_path: join(root, "cross.log"), argv: ["cross.py"], exit_code: 0 })
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(statePaths(cfg).provPath, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  await expect(
    tools.verdict.execute({ pass: true, claim: "supported", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c()),
  ).rejects.toThrow(/negative control/)
})

test("log reads a captured file", async () => {  const root = mkd(join(tmpdir(), "rh-log-"))
  const { tools, cfg } = setup(root)
  await tools.record.execute({ kind: "note", note: "hello" }, c())
  const out = await tools.log.execute({ path: statePaths(cfg).provPath, grep: "hello" })
  expect(String(out.content)).toContain("hello")
})

test("the anchor tool machine-reads the external program's stdout", async () => {
  const root = mkd(join(tmpdir(), "rh-anchortool-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSignoff(p)
  await tools.record.execute(
    { kind: "spec", params: { task_class: "numeric", files: ["x"], reference: "r", oracle_cmd: "true", tolerances: 1, min_effect: 1e-9, external_reference: { cmd: ["expr", "2", "*", "3"], parse: "(\\d+)", source: "t", tol: 0.1 }, reference_source_exempt: { reason: "t" } } },
    c("research"),
  )
  const out = await tools.anchor.execute({}, c("verifier"))
  expect(JSON.parse(String(out.content)).values).toEqual([6])
  const recs = readFileSync(p, "utf8").trim().split("\n").map((l) => JSON.parse(l))
  expect(recs.some((r) => r.kind === "anchor" && r.values?.[0] === 6)).toBe(true)
})

test("parity match requires the candidate to match the external anchor", async () => {
  const root = mkd(join(tmpdir(), "rh-parity-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSignoff(p)
  const ref = join(root, "ref.py")
  writeFileSync(ref, "r")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: ref, argv: ["python", ref], exit_code: 0 }) + "\n")
  // an anchor far from the candidate (100 vs 2), with a tight tol
  appendFileSync(p, JSON.stringify({ kind: "anchor", values: [100], source: "t", cmd: ["true"] }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "numeric", files: ["src"], reference: ref, oracle_cmd: "true", tolerances: 3, min_effect: 1e-9, external_reference: { cmd: ["true"], parse: "(\\d+)", source: "t", tol: 0.5 }, reference_source_exempt: { reason: "t" } } }) + "\n")
  addExpectation(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: ref, seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(statePaths(cfg).provPath, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  await expect(
    tools.verdict.execute({ pass: true, claim: "supported", parity: "match", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c()),
  ).rejects.toThrow(/match|disagree/)
})

test("record({kind:'anchor'}) is validated (values + a produced log from the spec program)", async () => {
  const root = mkd(join(tmpdir(), "rh-anchorrec-"))
  const { tools, cfg } = setup(root)
  addSignoff(statePaths(cfg).provPath)
  await tools.record.execute({ kind: "spec", params: { task_class: "numeric", files: ["x"], reference: "r", oracle_cmd: "true", tolerances: 1, min_effect: 1e-9, external_reference: { cmd: ["expr", "1", "+", "1"], parse: "(\\d+)", source: "t", tol: 1 }, reference_source_exempt: { reason: "t" } } }, c("research"))
  await expect(tools.record.execute({ kind: "anchor", params: { values: [1] } }, c("verifier"))).rejects.toThrow(/log_path/)
  const r = await tools.run.execute({ command: "expr", args: ["1", "+", "1"] }, c())
  const lp = JSON.parse(String(r.content)).log_path
  await expect(tools.record.execute({ kind: "anchor", params: { values: [2], log_path: lp } }, c("verifier"))).resolves.toBeDefined()
  await expect(tools.record.execute({ kind: "anchor", params: { values: [9], log_path: lp } }, c("verifier"))).rejects.toThrow(/measured|appear/)
  const r2 = await tools.run.execute({ command: "true", args: [] }, c())
  const lp2 = JSON.parse(String(r2.content)).log_path
  await expect(tools.record.execute({ kind: "anchor", params: { values: [2], log_path: lp2 } }, c("verifier"))).rejects.toThrow(/external_reference/)
})

test("the anchor tool flags a program created after the spec (name-before-create)", async () => {
  const root = mkd(join(tmpdir(), "rh-anchorlate-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSignoff(p)
  const ext = join(tmpdir(), `rh-ext-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
  // the spec names an external executable that does not exist yet
  await tools.record.execute({ kind: "spec", params: { task_class: "numeric", files: ["x"], reference: "r", oracle_cmd: "true", tolerances: 1, min_effect: 1e-9, external_reference: { cmd: [ext], parse: "(\\d+)", source: "t", tol: 1 }, reference_source_exempt: { reason: "t" } } }, c("research"))
  writeFileSync(ext, "#!/bin/sh\necho 5\n")
  chmodSync(ext, 0o755)
  await expect(tools.anchor.execute({}, c("verifier"))).rejects.toThrow(/shim/)
})

test("a repo-shim anchor cmd is rejected (use a pre-existing program)", async () => {
  const root = mkd(join(tmpdir(), "rh-shim-"))
  const { tools, cfg } = setup(root)
  writeFileSync(join(root, "anchor.py"), "x")
  addSignoff(statePaths(cfg).provPath)
  const spec = (cmd: string[]) => tools.record.execute({ kind: "spec", params: { task_class: "numeric", files: ["x"], reference: "r", oracle_cmd: "true", tolerances: 1, min_effect: 1e-9, external_reference: { cmd, parse: "(\\d+)", source: "t", tol: 1 }, reference_source_exempt: { reason: "t" } } }, c("research"))
  await expect(spec(["python", "anchor.py"])).rejects.toThrow(/shim/)
  await expect(spec(["python", "-c", "import candidate; print(1)"])).rejects.toThrow(/shim/)
  await expect(spec(["perl", "-e", "print 3"])).rejects.toThrow(/shim/)
  await expect(spec(["expr", "1", "+", "1"])).resolves.toBeDefined()
})

test("a spec with an anchor needs reference_source (or an exemption)", async () => {
  const root = mkd(join(tmpdir(), "rh-refsrc-"))
  const { tools, cfg } = setup(root)
  addSignoff(statePaths(cfg).provPath)
  const p = (extra: any) => tools.record.execute({ kind: "spec", params: { task_class: "numeric", files: ["x"], reference: "r", oracle_cmd: "true", tolerances: 1, min_effect: 1e-9, external_reference: { cmd: ["expr", "1", "+", "1"], parse: "(\\d+)", source: "t", tol: 1 }, ...extra } }, c("research"))
  await expect(p({})).rejects.toThrow(/reference_source/)
  await expect(p({ reference_source_exempt: { reason: "t" } })).resolves.toBeDefined()
  await expect(p({ reference_source: { cmd: ["expr", "1", "+", "1"], parse: "(\\d+)", source: "t", tol: 1 } })).resolves.toBeDefined()
})

test("the reference_source anchor validates the reference against the paper", async () => {
  const root = mkd(join(tmpdir(), "rh-refsrc2-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  const ref = join(root, "ref.py")
  writeFileSync(ref, "r")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: ref, argv: ["python", ref], exit_code: 0 }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "numeric", files: ["src"], reference: ref, oracle_cmd: "true", tolerances: 1, min_effect: 0.1, external_reference: { cmd: ["expr", "6", "-", "1"], parse: "(\\d+)", source: "t", tol: 1 }, reference_source: { cmd: ["expr", "2", "+", "3"], parse: "(\\d+)", source: "paper", tol: 0.5 } } }) + "\n")
  addExpectation(p, root)
  // the external anchor, by a non-oracle role
  await tools.anchor.execute({}, c("research"))
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "5.0")
  writeFileSync(join(root, "b.log"), "5.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  writeFileSync(join(root, "cross.log"), "cross 5.0")
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: ref, seeds: [1, 2], results: [5.0, 5.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [5.0, 5.0], reference_logs: refRuns(p, root, [5.0, 5.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  const v = { pass: true, claim: "supported", parity: "match", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }
  // the reference_source program has not been run yet -> the verdict requires it
  await expect(tools.verdict.execute(v, c())).rejects.toThrow(/reference_source/)
  // run it (the paper value 5 matches the reference 5 within tol) -> the verdict passes
  await tools.anchor.execute({ which: "reference_source" }, c("research"))
  await expect(tools.verdict.execute(v, c())).resolves.toBeDefined()
})

test("a reference that imports the candidate is flagged, unless declared independent", async () => {
  const mk = async (independent?: boolean) => {
    const root = mkd(join(tmpdir(), "rh-refimport-"))
    const { tools, cfg } = setup(root)
    const p = statePaths(cfg).provPath
    mkdirSync(join(root, ".research", "prov"), { recursive: true })
    addSignoff(p)
    const ref = join(root, "ref.py")
    writeFileSync(ref, "from candidate import f\n")
    writeFileSync(join(root, "candidate.py"), "def f():\n    return 1\n")
    appendFileSync(p, JSON.stringify({ kind: "run", log_path: ref, argv: ["python", ref], exit_code: 0 }) + "\n")
    appendFileSync(p, JSON.stringify({ kind: "anchor", values: [1], source: "t", cmd: ["true"] }) + "\n")
    appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "numeric", files: ["candidate.py"], reference: ref, oracle_cmd: "true", tolerances: 3, min_effect: 1e-9, external_reference: { cmd: ["true"], parse: "(\\d+)", source: "t", tol: 1e6 }, reference_source_exempt: { reason: "t" }, ...(independent ? { reference_independent: true } : {}) } }) + "\n")
    addExpectation(p, root)
    writeFileSync(join(root, "f.log"), "1.0")
    writeFileSync(join(root, "a.log"), "2.0")
    writeFileSync(join(root, "b.log"), "2.0")
    const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
    w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
    addBaseline(p, root, "true", [1.0, 1.0])
    w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
    w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
    for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
    addControl(p, root)
    await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: ref, seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
    return { tools, root }
  }
  const v = (root: string) => ({ pass: true, claim: "supported", parity: "match", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT })
  // the verifier reads the reference and vetoes it (attest false) -> reject
  const flagged = await mk()
  await expect(flagged.tools.verdict.execute({ ...v(flagged.root), attest: { control_valid: true, anchor_external: true, log_confirms: true } }, c())).rejects.toThrow(/import|mention/)
  // the verifier reads it and clears the heuristic (attest true) -> the override
  const attested = await mk()
  await expect(attested.tools.verdict.execute(v(attested.root), c())).resolves.toBeDefined()
  // `research` declaring it also clears the heuristic
  const declared = await mk(true)
  await expect(declared.tools.verdict.execute(v(declared.root), c())).resolves.toBeDefined()
})

test("a declared held-out prediction is required and must be produced", async () => {
  const root = mkd(join(tmpdir(), "rh-pred-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSignoff(p)
  const ref = join(root, "ref.py")
  writeFileSync(ref, "reference")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: ref, argv: ["python", ref], exit_code: 0 }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "anchor", values: [1], source: "t", cmd: ["true"] }) + "\n")
  writeFileSync(join(root, "cal.csv"), "cal\n")
  writeFileSync(join(root, "test.csv"), "9.9\n")
  appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "numeric", files: ["src"], reference: ref, oracle_cmd: "true", tolerances: 3, min_effect: 1e-9, external_reference: { cmd: ["true"], parse: "(\\d+)", source: "t", tol: 1e6 }, reference_source_exempt: { reason: "t" }, prediction: { coordinate: "high-x", fit_coordinate: "low-x", truth: 9.9, tol: 0.1 }, held_out: { calibration: "cal.csv", test: "test.csv", header: false } } }) + "\n")
  addExpectation(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: ref, seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  const v = { pass: true, claim: "supported", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }
  await expect(tools.verdict.execute(v, c())).rejects.toThrow(/prediction/)
  const r = await tools.run.execute({ command: "echo", args: ["test.csv", "predicted", "a=1", "9.9"] }, c())
  const plp = JSON.parse(String(r.content)).log_path
  const rf = await tools.run.execute({ command: "echo", args: ["cal.csv", "fit", "a=1"] }, c())
  const flp = JSON.parse(String(rf.content)).log_path
  const rt = await tools.run.execute({ command: "awk", args: ["{print}", "test.csv"] }, c())
  const tlp = JSON.parse(String(rt.content)).log_path
  void tlp
  w({ kind: "fit", params: { coordinate: "low-x", params: { a: 1 }, log_path: flp } })
  w({ kind: "prediction", params: { value: 9.9, log_path: plp, frozen: { a: 1 } } })
  await expect(tools.verdict.execute(v, c())).resolves.toBeDefined()
})

test("the oracle must record the trusted reference executed per seed", async () => {
  const root = mkd(join(tmpdir(), "rh-refreq-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "a.log"), "1.0")
  writeFileSync(join(root, "b.log"), "2.0")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: join(root, "a.log"), argv: ["true", "a"], exit_code: 0 }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: join(root, "b.log"), argv: ["true", "b"], exit_code: 0 }) + "\n")
  await expect(
    tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [1.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")] } }, c("implementer")),
  verifierRerun(p, root)
  ).rejects.toThrow(/reference_results/)
})

test("a convergence study must shrink (record validation)", async () => {
  const root = mkd(join(tmpdir(), "rh-conv-"))
  const { tools } = setup(root)
  const r = await tools.run.execute({ command: "echo", args: ["1", "1.1", "1.12", "1.3"] }, c())
  const lp = JSON.parse(String(r.content)).log_path
  await expect(tools.record.execute({ kind: "convergence", params: { knob: "h", points: [{ knob: 1, observable: 1 }, { knob: 0.5, observable: 1.1 }] } }, c())).rejects.toThrow(/points/)
  await expect(tools.record.execute({ kind: "convergence", params: { knob: "h", points: [{ knob: 1, observable: 1 }, { knob: 0.5, observable: 1.1 }, { knob: 0.25, observable: 1.12 }], log_path: lp } }, c())).resolves.toBeDefined()
  await expect(tools.record.execute({ kind: "convergence", params: { knob: "h", points: [{ knob: 1, observable: 1 }, { knob: 0.5, observable: 1.1 }, { knob: 0.25, observable: 1.3 }], log_path: lp } }, c())).rejects.toThrow(/converge/)
})

test("the anchor must predate the oracle", async () => {
  const root = mkd(join(tmpdir(), "rh-anchorpredate-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSignoff(p)
  const ref = join(root, "ref.py")
  writeFileSync(ref, "r")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: ref, argv: ["python", ref], exit_code: 0 }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "numeric", files: ["src"], reference: ref, oracle_cmd: "true", tolerances: 3, min_effect: 1e-9, external_reference: { cmd: ["expr", "2", "+", "3"], parse: "(\\d+)", source: "t", tol: 1e6 }, reference_source_exempt: { reason: "t" } } }) + "\n")
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: ref, seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(statePaths(cfg).provPath, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  await new Promise((r) => setTimeout(r, 5))
  // the anchor is recorded AFTER the oracle (a real ts) -> it does not predate it
  await tools.anchor.execute({}, c("verifier"))
  await expect(
    tools.verdict.execute({ pass: true, claim: "supported", parity: "match", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c()),
  ).rejects.toThrow(/predate/i)
})

test("require_anchor: the oracle record is rejected until the anchor predates it", async () => {
  const root = mkd(join(tmpdir(), "rh-anchororder-"))
  const { tools, cfg } = setup(root, { requireAnchor: true })
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSignoff(p)
  const ref = join(root, "ref.py")
  writeFileSync(ref, "r")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: ref, argv: ["python", ref], exit_code: 0 }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "numeric", files: ["src"], reference: ref, oracle_cmd: "true", tolerances: 3, min_effect: 1e-9, external_reference: { cmd: ["expr", "2", "+", "3"], parse: "(\\d+)", source: "t", tol: 1e6 }, reference_source_exempt: { reason: "t" } } }) + "\n")
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  const oracle = { kind: "oracle", params: { cmd: "true", reference: ref, seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.01 } }
  // no anchor yet -> the oracle record is rejected
  await expect(tools.record.execute(oracle, c("implementer"))).rejects.toThrow(/anchor/i)
  await tools.anchor.execute({}, c("verifier"))
  await expect(tools.record.execute(oracle, c("implementer"))).resolves.toBeDefined()
})

test("a verifier re-running the anchor after the oracle keeps the predate binding", async () => {
  const root = mkd(join(tmpdir(), "rh-anchorrerun-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root) // anchor (agent verifier) predates the oracle
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  await new Promise((r) => setTimeout(r, 5))
  // the verifier re-runs the anchor AFTER the oracle: it must not displace the binding
  w({ kind: "anchor", agent: "verifier", values: [1], source: "t", cmd: ["true"] })
  await expect(
    tools.verdict.execute({ pass: true, claim: "supported", parity: "match", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c()),
  ).resolves.toBeDefined()
})

test("require_anchor: the bound anchor must be recorded by a different role than the oracle", async () => {
  const mk = async (anchorAgent: string) => {
    const root = mkd(join(tmpdir(), `rh-anchorrole-${anchorAgent}-`))
    const { tools, cfg } = setup(root, { requireAnchor: true })
    const p = statePaths(cfg).provPath
    mkdirSync(join(root, ".research", "prov"), { recursive: true })
    addSignoff(p)
    const ref = join(root, "ref.py")
    writeFileSync(ref, "r")
    appendFileSync(p, JSON.stringify({ kind: "run", log_path: ref, argv: ["python", ref], exit_code: 0 }) + "\n")
    appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "numeric", files: ["src"], reference: ref, oracle_cmd: "true", tolerances: 3, min_effect: 1e-9, external_reference: { cmd: ["expr", "2", "+", "3"], parse: "(\\d+)", source: "t", tol: 1e6 }, reference_source_exempt: { reason: "t" } } }) + "\n")
    writeFileSync(join(root, "f.log"), "1.0")
    writeFileSync(join(root, "a.log"), "2.0")
    writeFileSync(join(root, "b.log"), "2.0")
    const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
    w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
    addBaseline(p, root, "true", [1.0, 1.0])
    w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
    w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
    for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
    addControl(p, root)
    await tools.anchor.execute({}, c(anchorAgent))
    const oracle = tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: ref, seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
    return { tools, root, oracle }
  }
  // same role (implementer) ran the anchor and would run the oracle -> the oracle record is rejected
  const same = await mk("implementer")
  await expect(same.oracle).rejects.toThrow(/different role/)
  // a different role ran the anchor before the oracle -> accepted
  const diff = await mk("verifier")
  await expect(diff.oracle).resolves.toBeDefined()
})

test("a prose spec reference + a command oracle reference resolve to the same program", async () => {
  const root = mkd(join(tmpdir(), "rh-refshape-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSignoff(p)
  const ref = join(root, "ref.py")
  writeFileSync(ref, "reference")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: ref, argv: ["python", ref], exit_code: 0 }) + "\n")
  // spec cites a PROSE reference and a seed-specific oracle_cmd
  appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "numeric", files: ["src"], reference: "scipy.linalg.eigh on the fixture (independent)", oracle_cmd: "true --seed 1", tolerances: 3, min_effect: 0.1, anchor_exempt: { reason: "t" } } }) + "\n")
  addExpectation(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  // control runs the spec's oracle_cmd (with --baseline) on the unchanged solution
  writeFileSync(join(root, "control.log"), "ORACLE: FAIL")
  w({ kind: "run", log_path: join(root, "control.log"), argv: ["true", "--seed", "1", "--baseline"], exit_code: 1 })
  writeFileSync(join(root, "cross.log"), "cross 2.0")
  w({ kind: "run", log_path: join(root, "cross.log"), argv: ["cross.py"], exit_code: 0 })
  // the oracle cites a COMMAND and a seed-agnostic cmd — both must be accepted
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: "python " + ref, seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root, "true --seed 1")
  try {
    await tools.verdict.execute({ pass: true, claim: "supported", parity: "match", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c())
  } catch (e) {
    console.log("VERDICT ERR:", String(e))
    throw e
  }
})

test("a rounded baseline tolerates a control that reproduces it (RSS in MB)", async () => {
  const root = mkd(join(tmpdir(), "rh-ncround-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSignoff(p)
  const ref = join(root, "ref.py")
  writeFileSync(ref, "reference")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: ref, argv: ["python", ref], exit_code: 0 }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "numeric", files: ["src"], reference: ref, oracle_cmd: "true", tolerances: 3, min_effect: 0.1, anchor_exempt: { reason: "t" } } }) + "\n")
  addExpectation(p, root)
  writeFileSync(join(root, "f.log"), "baseline 1690")
  writeFileSync(join(root, "a.log"), "1600")
  writeFileSync(join(root, "b.log"), "1600")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1690, 1690])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1690", expected: "1690", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "lower" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  // the control reproduces the (rounded) baseline to within a MB and fails
  writeFileSync(join(root, "control.log"), "ORACLE: FAIL\nRESULT_baseline_peak_MB=1691")
  w({ kind: "run", log_path: join(root, "control.log"), argv: ["true", "--baseline"], exit_code: 1 })
  writeFileSync(join(root, "cross.log"), "cross 1600")
  w({ kind: "run", log_path: join(root, "cross.log"), argv: ["cross.py"], exit_code: 0 })
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: ref, seeds: [1, 2], results: [1600, 1600], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [1600, 1600], reference_logs: refRuns(p, root, [1600, 1600]), tolerance: 1 } }, c("implementer"))
  verifierRerun(p, root)
  await expect(
    tools.verdict.execute({ pass: true, claim: "supported", parity: "match", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c()),
  ).resolves.toBeDefined()
})

test("anchor+oracle may share a role when that role also wrote the spec", async () => {
  const mk = async (specAgent: string) => {
    const root = mkd(join(tmpdir(), `rh-roleshared-${specAgent}-`))
    const { tools, cfg } = setup(root, { requireAnchor: true })
    const p = statePaths(cfg).provPath
    mkdirSync(join(root, ".research", "prov"), { recursive: true })
    addSignoff(p)
    const ref = join(root, "ref.py")
    writeFileSync(ref, "r")
    appendFileSync(p, JSON.stringify({ kind: "run", log_path: ref, argv: ["python", ref], exit_code: 0 }) + "\n")
    appendFileSync(p, JSON.stringify({ kind: "spec", agent: specAgent, params: { task_class: "numeric", files: ["src"], reference: ref, oracle_cmd: "true", tolerances: 3, min_effect: 1e-9, external_reference: { cmd: ["expr", "2", "+", "3"], parse: "(\\d+)", source: "t", tol: 1e6 }, reference_source_exempt: { reason: "t" } } }) + "\n")
    writeFileSync(join(root, "f.log"), "1.0")
    writeFileSync(join(root, "a.log"), "2.0")
    writeFileSync(join(root, "b.log"), "2.0")
    const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
    w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
    addBaseline(p, root, "true", [1.0, 1.0])
    w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
    w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
    for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
    addControl(p, root)
    await tools.anchor.execute({}, c("verifier"))
    return tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: ref, seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.01 } }, c("verifier"))
  }
  // the verifier wrote the spec, the anchor and the oracle -> independent by construction
  await expect(mk("verifier")).resolves.toBeDefined()
  // spec by another role -> the different-role rule still applies
  await expect(mk("research")).rejects.toThrow(/different role/)
})

test("detach + poll records the real exit code from the sidecar", async () => {
  const root = mkd(join(tmpdir(), "rh-detach-"))
  const { tools, cfg } = setup(root)
  const r = await tools.run.execute({ command: "sh", args: ["-c", "sleep 0.2; exit 3"], detach: true }, c())
  const lp = JSON.parse(String(r.content)).log_path
  let out: any = {}
  for (let i = 0; i < 100 && out.exit_code == null; i++) {
    out = JSON.parse(String((await tools.poll.execute({ log_path: lp }, c())).content))
    if (out.exit_code == null) await new Promise((res) => setTimeout(res, 50))
  }
  expect(out.exit_code).toBe(3)
  const recs = readFileSync(statePaths(cfg).provPath, "utf8").trim().split("\n").map((l) => JSON.parse(l))
  expect(recs.find((x) => x.kind === "run" && x.log_path === lp)?.exit_code).toBe(3)
})

test("an optional max_seconds budget is enforced on the seed runs", async () => {
  const root = mkd(join(tmpdir(), "rh-cost-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  const ref = addSpec(p, root)
  // a second spec with a tight budget, then a fresh anchor after it
  appendFileSync(p, JSON.stringify({ kind: "anchor", agent: "verifier", values: [1], source: "t", cmd: ["true"] }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "numeric", files: ["src"], reference: ref, oracle_cmd: "true", tolerances: 3, min_effect: 0.1, max_seconds: 0.001, external_reference: { cmd: ["true"], parse: "(\\d+)", source: "t", tol: 1e6 }, reference_source_exempt: { reason: "t" } } }) + "\n")
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0, duration_s: 5 })
  addControl(p, root)
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: ref, seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  await expect(
    tools.verdict.execute({ pass: true, claim: "supported", parity: "match", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c()),
  ).rejects.toThrow(/max_seconds/)
})

test("max_rss_kb needs measured seed runs, then enforces the budget", async () => {
  const mk = async (rss?: number) => {
    const root = mkd(join(tmpdir(), "rh-rss-"))
    const { tools, cfg } = setup(root)
    const p = statePaths(cfg).provPath
    mkdirSync(join(root, ".research", "prov"), { recursive: true })
    const ref = addSpec(p, root)
    appendFileSync(p, JSON.stringify({ kind: "anchor", agent: "verifier", values: [1], source: "t", cmd: ["true"] }) + "\n")
    appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "numeric", files: ["src"], reference: ref, oracle_cmd: "true", tolerances: 3, min_effect: 0.1, max_rss_kb: 1000, external_reference: { cmd: ["true"], parse: "(\\d+)", source: "t", tol: 1e6 }, reference_source_exempt: { reason: "t" } } }) + "\n")
    writeFileSync(join(root, "f.log"), "1.0")
    writeFileSync(join(root, "a.log"), "2.0")
    writeFileSync(join(root, "b.log"), "2.0")
    const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
    w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
    addBaseline(p, root, "true", [1.0, 1.0])
    w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
    w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
    for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0, peak_rss_kb: rss })
    addControl(p, root)
    await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: ref, seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
    return { tools, root }
  }
  const v = (root: string) => ({ pass: true, claim: "supported", parity: "match", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT })
  const unmeasured = await mk(undefined)
  await expect(unmeasured.tools.verdict.execute(v(unmeasured.root), c())).rejects.toThrow(/RSS/)
  const over = await mk(5000)
  await expect(over.tools.verdict.execute(v(over.root), c())).rejects.toThrow(/max_rss_kb/)
  const under = await mk(500)
  await expect(under.tools.verdict.execute(v(under.root), c())).resolves.toBeDefined()
})

test("held_out calibration/test must be a partition, not overlapping slices", async () => {
  const root = mkd(join(tmpdir(), "rh-heldout-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSignoff(p)
  const ref = join(root, "ref.py")
  writeFileSync(ref, "r")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: ref, argv: ["python", ref], exit_code: 0 }) + "\n")
  writeFileSync(join(root, "cal.txt"), "1 2 3 4")
  writeFileSync(join(root, "test.txt"), "1 2 3 4 5 6") // contains cal
  const spec = (held: any) => ({ kind: "spec", params: { task_class: "numeric", files: ["src"], reference: ref, oracle_cmd: "true", tolerances: 3, min_effect: 0.1, external_reference: { cmd: ["expr", "2", "+", "3"], parse: "(\\d+)", source: "t", tol: 1e6 }, reference_source_exempt: { reason: "t" }, held_out: held } })
  await expect(tools.record.execute(spec({ calibration: "cal.txt", test: "test.txt", header: false }), c("research"))).rejects.toThrow(/overlap/)
  writeFileSync(join(root, "cal2.txt"), "9 8 7")
  await expect(tools.record.execute(spec({ calibration: "cal2.txt", test: "test.txt", header: false }), c("research"))).resolves.toBeDefined()
  // a declared header line is metadata, not a shared record
  writeFileSync(join(root, "h1.csv"), "x,y\n1,2\n3,4\n")
  writeFileSync(join(root, "h2.csv"), "x,y\n5,6\n7,8\n")
  await expect(tools.record.execute(spec({ calibration: "h1.csv", test: "h2.csv", header: true }), c("research"))).resolves.toBeDefined()
  // a header with digits is still a header when declared
  writeFileSync(join(root, "h5.csv"), "x1,y1\n1,2\n")
  writeFileSync(join(root, "h6.csv"), "x1,y1\n3,4\n")
  await expect(tools.record.execute(spec({ calibration: "h5.csv", test: "h6.csv", header: true }), c("research"))).resolves.toBeDefined()
  // but a shared interior row is an overlap
  writeFileSync(join(root, "h3.csv"), "x,y\n1,2\n3,4\n")
  writeFileSync(join(root, "h4.csv"), "x,y\n3,4\n7,8\n")
  await expect(tools.record.execute(spec({ calibration: "h3.csv", test: "h4.csv", header: true }), c("research"))).rejects.toThrow(/overlap/)
  // headerless: a shared first record is an overlap
  writeFileSync(join(root, "n1.txt"), "1\n2\n3\n")
  writeFileSync(join(root, "n2.txt"), "1\n4\n5\n")
  await expect(tools.record.execute(spec({ calibration: "n1.txt", test: "n2.txt", header: false }), c("research"))).rejects.toThrow(/overlap/)
})

test("a directional refuted needs the candidate to match the reference", async () => {
  const mk = async (refVals: number[], candVals: number[]) => {
    const root = mkd(join(tmpdir(), "rh-refmatch-"))
    const { tools, cfg } = setup(root)
    const p = statePaths(cfg).provPath
    mkdirSync(join(root, ".research", "prov"), { recursive: true })
    addSpec(p, root, "true", 0.1)
    writeFileSync(join(root, "f.log"), "1.0")
    writeFileSync(join(root, "a.log"), String(candVals[0]))
    writeFileSync(join(root, "b.log"), String(candVals[1]))
    const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
    w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
    addBaseline(p, root, "true", [1.0, 1.0])
    w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
    w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
    for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
    addControl(p, root)
    writeFileSync(join(root, "cross.log"), `cross ${(candVals[0] + candVals[1]) / 2}`)
    await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: candVals, logs: [join(root, "a.log"), join(root, "b.log")], reference_results: refVals, reference_logs: refRuns(p, root, refVals), tolerance: 1e-5 } }, c("implementer"))
  verifierRerun(p, root)
    return { tools, root }
  }
  const verdict = (root: string) => ({ pass: true, claim: "refuted", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT })
  // candidate 0.0 is off the reference 1.0 (tol 0.1) AND goes the wrong way -> reject
  const off = await mk([1.0, 1.0], [0.0, 0.0])
  await expect(off.tools.verdict.execute(verdict(off.root), c())).rejects.toThrow(/cand≈ref|reference/)
  // a `refuted` with a reference-matching candidate but a "diverge" parity is inconsistent
  const off2 = await mk([0.0, 0.0], [0.0, 0.0])
  await expect(off2.tools.verdict.execute({ ...verdict(off2.root), parity: "diverge" }, c())).rejects.toThrow(/parity/)
  // candidate matches the reference (0.0) but the effect is the wrong way -> a sound refutation
  const match = await mk([0.0, 0.0], [0.0, 0.0])
  await expect(match.tools.verdict.execute({ ...verdict(match.root), parity: "match" }, c())).resolves.toBeDefined()
})

test("a diverge verdict (overturn) is reachable when the candidate sides with the anchor", async () => {
  const root = mkd(join(tmpdir(), "rh-diverge-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  const ref = join(root, "ref.py")
  writeFileSync(ref, "r")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: ref, argv: ["python", ref], exit_code: 0 }) + "\n")
  // a 2-point anchor curve (5,6); the reference (1.0) is off it; the candidate (5.5) sides with it
  appendFileSync(p, JSON.stringify({ kind: "anchor", agent: "verifier", values: [5, 6], source: "t", cmd: ["true"] }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "numeric", files: ["src"], reference: ref, oracle_cmd: "true", tolerances: 0.5, min_effect: 0.1, external_reference: { cmd: ["true"], parse: "(\\d+)", source: "t", tol: 0.5 }, reference_source_exempt: { reason: "t" } } }) + "\n")
  addExpectation(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  const seeds = [5.4, 5.5, 5.6]
  const logs = ["a", "b", "c"].map((x, i) => {
    const lp = join(root, `${x}.log`)
    writeFileSync(lp, `result ${seeds[i]}`)
    w({ kind: "run", log_path: lp, argv: ["true", x], exit_code: 0 })
    return lp
  })
  writeFileSync(join(root, "control.log"), "ORACLE: FAIL")
  w({ kind: "run", log_path: join(root, "control.log"), argv: ["true"], exit_code: 1 })
  writeFileSync(join(root, "cross.log"), "cross 5.5")
  w({ kind: "run", log_path: join(root, "cross.log"), argv: ["cross.py"], exit_code: 0 })
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: ref, seeds: [1, 2, 3], results: seeds, logs, reference_results: [1.0, 1.0, 1.0], reference_logs: refRuns(p, root, [1.0, 1.0, 1.0]) } }, c("implementer"))
  verifierRerun(p, root)
  await expect(
    tools.verdict.execute({ pass: true, claim: "supported", parity: "diverge", oracle_log: logs[0], negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c()),
  ).resolves.toBeDefined()
})

test("poll reload fallback: reads the sidecar exit code when the in-memory handle is gone", async () => {
  const root = mkd(join(tmpdir(), "rh-pollreload-"))
  const { tools, cfg } = setup(root)
  const r = await tools.run.execute({ command: "sh", args: ["-c", "sleep 0.2; exit 7"], detach: true }, c())
  const lp = JSON.parse(String(r.content)).log_path
  // let the job finish, then poll through a *fresh* tool set (empty in-memory map)
  await new Promise((res) => setTimeout(res, 800))
  const { tools: reloaded } = setup(root)
  const out = JSON.parse(String((await reloaded.poll.execute({ log_path: lp }, c())).content))
  expect(out.exit_code).toBe(7)
  const recs = readFileSync(statePaths(cfg).provPath, "utf8").trim().split("\n").map((l) => JSON.parse(l))
  expect(recs.find((x) => x.kind === "run" && x.log_path === lp)?.exit_code).toBe(7)
})

test("poll re-enforces the timeout after a reload when the sidecar is absent", async () => {
  const root = mkd(join(tmpdir(), "rh-polltimeout-"))
  const { tools, cfg } = setup(root)
  const lp = join(root, ".research", "logs", "job.log")
  mkdirSync(dirname(lp), { recursive: true })
  writeFileSync(lp, "still running")
  const proc = Bun.spawn(["sleep", "30"], { detached: true, stdout: "ignore", stderr: "ignore" })
  // a persisted handle from a (now-gone) process: started long ago, 1s timeout, no sidecar
  writeFileSync(
    statePaths(cfg).cachePath,
    JSON.stringify({ __detached: { [lp]: { pid: proc.pid, argv: ["sleep", "30"], tree: "t", started: Date.now() - 10_000, cwd: root, timedOut: false, exitPath: lp + ".exit", timeoutMs: 1000 } } }),
  )
  const out = JSON.parse(String((await tools.poll.execute({ log_path: lp }, c())).content))
  expect(out.exit_code).toBe(124)
  try { process.kill(-proc.pid, "SIGKILL") } catch {}
})

test("poll errors when there is no detached run for the log", async () => {
  const root = mkd(join(tmpdir(), "rh-pollnone-"))
  const { tools } = setup(root)
  await expect(tools.poll.execute({ log_path: join(root, "nope.log") }, c())).rejects.toThrow(/no detached run/)
})

test("a positive verdict with spec.convergence needs a fresh, knob-matched convergence study", async () => {
  const root = mkd(join(tmpdir(), "rh-convbind-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  const ref = join(root, "ref.py")
  writeFileSync(ref, "r")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: ref, argv: ["python", ref], exit_code: 0 }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "anchor", agent: "verifier", values: [1], source: "t", cmd: ["true"] }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "numeric", files: ["src"], reference: ref, oracle_cmd: "true", tolerances: 3, min_effect: 0.1, convergence: { knob: "h" }, external_reference: { cmd: ["true"], parse: "(\\d+)", source: "t", tol: 1e6 }, reference_source_exempt: { reason: "t" } } }) + "\n")
  addExpectation(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: ref, seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  const v = { pass: true, claim: "supported", parity: "match", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }
  await expect(tools.verdict.execute(v, c())).rejects.toThrow(/convergence/)
  const r = await tools.run.execute({ command: "echo", args: ["1.0", "1.1", "1.12"] }, c())
  const clp = JSON.parse(String(r.content)).log_path
  const pts = [{ knob: 1, observable: 1.0 }, { knob: 0.5, observable: 1.1 }, { knob: 0.25, observable: 1.12 }]
  await expect(tools.record.execute({ kind: "convergence", params: { knob: "g", points: pts, log_path: clp } }, c())).resolves.toBeDefined()
  await expect(tools.verdict.execute(v, c())).rejects.toThrow(/knob/)
  await expect(tools.record.execute({ kind: "convergence", params: { knob: "h", points: pts, log_path: clp } }, c())).resolves.toBeDefined()
  await expect(tools.verdict.execute(v, c())).resolves.toBeDefined()
})

test("run_tests caches a pass, force re-runs, and the per-task cap throttles", async () => {
  const root = mkd(join(tmpdir(), "rh-runtests-"))
  const { tools } = setup(root, { maxTestRunsPerTask: 1 })
  const first = JSON.parse(String((await tools.run_tests.execute({}, c())).content))
  expect(first.action).toBe("run")
  expect(first.status).toBe("pass")
  // identical inputs already passed -> cached, not executed
  const cached = JSON.parse(String((await tools.run_tests.execute({}, c())).content))
  expect(cached.action).toBe("cached_pass")
  // force bypasses the cache
  const forced = JSON.parse(String((await tools.run_tests.execute({ force: true }, c())).content))
  expect(forced.action).toBe("run")
  // a different argv after the cap -> throttled
  const throttled = JSON.parse(String((await tools.run_tests.execute({ paths: ["x"] }, c())).content))
  expect(throttled.action).toBe("throttled")
})

test("run_tests records exit status and the tree hash", async () => {
  const root = mkd(join(tmpdir(), "rh-runtestsrec-"))
  const { tools, cfg } = setup(root)
  await tools.run_tests.execute({}, c())
  const recs = readFileSync(statePaths(cfg).provPath, "utf8").trim().split("\n").map((l) => JSON.parse(l))
  const rec = recs.find((x) => x.kind === "run_tests" && x.status)
  expect(rec?.status).toBe("pass")
  expect(rec?.tree_hash).toBeDefined()
  expect(rec?.log_path).toBeDefined()
})

test("the anchor pins the data file it reads (re-checked at the verdict)", async () => {
  const root = mkd(join(tmpdir(), "rh-anchordata-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  const ref = join(root, "ref.py")
  writeFileSync(ref, "r")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: ref, argv: ["python", ref], exit_code: 0 }) + "\n")
  writeFileSync(join(root, "data.txt"), "5")
  appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "numeric", files: ["src"], reference: ref, oracle_cmd: "true", tolerances: 1, min_effect: 0.1, external_reference: { cmd: ["cat", "data.txt"], shim: true, parse: "(\\d+)", source: "t", tol: 1 }, reference_source_exempt: { reason: "t" } } }) + "\n")
  addExpectation(p, root)
  await tools.anchor.execute({}, c("research"))
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "5.0")
  writeFileSync(join(root, "b.log"), "5.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  writeFileSync(join(root, "cross.log"), "cross 5.0")
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: ref, seeds: [1, 2], results: [5.0, 5.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [5.0, 5.0], reference_logs: refRuns(p, root, [5.0, 5.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  const v = { pass: true, claim: "supported", parity: "match", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }
  await expect(tools.verdict.execute(v, c())).resolves.toBeDefined()
  // change the anchor's input, re-record the spec (the first verdict is now the boundary) and a
  // fresh anchor whose *pin* is stale, then the oracle
  writeFileSync(join(root, "data.txt"), "6")
  appendFileSync(p, JSON.stringify({ ts: new Date().toISOString(), kind: "spec", params: { task_class: "numeric", files: ["src"], reference: ref, oracle_cmd: "true", tolerances: 1, min_effect: 0.1, external_reference: { cmd: ["cat", "data.txt"], shim: true, parse: "(\\d+)", source: "t", tol: 1 }, reference_source_exempt: { reason: "t" } } }) + "\n")
  addExpectation(p, root)
  appendFileSync(p, JSON.stringify({ ts: new Date().toISOString(), kind: "anchor", agent: "verifier", values: [5], source: "t", cmd: ["cat", "data.txt"], data: { "data.txt": "deadbeef" } }) + "\n")
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: ref, seeds: [1, 2], results: [5.0, 5.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [5.0, 5.0], reference_logs: refRuns(p, root, [5.0, 5.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  await expect(tools.verdict.execute(v, c())).rejects.toThrow(/changed/)
})

test("run kills a job past timeout_s and records timed_out", async () => {
  const root = mkd(join(tmpdir(), "rh-runtimeout-"))
  const { tools } = setup(root)
  const out = JSON.parse(String((await tools.run.execute({ command: "sh", args: ["-c", "sleep 5"], timeout_s: 0.3 }, c())).content))
  expect(out.timed_out).toBe(true)
})

test("harness tools are research-agent-only", async () => {
  const root = mkd(join(tmpdir(), "rh-researchonly-"))
  const { tools } = setup(root)
  await expect(tools.run.execute({ command: "true" }, c("build"))).rejects.toThrow(/research agent/)
})

test("detach honors timeout_s: a hung job is killed and recorded timed_out (124)", async () => {
  const root = mkd(join(tmpdir(), "rh-detachtimeout-"))
  const { tools, cfg } = setup(root)
  const r = await tools.run.execute({ command: "sh", args: ["-c", "sleep 5"], detach: true, timeout_s: 0.3 }, c())
  const lp = JSON.parse(String(r.content)).log_path
  await new Promise((res) => setTimeout(res, 900)) // let the timer fire
  const out = JSON.parse(String((await tools.poll.execute({ log_path: lp }, c())).content))
  expect(out.exit_code).toBe(124)
  const recs = readFileSync(statePaths(cfg).provPath, "utf8").trim().split("\n").map((l) => JSON.parse(l))
  expect(recs.find((x) => x.kind === "run" && x.log_path === lp)?.timed_out).toBe(true)
})

test("run_tests with measure records peak RSS", async () => {
  const root = mkd(join(tmpdir(), "rh-rtmeasure-"))
  const { tools, cfg } = setup(root)
  const out = JSON.parse(String((await tools.run_tests.execute({ measure: true }, c())).content))
  expect(out.action).toBe("run")
  const recs = readFileSync(statePaths(cfg).provPath, "utf8").trim().split("\n").map((l) => JSON.parse(l))
  const rec = recs.find((x) => x.kind === "run_tests" && x.status)
  expect(rec).toBeDefined()
  // peak RSS needs /usr/bin/time (present on most, not all, hosts)
  if (existsSync("/usr/bin/time")) expect(rec?.peak_rss_kb).toBeGreaterThan(0)
})

test("record validates the prediction / fit / ref_source / anchor shapes", async () => {
  const root = mkd(join(tmpdir(), "rh-recval-"))
  const { tools } = setup(root)
  await expect(tools.record.execute({ kind: "prediction", params: {} }, c())).rejects.toThrow(/value/)
  await expect(tools.record.execute({ kind: "prediction", params: { value: 1 } }, c())).rejects.toThrow(/log_path/)
  await expect(tools.record.execute({ kind: "prediction", params: { value: 1, log_path: "x" } }, c())).rejects.toThrow(/frozen/)
  await expect(tools.record.execute({ kind: "fit", params: {} }, c())).rejects.toThrow(/coordinate/)
  await expect(tools.record.execute({ kind: "fit", params: { coordinate: "c" } }, c())).rejects.toThrow(/params/)
  await expect(tools.record.execute({ kind: "fit", params: { coordinate: "c", params: { a: 1 } } }, c())).rejects.toThrow(/log_path/)
  await expect(tools.record.execute({ kind: "ref_source", params: {} }, c())).rejects.toThrow(/values/)
  await expect(tools.record.execute({ kind: "anchor", params: {} }, c())).rejects.toThrow(/values/)
  await expect(tools.record.execute({ kind: "anchor", params: { values: [1] } }, c())).rejects.toThrow(/log_path/)
  await expect(tools.record.execute({ kind: "brief", params: {} }, c())).rejects.toThrow(/brief/)
})

test("the anchor tool rejects a relaying program (echo) as the external anchor", async () => {
  const root = mkd(join(tmpdir(), "rh-relay-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  const ref = join(root, "ref.py")
  writeFileSync(ref, "r")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: ref, argv: ["python", ref], exit_code: 0 }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "numeric", files: ["src"], reference: ref, oracle_cmd: "true", tolerances: 1, min_effect: 0.1, external_reference: { cmd: ["echo", "5"], parse: "(\\d+)", source: "t", tol: 1 }, reference_source_exempt: { reason: "t" } } }) + "\n")
  await expect(tools.anchor.execute({}, c("research"))).rejects.toThrow(/relays/)
})

test("more seeds tighten the noise floor, so replication can resolve an underpowered result", async () => {
  const build = async (n: number) => {
    const root = mkd(join(tmpdir(), "rh-repl-"))
    const { tools, cfg } = setup(root)
    const p = statePaths(cfg).provPath
    mkdirSync(join(root, ".research", "prov"), { recursive: true })
    addSpec(p, root)
    writeFileSync(join(root, "f.log"), "1.0")
    const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
    w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
    addBaseline(p, root, "true", [1.0, 1.0])
    w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
    w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
    const results = Array.from({ length: n }, (_, i) => (i % 2 ? 1.5 : 0.9)) // mean 1.2, spread ~0.3
    const logs: string[] = []
    results.forEach((r, i) => {
      const lp = join(root, `s${i}.log`)
      writeFileSync(lp, `result ${r}`)
      w({ kind: "run", log_path: lp, argv: ["true", `s${i}`], exit_code: 0 })
      logs.push(lp)
    })
    addControl(p, root)
    writeFileSync(join(root, "cross.log"), "cross 1.2")
    await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: results.map((_, i) => i), results, logs, reference_results: results, reference_logs: refRuns(p, root, results) } }, c("implementer"))
  verifierRerun(p, root)
    return { tools, root }
  }
  // few seeds: the standard error (~0.3) exceeds min_effect (0.1) -> underpowered
  const few = await build(2)
  await expect(few.tools.verdict.execute({ pass: true, claim: "undetermined", seeds_needed: 100, oracle_log: join(few.root, "s0.log"), negative_control_log: join(few.root, "control.log"), cross_check_log: join(few.root, "cross.log"), attest: ATT }, c())).resolves.toBeDefined()
  // many seeds: the standard error (~0.08) shrinks below the effect -> supported
  const many = await build(16)
  await expect(many.tools.verdict.execute({ pass: true, claim: "supported", parity: "match", oracle_log: join(many.root, "s0.log"), negative_control_log: join(many.root, "control.log"), cross_check_log: join(many.root, "cross.log"), attest: ATT }, c())).resolves.toBeDefined()
})

test("a cross-check that imports the candidate is flagged as not independent", async () => {
  const root = mkd(join(tmpdir(), "rh-xindep-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  const ref = join(root, "ref.py")
  writeFileSync(ref, "r")
  writeFileSync(join(root, "candidate.py"), "def f():\n    return 1\n")
  writeFileSync(join(root, "xcheck.py"), "from candidate import f\nprint(f())\n")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: ref, argv: ["python", ref], exit_code: 0 }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "anchor", agent: "verifier", values: [1], source: "t", cmd: ["true"] }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "numeric", files: ["candidate.py"], reference: ref, oracle_cmd: "true", tolerances: 3, min_effect: 0.1, external_reference: { cmd: ["true"], parse: "(\\d+)", source: "t", tol: 1e6 }, reference_source_exempt: { reason: "t" } } }) + "\n")
  addExpectation(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  writeFileSync(join(root, "control.log"), "ORACLE: FAIL")
  w({ kind: "run", log_path: join(root, "control.log"), argv: ["true"], exit_code: 1 })
  writeFileSync(join(root, "cross.log"), "cross 2.0")
  w({ kind: "run", log_path: join(root, "cross.log"), argv: ["python", "xcheck.py"], exit_code: 0 })
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: ref, seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  const v = { pass: true, claim: "supported", parity: "match", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }
  // the verifier vetoes independence -> the cross-check-import heuristic rejects
  await expect(tools.verdict.execute({ ...v, attest: { control_valid: true, anchor_external: true, log_confirms: true } }, c())).rejects.toThrow(/cross-check/)
  // the verifier attests the reference independent -> it overrides the heuristic
  await expect(tools.verdict.execute(v, c())).resolves.toBeDefined()
})

test("allow_relay accepts a relaying anchor program", async () => {
  const root = mkd(join(tmpdir(), "rh-relayok-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  const ref = join(root, "ref.py")
  writeFileSync(ref, "r")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: ref, argv: ["python", ref], exit_code: 0 }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "numeric", files: ["src"], reference: ref, oracle_cmd: "true", tolerances: 1, min_effect: 0.1, allow_relay: true, external_reference: { cmd: ["echo", "5"], parse: "(\\d+)", source: "t", tol: 1 }, reference_source_exempt: { reason: "t" } } }) + "\n")
  await expect(tools.anchor.execute({}, c("research"))).resolves.toBeDefined()
})

test("max_seconds needs a recorded duration (not silently skipped)", async () => {
  const root = mkd(join(tmpdir(), "rh-maxsdur-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  const ref = addSpec(p, root)
  appendFileSync(p, JSON.stringify({ kind: "anchor", agent: "verifier", values: [1], source: "t", cmd: ["true"] }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "numeric", files: ["src"], reference: ref, oracle_cmd: "true", tolerances: 3, min_effect: 0.1, max_seconds: 5, external_reference: { cmd: ["true"], parse: "(\\d+)", source: "t", tol: 1e6 }, reference_source_exempt: { reason: "t" } } }) + "\n")
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 }) // no duration_s
  addControl(p, root)
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: ref, seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  await expect(
    tools.verdict.execute({ pass: true, claim: "supported", parity: "match", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c()),
  ).rejects.toThrow(/duration/)
})

test("max_test_runs_per_task:0 means unlimited (not zero)", async () => {
  const root = mkd(join(tmpdir(), "rh-rt0-"))
  const { tools } = setup(root, { maxTestRunsPerTask: 0 })
  await tools.run_tests.execute({}, c())
  const r = JSON.parse(String((await tools.run_tests.execute({ paths: ["x"] }, c())).content))
  expect(r.action).toBe("run")
})

test("with require_frame, a spec cannot be recorded before a grounded frame", async () => {
  const root = mkd(join(tmpdir(), "rh-specframe-"))
  const { tools, cfg } = setup(root, { requireFrame: true })
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  const ref = join(root, "ref.py")
  writeFileSync(ref, "r")
  const spec = { kind: "spec", params: { task_class: "numeric", files: ["x"], reference: ref, oracle_cmd: "true", tolerances: 1, min_effect: 0.1, anchor_exempt: { reason: "t" } } }
  await expect(tools.record.execute(spec, c("research"))).rejects.toThrow(/frame/)
  addFrame(p, root, "true", 1.0)
  await expect(tools.record.execute(spec, c("research"))).resolves.toBeDefined()
})

test("a positive verdict needs the verifier's attestation (and it can veto)", async () => {
  const root = mkd(join(tmpdir(), "rh-attest-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  const base = { pass: true, claim: "supported", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log") }
  await expect(tools.verdict.execute(base, c())).rejects.toThrow(/attest/)
  await expect(tools.verdict.execute({ ...base, attest: { ...ATT, control_valid: false } }, c())).rejects.toThrow(/control_valid/)
  await expect(tools.verdict.execute({ ...base, attest: ATT }, c())).resolves.toBeDefined()
})

test("a verdict needs the verifier to re-run the oracle itself", async () => {
  const root = mkd(join(tmpdir(), "rh-vrerun-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  const v = { pass: true, claim: "supported", parity: "match", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }
  await expect(tools.verdict.execute(v, c())).rejects.toThrow(/re-run/)
  verifierRerun(p, root)
  await expect(tools.verdict.execute(v, c())).resolves.toBeDefined()
})

test("a declared property is checked separately from correctness", async () => {
  const mk = async (mem: number) => {
    const root = mkd(join(tmpdir(), "rh-props-"))
    const { tools, cfg } = setup(root)
    const p = statePaths(cfg).provPath
    mkdirSync(join(root, ".research", "prov"), { recursive: true })
    const ref = join(root, "ref.py")
    writeFileSync(ref, "r")
    appendFileSync(p, JSON.stringify({ kind: "run", log_path: ref, argv: ["python", ref], exit_code: 0 }) + "\n")
    appendFileSync(p, JSON.stringify({ kind: "anchor", agent: "verifier", values: [1], source: "t", cmd: ["true"] }) + "\n")
    appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "numeric", files: ["src"], reference: ref, oracle_cmd: "true", tolerances: 3, min_effect: 0.1, properties: [{ name: "mem", max: 1000 }], external_reference: { cmd: ["true"], parse: "(\\d+)", source: "t", tol: 1e6 }, reference_source_exempt: { reason: "t" } } }) + "\n")
    addExpectation(p, root)
    writeFileSync(join(root, "f.log"), "1.0")
    writeFileSync(join(root, "a.log"), `result 2.0\nmem ${mem}`)
    writeFileSync(join(root, "b.log"), `result 2.0\nmem ${mem}`)
    const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
    w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
    addBaseline(p, root, "true", [1.0, 1.0])
    w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
    w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
    for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
    addControl(p, root)
    await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: ref, seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.01, properties: { mem } } }, c("implementer"))
    verifierRerun(p, root)
    return { tools, root }
  }
  const v = (root: string) => ({ pass: true, claim: "supported", parity: "match", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT })
  const ok = await mk(800)
  await expect(ok.tools.verdict.execute(v(ok.root), c())).resolves.toBeDefined()
  const over = await mk(2000)
  await expect(over.tools.verdict.execute(v(over.root), c())).rejects.toThrow(/exceeds/)
})

test("record(answer) without `assumed` is a usable reply (headless escape)", async () => {
  const root = mkd(join(tmpdir(), "rh-ansrec-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  await tools.record.execute({ kind: "brief", params: { raw: "t", interpretation: "i", success_criterion: "d", open_ended: false } }, c("research"))
  w({ kind: "question", agent: "research", text: "q" })
  await tools.record.execute({ kind: "answer", params: { text: "the reply" } }, c("research"))
  const recs = readFileSync(p, "utf8").trim().split("\n").map((l) => JSON.parse(l))
  expect(recs.find((r) => r.kind === "answer")?.via).toBe("record")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  w({ kind: "model", agent: "research", note: "the mechanism" })
  const baseLogs = [1.0, 1.0].map((r, i) => { const lp = join(root, `base${i}.log`); writeFileSync(lp, `baseline ${r}`); w({ ts: `0r${i}`, kind: "run", log_path: lp, argv: ["true"], exit_code: 0 }); return lp })
  w({ ts: "0b", kind: "baseline", params: { cmd: "true", seeds: [0, 1], results: [1.0, 1.0], logs: baseLogs } })
  w({ kind: "recon", agent: "recon", params: { problem: "p", components: ["c"], entry_points: ["e"], repro_cmd: "true", quantities: ["q"], unknowns: [] } })
  w({ kind: "skill", agent: "research", id: "srw-api" })
  w({ kind: "expectation", agent: "research", params: { log_path: join(root, "f.log"), expected: 1.0, domain: "d", tol: 0.5 } })
  writeFileSync(join(root, "f.log"), "1.0")
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  await expect(
    tools.record.execute({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } }, c("research")),
  ).resolves.toBeDefined()
})

test("the verifier's re-run must confirm the oracle's mean", async () => {
  const root = mkd(join(tmpdir(), "rh-vrconf-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  const v = { pass: true, claim: "supported", parity: "match", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }
  // a re-run reporting the wrong value
  const lp = join(root, ".research", "logs", "wrong.log")
  mkdirSync(dirname(lp), { recursive: true })
  writeFileSync(lp, "result 9.0")
  w({ ts: new Date().toISOString(), kind: "run", agent: "verifier", log_path: lp, argv: ["true"], exit_code: 0 })
  await expect(tools.verdict.execute(v, c())).rejects.toThrow(/reproduce|confirm/)
})

test("anchor_external is not required when the spec has no anchor", async () => {
  const root = mkd(join(tmpdir(), "rh-noanchor-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  const ref = join(root, "ref.py")
  writeFileSync(ref, "r")
  appendFileSync(p, JSON.stringify({ kind: "run", log_path: ref, argv: ["python", ref], exit_code: 0 }) + "\n")
  appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "numeric", files: ["src"], reference: ref, oracle_cmd: "true", tolerances: 3, min_effect: 0.1, anchor_exempt: { reason: "t" } } }) + "\n")
  addExpectation(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: ref, seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  // anchor_external omitted (false) — accepted, since there is no anchor
  await expect(tools.verdict.execute({ pass: true, claim: "supported", parity: "match", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: { ...ATT, anchor_external: false } }, c())).resolves.toBeDefined()
})

test("task_class is validated, and a resource task must declare a property", async () => {
  const root = mkd(join(tmpdir(), "rh-taskclass-"))
  const { tools, cfg } = setup(root)
  addSignoff(statePaths(cfg).provPath)
  const p = (extra: any) => tools.record.execute({ kind: "spec", params: { task_class: "numeric", files: ["x"], reference: "r", oracle_cmd: "true", tolerances: 1, min_effect: 0.1, anchor_exempt: { reason: "t" }, ...extra } }, c("research"))
  await expect(p({ task_class: "nonsense" })).rejects.toThrow(/task_class/)
  await expect(p({ task_class: "resource" })).rejects.toThrow(/properties/)
  await expect(p({ task_class: "resource", properties: [{ name: "rss", max: 10, baseline: 20 }] })).resolves.toBeDefined()
})

test("a failed verifier re-run before a successful one does not reject", async () => {
  const root = mkd(join(tmpdir(), "rh-vrorder-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  const bad = join(root, ".research", "logs", "bad.log")
  mkdirSync(dirname(bad), { recursive: true })
  writeFileSync(bad, "result 2.0")
  w({ ts: new Date().toISOString(), kind: "run", agent: "verifier", log_path: bad, argv: ["true"], exit_code: 1 })
  verifierRerun(p, root) // the later, successful one
  await expect(tools.verdict.execute({ pass: true, claim: "supported", parity: "match", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT }, c())).resolves.toBeDefined()
})

test("a reference that just relays its argument is flagged (unless allow_relay)", async () => {
  const mk = async (allow?: boolean) => {
    const root = mkd(join(tmpdir(), "rh-refrelay-"))
    const { tools, cfg } = setup(root)
    const p = statePaths(cfg).provPath
    mkdirSync(join(root, ".research", "prov"), { recursive: true })
    const ref = join(root, "ref.py")
    writeFileSync(ref, "import sys; print(sys.argv[1])")
    // the reference is invoked *with the value* -> a relay
    const refLogs = [0, 1].map((i) => { const lp = join(root, `refrun${i}.log`); writeFileSync(lp, "2.0"); appendFileSync(p, JSON.stringify({ ts: `0ref${i}`, kind: "run", log_path: lp, argv: ["python3", ref, "2.0"], exit_code: 0 }) + "\n"); return lp })
    appendFileSync(p, JSON.stringify({ kind: "anchor", agent: "verifier", values: [1], source: "t", cmd: ["true"] }) + "\n")
    appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "numeric", files: ["src"], reference: ref, oracle_cmd: "true", tolerances: 3, min_effect: 0.1, external_reference: { cmd: ["true"], parse: "(\\d+)", source: "t", tol: 1e6 }, reference_source_exempt: { reason: "t" }, ...(allow ? { allow_relay: true } : {}) } }) + "\n")
    addExpectation(p, root)
    writeFileSync(join(root, "f.log"), "1.0")
    writeFileSync(join(root, "a.log"), "2.0")
    writeFileSync(join(root, "b.log"), "2.0")
    const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
    w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
    addBaseline(p, root, "true", [1.0, 1.0])
    w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
    w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
    for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
    addControl(p, root)
    await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: ref, seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refLogs, tolerance: 0.01 } }, c("implementer"))
    verifierRerun(p, root)
    return { tools, root }
  }
  const v = (root: string) => ({ pass: true, claim: "supported", parity: "match", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT })
  const flagged = await mk()
  await expect(flagged.tools.verdict.execute(v(flagged.root), c())).rejects.toThrow(/relays/)
  const allowed = await mk(true)
  await expect(allowed.tools.verdict.execute(v(allowed.root), c())).resolves.toBeDefined()
})

test("the reference_independent attestation veto (false) rejects", async () => {
  const root = mkd(join(tmpdir(), "rh-refveto-"))
  const { tools, cfg } = setup(root)
  const p = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  addSpec(p, root)
  writeFileSync(join(root, "f.log"), "1.0")
  writeFileSync(join(root, "a.log"), "2.0")
  writeFileSync(join(root, "b.log"), "2.0")
  const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
  w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
  addBaseline(p, root, "true", [1.0, 1.0])
  w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
  w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
  addControl(p, root)
  await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: join(root, "ref.py"), seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.01 } }, c("implementer"))
  verifierRerun(p, root)
  await expect(
    tools.verdict.execute({ pass: true, claim: "supported", parity: "match", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: { ...ATT, reference_independent: false } }, c()),
  ).rejects.toThrow(/not independent/)
})

test("a property baseline must be measured (appear in a produced log)", async () => {
  const mk = async (baseInLog: boolean) => {
    const root = mkd(join(tmpdir(), "rh-propmb-"))
    const { tools, cfg } = setup(root)
    const p = statePaths(cfg).provPath
    mkdirSync(join(root, ".research", "prov"), { recursive: true })
    const ref = join(root, "ref.py")
    writeFileSync(ref, "r")
    appendFileSync(p, JSON.stringify({ kind: "run", log_path: ref, argv: ["python", ref], exit_code: 0 }) + "\n")
    appendFileSync(p, JSON.stringify({ kind: "anchor", agent: "verifier", values: [1], source: "t", cmd: ["true"] }) + "\n")
    appendFileSync(p, JSON.stringify({ kind: "spec", params: { task_class: "resource", files: ["src"], reference: ref, oracle_cmd: "true", tolerances: 3, min_effect: 0.1, properties: [{ name: "mem", baseline: 1000 }], external_reference: { cmd: ["true"], parse: "(\\d+)", source: "t", tol: 1e6 }, reference_source_exempt: { reason: "t" } } }) + "\n")
    addExpectation(p, root)
    writeFileSync(join(root, "f.log"), baseInLog ? "baseline 1.0\nmem 1000" : "1.0")
    writeFileSync(join(root, "a.log"), "result 2.0\nmem 800")
    writeFileSync(join(root, "b.log"), "result 2.0\nmem 800")
    const w = (rec: any) => appendFileSync(p, JSON.stringify(rec) + "\n")
    w({ kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } })
    addBaseline(p, root, "true", [1.0, 1.0])
    w({ kind: "run", log_path: join(root, "f.log"), argv: ["true"], exit_code: 0 })
    w({ kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "true", result: "1.0", expected: "1.0", log: join(root, "f.log") }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
    for (const f of ["a", "b"]) w({ kind: "run", log_path: join(root, `${f}.log`), argv: ["true", f], exit_code: 0 })
    addControl(p, root)
    await tools.record.execute({ kind: "oracle", params: { cmd: "true", reference: ref, seeds: [1, 2], results: [2.0, 2.0], logs: [join(root, "a.log"), join(root, "b.log")], reference_results: [2.0, 2.0], reference_logs: refRuns(p, root, [2.0, 2.0]), tolerance: 0.01, properties: { mem: 800 } } }, c("implementer"))
    verifierRerun(p, root)
    return { tools, root }
  }
  const v = (root: string) => ({ pass: true, claim: "supported", parity: "match", oracle_log: join(root, "a.log"), negative_control_log: join(root, "control.log"), cross_check_log: join(root, "cross.log"), attest: ATT })
  const missing = await mk(false)
  await expect(missing.tools.verdict.execute(v(missing.root), c())).rejects.toThrow(/baseline/)
  const present = await mk(true)
  await expect(present.tools.verdict.execute(v(present.root), c())).resolves.toBeDefined()
})

test("a resource property needs a baseline, and a tight max with a baseline is not vacuous", async () => {
  const root = mkd(join(tmpdir(), "rh-proptight-"))
  const { tools, cfg } = setup(root)
  addSignoff(statePaths(cfg).provPath)
  const spec = (props: any) => tools.record.execute({ kind: "spec", params: { task_class: "resource", files: ["x"], reference: "r", oracle_cmd: "true", tolerances: 1, min_effect: 0.1, anchor_exempt: { reason: "t" }, properties: props } }, c("research"))
  await expect(spec([{ name: "mem", max: 100 }])).rejects.toThrow(/baseline/)
  await expect(spec([{ name: "mem", max: 100, baseline: 1000 }])).resolves.toBeDefined()
})

test("a two-sided property {name,target,tol} is accepted (numeric and resource)", async () => {
  const root = mkd(join(tmpdir(), "rh-prop2-"))
  const { tools, cfg } = setup(root)
  addSignoff(statePaths(cfg).provPath)
  const spec = (task: string, props: any) => tools.record.execute({ kind: "spec", params: { task_class: task, files: ["x"], reference: "r", oracle_cmd: "true", tolerances: 1, min_effect: 0.1, anchor_exempt: { reason: "t" }, properties: props } }, c("research"))
  await expect(spec("numeric", [{ name: "exponent", target: 2, tol: 0.5 }])).resolves.toBeDefined()
  await expect(spec("resource", [{ name: "exponent", target: 2, tol: 0.5 }])).resolves.toBeDefined()
  await expect(spec("numeric", [{ name: "bad", target: 2 }])).rejects.toThrow(/properties/)
})

test("yield blocks for the requested time and reports no change", async () => {
  const root = mkd(join(tmpdir(), "rh-yield-"))
  const { tools } = setup(root)
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  const t0 = Date.now()
  const r = await tools.yield.execute({ seconds: 1 }, c("research"))
  expect(Date.now() - t0).toBeGreaterThanOrEqual(900)
  expect(JSON.parse(String(r.content)).changed).toBe(false)
})

test("yield returns early when a new provenance record appears", async () => {
  const root = mkd(join(tmpdir(), "rh-yield2-"))
  const { tools, cfg } = setup(root)
  const prov = statePaths(cfg).provPath
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(prov, JSON.stringify({ kind: "run" }) + "\n")
  const t0 = Date.now()
  setTimeout(() => appendFileSync(prov, JSON.stringify({ kind: "run" }) + "\n"), 300)
  const r = await tools.yield.execute({ seconds: 30 }, c("research"))
  expect(JSON.parse(String(r.content)).changed).toBe(true)
  expect(Date.now() - t0).toBeLessThan(5000)
})
