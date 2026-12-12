import { afterAll, expect, test } from "bun:test"
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { ResearchConfig } from "./config"
import { argvMatches, frameProblem, isDoneVerdict, logConfirms, logHasNumber, logHasNumberWithin, registerHooks, targetProblem } from "./hooks"

const dirs: string[] = []
const mkd = (p: string) => {
  const d = mkdtempSync(p)
  dirs.push(d)
  return d
}
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))

function harness(root: string, over: Record<string, any> = {}, pathsOver: Record<string, any> = {}) {
  const hooks: Record<string, Function> = {}
  const ctx = {
    permission: { hook: (n: string, f: Function) => (hooks[n] = f) },
    shell: { hook: (n: string, f: Function) => (hooks[n] = f) },
    session: { hook: (n: string, f: Function) => (hooks[n] = f) },
    tool: { hook: (n: string, f: Function) => (hooks["tool." + n] = f) },
  }
  const cfg = {
    root,
    paths: { writeRoots: [], roleWriteRoots: {}, stateDir: ".research", treeSkip: [], ...pathsOver },
    limits: { requireSpec: true, compoundShell: "ask", autoApprove: true, ...over },
  } as unknown as ResearchConfig
  registerHooks(ctx, cfg)
  return hooks
}

const ev = (o: Record<string, any>) => ({ effect: undefined, ...o }) as any

/** A replicated baseline: one run per seed (argv = cmd) + a `baseline` record.
 *  Also emits the `recon` map and the pre-run prediction the frame now requires. */
function baselineRecs(root: string, cmd: string, results: number[], log = "x"): any[] {
  const out: any[] = []
  const logs = results.map((r, i) => {
    const lp = `base${i}.log`
    writeFileSync(join(root, lp), `baseline ${r}`)
    out.push({ ts: `a${i}`, kind: "run", log_path: lp, argv: cmd.split(" "), exit_code: 0 })
    return lp
  })
  out.push({ ts: "aB", kind: "baseline", params: { cmd, seeds: results.map((_, i) => i), results, logs } })
  out.push({ ts: "aR", kind: "recon", agent: "recon", params: { problem: "p", components: ["c"], entry_points: ["e"], repro_cmd: cmd, quantities: ["q"], unknowns: [] } })
  out.push({ ts: "aS", kind: "skill", agent: "research", id: "srw-api" })
  out.push({ ts: "aE", kind: "expectation", agent: "research", params: { log_path: log, expected: results[0], domain: "d", tol: 0.5 } })
  out.push({ ts: "aM", kind: "model", agent: "research", note: "the mechanism" })
  out.push({ ts: "aA", kind: "brief", agent: "research", params: { raw: "task", interpretation: "restate", success_criterion: "done", open_ended: false } })
  out.push({ ts: "aC", kind: "question", agent: "research", text: "which target?" })
  out.push({ ts: "aD", kind: "answer", via: "tool", agent: "research", text: "this one" })
  return out
}

test("denies an edit outside the project; allows inside (research is unconfined)", () => {
  const hooks = harness("/proj")
  const out = ev({ agent: "implementer", action: "edit", resources: ["../elsewhere/x.py"] })
  hooks.evaluate(out)
  expect(out.effect).toBe("deny")
  const ok = ev({ agent: "implementer", action: "edit", resources: ["topk-redo/spec.md"] })
  hooks.evaluate(ok)
  expect(ok.effect).toBeUndefined()
})

test("research is unconfined", () => {
  const hooks = harness("/proj")
  const out = ev({ agent: "research", action: "edit", resources: ["/home/other/x.py"] })
  hooks.evaluate(out)
  expect(out.effect).toBeUndefined()
})

test("spec gate: blocked before a spec exists, allowed after (research exempt)", () => {
  const root = mkd(join(tmpdir(), "rh-hook-"))
  const hooks = harness(root)

  const before = ev({ agent: "implementer", action: "edit", resources: ["src/x.py"] })
  hooks.evaluate(before)
  expect(before.effect).toBe("deny")

  const runBefore = ev({ agent: "implementer", action: "run", resources: ["python", "-c", "1"] })
  hooks.evaluate(runBefore)
  expect(runBefore.effect).toBe("deny") // run is gated too, not just edit

  const shBefore = ev({ agent: "implementer", action: "shell", resources: ["python"] })
  hooks.evaluate(shBefore)
  expect(shBefore.effect).toBe("deny") // shell is gated too

  const arch = ev({ agent: "research", action: "edit", resources: ["specs/t.md"] })
  hooks.evaluate(arch)
  expect(arch.effect).toBeUndefined()

  // bootstrap: a spec-first agent may write a *spec* file before a spec exists
  const boot = ev({ agent: "implementer", action: "edit", resources: ["specs/quad.md"] })
  hooks.evaluate(boot)
  expect(boot.effect).toBeUndefined()
  const code = ev({ agent: "implementer", action: "edit", resources: ["src/x.py"] })
  hooks.evaluate(code)
  expect(code.effect).toBe("deny")

  mkdirSync(join(root, "specs"))
  writeFileSync(join(root, "specs", "t.md"), "# spec")
  const afterFile = ev({ agent: "implementer", action: "edit", resources: ["src/x.py"] })
  hooks.evaluate(afterFile)
  expect(afterFile.effect).toBe("deny") // a spec *file* alone is not enough for another role
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  appendFileSync(join(root, ".research", "prov", "runs.jsonl"), JSON.stringify({ kind: "spec", agent: "research" }) + "\n")
  const after = ev({ agent: "implementer", action: "edit", resources: ["src/x.py"] })
  hooks.evaluate(after)
  expect(after.effect).toBeUndefined()
})

test("spec gate: a docs/design-notes.md does not open it; a recorded spec does", () => {
  const root = mkd(join(tmpdir(), "rh-spec-"))
  mkdirSync(join(root, "docs"))
  writeFileSync(join(root, "docs", "design-notes.md"), "x")
  const hooks = harness(root)
  const before = ev({ agent: "implementer", action: "edit", resources: ["src/x.py"] })
  hooks.evaluate(before)
  expect(before.effect).toBe("deny") // design-notes.md must not count

  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, ".research", "prov", "runs.jsonl"), JSON.stringify({ kind: "spec", agent: "research" }) + "\n")
  const after = ev({ agent: "implementer", action: "edit", resources: ["src/x.py"] })
  hooks.evaluate(after)
  expect(after.effect).toBeUndefined()
})

test("spec gate: a recorded spec freezes it against non-research edits", () => {
  const root = mkd(join(tmpdir(), "rh-frz-"))
  mkdirSync(join(root, "specs"))
  writeFileSync(join(root, "specs", "t.md"), "# spec")
  const hooks = harness(root)
  const impl = ev({ agent: "implementer", action: "edit", resources: ["specs/t.md"] })
  hooks.evaluate(impl)
  expect(impl.effect).toBe("deny") // frozen — only `research` may revise
  const arch = ev({ agent: "research", action: "edit", resources: ["specs/t.md"] })
  hooks.evaluate(arch)
  expect(arch.effect).toBeUndefined()
})

test("research may write after a PASS; implementer is re-gated by a stale spec", () => {
  const root = mkd(join(tmpdir(), "rh-draft-"))
  mkdirSync(join(root, "specs"))
  writeFileSync(join(root, "specs", "t.md"), "# spec")
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(
    join(root, ".research", "prov", "runs.jsonl"),
    [JSON.stringify({ ts: "2026-01-01T00:00:00Z", kind: "spec", agent: "research" }), JSON.stringify({ ts: "2026-01-01T00:00:01Z", kind: "verdict", pass: true, agent: "verifier" })].join("\n") + "\n",
  )
  const hooks = harness(root)
  const d = ev({ agent: "research", action: "edit", resources: ["docs/r.md"] })
  hooks.evaluate(d)
  expect(d.effect).toBeUndefined() // research writes the report; it is unconfined
  const impl = ev({ agent: "implementer", action: "edit", resources: ["src/x.py"] })
  hooks.evaluate(impl)
  expect(impl.effect).toBe("deny") // implementer uses hasCurrentSpec (spec is stale after the verdict)
})

test("a new spec file may be created after a prior task (not frozen)", () => {
  const root = mkd(join(tmpdir(), "rh-newspec-"))
  mkdirSync(join(root, "specs"))
  writeFileSync(join(root, "specs", "old.md"), "# old")
  const hooks = harness(root)
  const impl = ev({ agent: "implementer", action: "edit", resources: ["specs/new.md"] })
  hooks.evaluate(impl)
  expect(impl.effect).toBeUndefined() // doesn't exist yet -> not frozen; bootstrap
})

test("compound shell is asked; destructive run is asked", () => {
  const hooks = harness("/proj")
  const compound = ev({ agent: "research", action: "shell", resources: ["a", "b"] })
  hooks.evaluate(compound)
  expect(compound.effect).toBe("ask")
  const rm = ev({ agent: "research", action: "run", resources: ["rm", "-rf", "x"] })
  hooks.evaluate(rm)
  expect(rm.effect).toBe("ask")
})

test("research may run an inline command now it has a shell; a subagent keeps shell too", () => {
  const hooks = harness("/proj", { requireFrame: false, requireConfirm: false, requireSpec: false })
  const sh = ev({ agent: "research", action: "run", resources: ["sh", "-c", "echo 1"] })
  hooks.evaluate(sh)
  expect(sh.effect).toBeUndefined() // inline `-c` is allowed now
  const py = ev({ agent: "research", action: "run", resources: ["python3", "-c", "print(1)"] })
  hooks.evaluate(py)
  expect(py.effect).toBeUndefined()
  const ok = ev({ agent: "research", action: "run", resources: ["python3", "x.py"] })
  hooks.evaluate(ok)
  expect(ok.effect).toBeUndefined()
  const impl = ev({ agent: "implementer", action: "run", resources: ["bash", "-lc", "true"] })
  hooks.evaluate(impl)
  expect(impl.effect).toBeUndefined() // subagents keep shell (via run)
})

test("frame gate needs a *valid* frame (fields + a captured baseline run); confirm gate blocks the implementer", () => {
  const root = mkd(join(tmpdir(), "rh-frame-"))
  const hooks = harness(root, { requireFrame: true, requireConfirm: true })
  const arch = ev({ agent: "verifier", action: "edit", resources: ["specs/t.md"] })
  hooks.evaluate(arch)
  expect(arch.effect).toBe("deny")
  expect(String(arch.message)).toContain("frame")

  const prov = join(root, ".research", "prov", "runs.jsonl")
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "x"), "1")
  for (const r of baselineRecs(root, "c", [1, 1])) appendFileSync(prov, JSON.stringify(r) + "\n")
  // a bare frame with no fields does NOT open the gate
  appendFileSync(prov, JSON.stringify({ ts: "t0", kind: "frame" }) + "\n")
  const bare = ev({ agent: "verifier", action: "edit", resources: ["specs/t.md"] })
  hooks.evaluate(bare)
  expect(bare.effect).toBe("deny")
  // a valid frame but no captured run before it does NOT open the gate
  appendFileSync(prov, JSON.stringify({ ts: "t1", kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "c", result: "1", expected: "1", log: "x" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } }) + "\n")
  const noRun = ev({ agent: "verifier", action: "edit", resources: ["specs/t.md"] })
  hooks.evaluate(noRun)
  expect(noRun.effect).toBe("deny")
  // a lit note but still no captured run -> still denied
  appendFileSync(prov, JSON.stringify({ ts: "t2", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" }, note: "x" }) + "\n")
  appendFileSync(prov, JSON.stringify({ ts: "t2b", kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "c", result: "1", expected: "1", log: "x" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } }) + "\n")
  const noRun2 = ev({ agent: "verifier", action: "edit", resources: ["specs/t.md"] })
  hooks.evaluate(noRun2)
  expect(noRun2.effect).toBe("deny")
  // now a captured baseline run, then a valid frame -> gate opens
  appendFileSync(prov, JSON.stringify({ ts: "t3", kind: "run", log_path: "x", argv: ["c"], exit_code: 0 }) + "\n")
  appendFileSync(prov, JSON.stringify({ ts: "t4", kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "c", result: "1", expected: "1", log: "x" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } }) + "\n")
  const arch2 = ev({ agent: "verifier", action: "edit", resources: ["specs/t.md"] })
  hooks.evaluate(arch2)
  expect(arch2.effect).toBeUndefined()

  appendFileSync(prov, JSON.stringify({ ts: "t5", kind: "spec", agent: "research" }) + "\n")
  const impl = ev({ agent: "implementer", action: "edit", resources: ["src/x.py"] })
  hooks.evaluate(impl)
  expect(impl.effect).toBe("deny")
  expect(String(impl.message)).toContain("confirm")
  const implRun = ev({ agent: "implementer", action: "run", resources: ["true"] })
  hooks.evaluate(implRun)
  expect(implRun.effect).toBe("deny") // run is gated too, not just edit

  appendFileSync(prov, JSON.stringify({ ts: "t6", kind: "confirmed" }) + "\n")
  const impl2 = ev({ agent: "implementer", action: "edit", resources: ["src/x.py"] })
  hooks.evaluate(impl2)
  expect(impl2.effect).toBeUndefined()
})

test("a refuted verdict spends the frame — a new frame is required", () => {
  const root = mkd(join(tmpdir(), "rh-refute-"))
  const hooks = harness(root, { requireFrame: true })
  const prov = join(root, ".research", "prov", "runs.jsonl")
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "x"), "1")
  for (const r of baselineRecs(root, "c", [1, 1])) appendFileSync(prov, JSON.stringify(r) + "\n")
  const frame = { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "c", result: "1", expected: "1", log: "x" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" }
  for (const r of [
    { ts: "t0", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } },
    { ts: "t1", kind: "run", log_path: "x", argv: ["c"], exit_code: 0 },
    { ts: "t2", kind: "frame", params: frame },
    { ts: "t3", kind: "spec", agent: "research" },
  ])
    appendFileSync(prov, JSON.stringify(r) + "\n")
  const ok = ev({ agent: "implementer", action: "edit", resources: ["specs/t.md"] })
  hooks.evaluate(ok)
  expect(ok.effect).toBeUndefined()

  // an *unsound* refuted (candidate off the reference) does not conclude — frame kept
  appendFileSync(prov, JSON.stringify({ ts: "t3b", kind: "verdict", pass: false, claim: "refuted", agent: "verifier" }) + "\n")
  const unsound = ev({ agent: "implementer", action: "edit", resources: ["specs/t.md"] })
  hooks.evaluate(unsound)
  expect(unsound.effect).toBeUndefined() // still fixable — frame not spent

  // a *sound* refuted concludes the task: the frame is spent and a new frame is required
  appendFileSync(prov, JSON.stringify({ ts: "t4", kind: "verdict", pass: true, claim: "refuted", agent: "verifier" }) + "\n")
  const spent = ev({ agent: "implementer", action: "edit", resources: ["specs/t.md"] })
  hooks.evaluate(spent)
  expect(spent.effect).toBe("deny") // frame spent by the refutation

  // the new task needs fresh grounding (brief + question/answer + lit + baseline run)
  appendFileSync(prov, JSON.stringify({ ts: "t4c", kind: "brief", agent: "research", params: { raw: "t", interpretation: "i", success_criterion: "d", open_ended: false } }) + "\n")
  appendFileSync(prov, JSON.stringify({ ts: "t4d", kind: "question", agent: "research", text: "q" }) + "\n")
  appendFileSync(prov, JSON.stringify({ ts: "t4e", kind: "answer", via: "tool", agent: "research", text: "a" }) + "\n")
  appendFileSync(prov, JSON.stringify({ ts: "t5a", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } }) + "\n")
  appendFileSync(prov, JSON.stringify({ ts: "t5m", kind: "model", agent: "research", note: "revised mechanism" }) + "\n")
  appendFileSync(prov, JSON.stringify({ ts: "t5s", kind: "skill", agent: "research", id: "srw-api" }) + "\n")
  appendFileSync(prov, JSON.stringify({ ts: "t5r", kind: "recon", agent: "recon", params: { problem: "p", components: ["c"], entry_points: ["e"], repro_cmd: "c", quantities: ["q"], unknowns: [] } }) + "\n")
  appendFileSync(prov, JSON.stringify({ ts: "t5a2", kind: "expectation", agent: "research", params: { log_path: "x", expected: 1, domain: "d", tol: 0.5 } }) + "\n")
  appendFileSync(prov, JSON.stringify({ ts: "t5b", kind: "run", log_path: "x", argv: ["c"], exit_code: 0 }) + "\n")
  appendFileSync(prov, JSON.stringify({ ts: "t6", kind: "frame", params: frame }) + "\n")
  const reframed = ev({ agent: "implementer", action: "edit", resources: ["specs/t.md"] })
  hooks.evaluate(reframed)
  expect(reframed.effect).toBeUndefined()
})

test("an undetermined verdict (pass:true) keeps the frame; a refuted one spends it", () => {
  const root = mkd(join(tmpdir(), "rh-incon-"))
  const hooks = harness(root, { requireFrame: true })
  const prov = join(root, ".research", "prov", "runs.jsonl")
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "x"), "1")
  for (const r of baselineRecs(root, "c", [1, 1])) appendFileSync(prov, JSON.stringify(r) + "\n")
  const frame = { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "c", result: "1", expected: "1", log: "x" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" }
  for (const r of [
    { ts: "t0", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } },
    { ts: "t1", kind: "run", log_path: "x", argv: ["c"], exit_code: 0 },
    { ts: "t2", kind: "frame", params: frame },
    { ts: "t3", kind: "spec", agent: "research" },
  ])
    appendFileSync(prov, JSON.stringify(r) + "\n")
  appendFileSync(prov, JSON.stringify({ ts: "t4", kind: "verdict", pass: true, claim: "undetermined", agent: "verifier" }) + "\n")
  const kept = ev({ agent: "implementer", action: "edit", resources: ["specs/t.md"] })
  hooks.evaluate(kept)
  expect(kept.effect).toBeUndefined() // undetermined keeps the frame
})

test("a failed baseline run does not ground the frame", () => {
  const root = mkd(join(tmpdir(), "rh-basfail-"))
  const hooks = harness(root, { requireFrame: true })
  const prov = join(root, ".research", "prov", "runs.jsonl")
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "x"), "1")
  appendFileSync(prov, JSON.stringify({ ts: "t0", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } }) + "\n")
  appendFileSync(prov, JSON.stringify({ ts: "t1", kind: "run", log_path: "x", argv: ["c"], exit_code: 1 }) + "\n")
  appendFileSync(prov, JSON.stringify({ ts: "t2", kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "c", result: "1", expected: "1", log: "x" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } }) + "\n")
  const a = ev({ agent: "implementer", action: "edit", resources: ["specs/t.md"] })
  hooks.evaluate(a)
  expect(a.effect).toBe("deny")
})

test("baseline grounding: argv must run the cmd, and the result must appear in the log", () => {
  const root = mkd(join(tmpdir(), "rh-ground-"))
  const hooks = harness(root, { requireFrame: true })
  const prov = join(root, ".research", "prov", "runs.jsonl")
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "bench.log"), "accuracy 0.9")
  const lit = { ts: "t0", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } }
  const frame = (result: string) => ({ ts: "t2", kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "python bench.py", result, expected: result, log: "bench.log" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  const base = baselineRecs(root, "python bench.py", [0.9, 0.9], "bench.log")
  const write = (recs: any[]) => writeFileSync(prov, [...base, ...recs].map((r) => JSON.stringify(r)).join("\n") + "\n")
  const gate = () => {
    const e = ev({ agent: "implementer", action: "edit", resources: ["specs/t.md"] })
    hooks.evaluate(e)
    return e.effect
  }
  // argv `python` never runs `python bench.py`
  write([lit, { ts: "t1", kind: "run", log_path: "bench.log", argv: ["python"], exit_code: 0 }, frame("0.9")])
  expect(gate()).toBe("deny")
  // argv runs the script, but the log lacks the recorded result
  write([lit, { ts: "t1", kind: "run", log_path: "bench.log", argv: ["python", "bench.py"], exit_code: 0 }, frame("0.95")])
  expect(gate()).toBe("deny")
  // argv runs it and the log contains the result
  write([lit, { ts: "t1", kind: "run", log_path: "bench.log", argv: ["python", "bench.py"], exit_code: 0 }, frame("0.9")])
  expect(gate()).toBeUndefined()
})

test("a lit note without a summary does not ground the frame", () => {
  const root = mkd(join(tmpdir(), "rh-litsum-"))
  const hooks = harness(root, { requireFrame: true })
  const prov = join(root, ".research", "prov", "runs.jsonl")
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "bench.log"), "0.9")
  const frame = { ts: "t2", kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "python bench.py", result: "0.9", expected: "0.9", log: "bench.log" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } }
  const base = baselineRecs(root, "python bench.py", [0.9, 0.9], "bench.log")
  const write = (lit: any) =>
    writeFileSync(prov, [...base, lit, { ts: "t1", kind: "run", log_path: "bench.log", argv: ["python", "bench.py"], exit_code: 0 }, frame].map((r) => JSON.stringify(r)).join("\n") + "\n")
  const gate = () => {
    const e = ev({ agent: "implementer", action: "edit", resources: ["specs/t.md"] })
    hooks.evaluate(e)
    return e.effect
  }
  write({ ts: "t0", kind: "lit", agent: "recon", params: { sources: ["s"] } }) // citations but no findings
  expect(gate()).toBe("deny")
  write({ ts: "t0", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "findings" } })
  expect(gate()).toBeUndefined()
  // sources and summary split across two records still deny (must be on the same note)
  writeFileSync(
    prov,
    [...base, { ts: "t0a", kind: "lit", agent: "recon", params: { sources: ["s"] } }, { ts: "t0b", kind: "lit", agent: "recon", params: { summary: "findings" } }, { ts: "t1", kind: "run", log_path: "bench.log", argv: ["python", "bench.py"], exit_code: 0 }, frame].map((r) => JSON.stringify(r)).join("\n") + "\n",
  )
  expect(gate()).toBe("deny")
})

test("a model note is required before the frame", () => {
  const root = mkd(join(tmpdir(), "rh-model-"))
  const hooks = harness(root, { requireFrame: true })
  const prov = join(root, ".research", "prov", "runs.jsonl")
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "bench.log"), "0.9")
  const frame = { ts: "t2", kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "python bench.py", result: "0.9", expected: "0.9", log: "bench.log" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } }
  const base = baselineRecs(root, "python bench.py", [0.9, 0.9], "bench.log").filter((r) => r.kind !== "model")
  const lit = { ts: "t0", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "f" } }
  const run = { ts: "t1", kind: "run", log_path: "bench.log", argv: ["python", "bench.py"], exit_code: 0 }
  const write = (extra: any[]) => writeFileSync(prov, [...base, lit, run, ...extra, frame].map((r) => JSON.stringify(r)).join("\n") + "\n")
  const gate = () => {
    const e = ev({ agent: "implementer", action: "edit", resources: ["specs/t.md"] })
    hooks.evaluate(e)
    return e.effect
  }
  write([])
  expect(gate()).toBe("deny") // no model note
  write([{ ts: "t1b", kind: "model", agent: "research", note: "the mechanism" }])
  expect(gate()).toBeUndefined()
})

test("baseline.result must be numeric and match a number in the log (not a substring)", () => {
  const root = mkd(join(tmpdir(), "rh-num-"))
  const hooks = harness(root, { requireFrame: true })
  const prov = join(root, ".research", "prov", "runs.jsonl")
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "bench.log"), "baseline 0.5")
  const lit = { ts: "t0", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } }
  const run = { ts: "t1", kind: "run", log_path: "bench.log", argv: ["python", "bench.py"], exit_code: 0 }
  const frame = (result: string) => ({ ts: "t2", kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "python bench.py", result, expected: result, log: "bench.log" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  const base = baselineRecs(root, "python bench.py", [0.5, 0.5], "bench.log")
  const write = (recs: any[]) => writeFileSync(prov, [...base, ...recs].map((r) => JSON.stringify(r)).join("\n") + "\n")
  const gate = () => {
    const e = ev({ agent: "implementer", action: "edit", resources: ["specs/t.md"] })
    hooks.evaluate(e)
    return e.effect
  }
  write([lit, run, frame("0")])
  expect(gate()).toBe("deny") // "0" is a substring of "0.5" but not the number
  write([lit, run, frame("5")])
  expect(gate()).toBe("deny")
  write([lit, run, frame("baseline")])
  expect(gate()).toBe("deny") // non-numeric
  write([lit, run, frame("0.5")])
  expect(gate()).toBeUndefined()
})

test("logHasNumber is targeted: a seed/timestamp fragment can't stand in for the result", () => {
  const root = mkd(join(tmpdir(), "rh-tag-"))
  const hooks = harness(root, { requireFrame: true })
  const prov = join(root, ".research", "prov", "runs.jsonl")
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  const lit = { ts: "t0", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } }
  const run = { ts: "t1", kind: "run", log_path: "bench.log", argv: ["python", "bench.py"], exit_code: 0 }
  const frame = (result: string) => ({ ts: "t2", kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "python bench.py", result, expected: result, log: "bench.log" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } })
  const base = baselineRecs(root, "python bench.py", [0.5, 0.5], "bench.log")
  const write = (recs: any[]) => writeFileSync(prov, [...base, ...recs].map((r) => JSON.stringify(r)).join("\n") + "\n")
  const gate = () => {
    const e = ev({ agent: "implementer", action: "edit", resources: ["specs/t.md"] })
    hooks.evaluate(e)
    return e.effect
  }
  // the log echoes the seed; "0" must not pass as the result
  writeFileSync(join(root, "bench.log"), "baseline 0.5 seed 0")
  write([lit, run, frame("0")])
  expect(gate()).toBe("deny")
  write([lit, run, frame("0.5")])
  expect(gate()).toBeUndefined()
  // a timestamped log: the year must not pass
  writeFileSync(join(root, "bench.log"), "2026-12-10T04:51:21Z baseline 0.5")
  write([lit, run, frame("2026")])
  expect(gate()).toBe("deny")
  write([lit, run, frame("0.5")])
  expect(gate()).toBeUndefined()
})

test("the baseline must be replicated (>=2 seeds), not a single run", () => {
  const root = mkd(join(tmpdir(), "rh-baserep-"))
  const hooks = harness(root, { requireFrame: true })
  const prov = join(root, ".research", "prov", "runs.jsonl")
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "x"), "1")
  const frame = { ts: "t2", kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "c", result: "1", expected: "1", log: "x" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } }
  const put = (recs: any[]) => writeFileSync(prov, recs.map((r) => JSON.stringify(r)).join("\n") + "\n")
  const gate = () => {
    const e = ev({ agent: "implementer", action: "edit", resources: ["specs/t.md"] })
    hooks.evaluate(e)
    return e.effect
  }
  // lit + one run, but no `baseline` record
  put([{ ts: "t0", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } }, { ts: "t1", kind: "run", log_path: "x", argv: ["c"], exit_code: 0 }, frame])
  expect(gate()).toBe("deny")
  // add a replicated baseline -> allowed
  put([{ ts: "t0", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } }, { ts: "t1", kind: "run", log_path: "x", argv: ["c"], exit_code: 0 }, ...baselineRecs(root, "c", [1, 1]), frame])
  expect(gate()).toBeUndefined()
})

test("front half: a brief is required, an open question blocks, and the target must be confirmed", () => {
  const root = mkd(join(tmpdir(), "rh-front-"))
  const hooks = harness(root, { requireFrame: true, requireTargetConfirm: true })
  const prov = join(root, ".research", "prov", "runs.jsonl")
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "x"), "1")
  const put = (recs: any[]) => writeFileSync(prov, recs.map((r) => JSON.stringify(r)).join("\n") + "\n")
  const gate = () => {
    const e = ev({ agent: "implementer", action: "edit", resources: ["specs/t.md"] })
    hooks.evaluate(e)
    return e.effect
  }
  const frame = { ts: "t2", kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "c", result: "1", expected: "1", log: "x" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } }
  const base = [{ ts: "t0", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } }, { ts: "t1", kind: "run", log_path: "x", argv: ["c"], exit_code: 0 }, ...baselineRecs(root, "c", [1, 1])]
  const q = { ts: "t1c", kind: "question", agent: "research", text: "which target?" }
  const a = { ts: "t1d", kind: "answer", via: "tool", agent: "research", text: "this one" }
  // no brief -> deny
  put([...base.filter((r) => r.kind !== "brief"), frame])
  expect(gate()).toBe("deny")
  // brief, but an unanswered question -> deny
  put([...base, q, frame])
  expect(gate()).toBe("deny")
  // answered, but no critique / target-confirmation -> deny
  put([...base, q, a, frame])
  expect(gate()).toBe("deny")
  // target question not yet answered -> deny
  put([...base, q, a, frame, { ts: "t3", kind: "critique", agent: "recon", note: "x" }, { ts: "t3b", kind: "question", agent: "research", text: "target?" }, { ts: "t4", kind: "target_confirmed", agent: "research" }])
  expect(gate()).toBe("deny")
  // critique + target question + its answer + user confirmation -> allow
  put([...base, q, a, frame, { ts: "t3", kind: "critique", agent: "recon", note: "x" }, { ts: "t3b", kind: "question", agent: "research", text: "target?" }, { ts: "t3c", kind: "answer", via: "tool", agent: "research", text: "y" }, { ts: "t4", kind: "target_confirmed", agent: "research" }])
  expect(gate()).toBeUndefined()
})

test("the frame needs a real question (a tool-origin query), not just an answer", () => {
  const root = mkd(join(tmpdir(), "rh-req-"))
  const hooks = harness(root, { requireFrame: true })
  const prov = join(root, ".research", "prov", "runs.jsonl")
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "x"), "1")
  const put = (recs: any[]) => writeFileSync(prov, recs.map((r) => JSON.stringify(r)).join("\n") + "\n")
  const gate = () => {
    const e = ev({ agent: "implementer", action: "edit", resources: ["specs/t.md"] })
    hooks.evaluate(e)
    return e.effect
  }
  const frame = { ts: "t2", kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "c", result: "1", expected: "1", log: "x" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } }
  const lit = { ts: "t0", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } }
  const run = { ts: "t1", kind: "run", log_path: "x", argv: ["c"], exit_code: 0 }
  const base = baselineRecs(root, "c", [1, 1])
  // only an answer (no question) -> deny
  put([...base.filter((r) => r.kind !== "question"), lit, run, frame])
  expect(gate()).toBe("deny")
  // with the question + answer -> allow
  put([...base, lit, run, frame])
  expect(gate()).toBeUndefined()
})

test("each question needs its own answer (one answer does not close two)", () => {
  const root = mkd(join(tmpdir(), "rh-1to1-"))
  const hooks = harness(root, { requireFrame: true })
  const prov = join(root, ".research", "prov", "runs.jsonl")
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "x"), "1")
  const put = (recs: any[]) => writeFileSync(prov, recs.map((r) => JSON.stringify(r)).join("\n") + "\n")
  const gate = () => {
    const e = ev({ agent: "implementer", action: "edit", resources: ["specs/t.md"] })
    hooks.evaluate(e)
    return e.effect
  }
  const frame = { ts: "t2", kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "c", result: "1", expected: "1", log: "x" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } }
  const lit = { ts: "t0", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } }
  const run = { ts: "t1", kind: "run", log_path: "x", argv: ["c"], exit_code: 0 }
  const q2 = { ts: "t1c", kind: "question", agent: "research", text: "second?" }
  const base = baselineRecs(root, "c", [1, 1])
  put([...base, lit, run, q2, frame])
  expect(gate()).toBe("deny")
  put([...base, lit, run, q2, { ts: "t1d", kind: "answer", via: "tool", agent: "research", text: "x" }, frame])
  expect(gate()).toBeUndefined()
})

test("the answer must be tool-origin (the tool records the user's reply)", () => {
  const root = mkd(join(tmpdir(), "rh-ansvia-"))
  const hooks = harness(root, { requireFrame: true })
  const prov = join(root, ".research", "prov", "runs.jsonl")
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "x"), "1")
  const put = (recs: any[]) => writeFileSync(prov, recs.map((r) => JSON.stringify(r)).join("\n") + "\n")
  const gate = () => {
    const e = ev({ agent: "implementer", action: "edit", resources: ["specs/t.md"] })
    hooks.evaluate(e)
    return e.effect
  }
  const frame = { ts: "t2", kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "c", result: "1", expected: "1", log: "x" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } }
  const lit = { ts: "t0", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } }
  const run = { ts: "t1", kind: "run", log_path: "x", argv: ["c"], exit_code: 0 }
  const baseNoAns = baselineRecs(root, "c", [1, 1]).filter((r) => r.kind !== "answer")
  put([...baseNoAns, lit, run, { ts: "t1d", kind: "answer", agent: "research", text: "x" }, frame])
  expect(gate()).toBe("deny") // hand-written answer (no via) does not count
  put([...baseNoAns, lit, run, { ts: "t1d", kind: "answer", via: "tool", agent: "research", text: "x" }, frame])
  expect(gate()).toBeUndefined()
})

test("the literature must be authored by recon, not self-recorded", () => {
  const root = mkd(join(tmpdir(), "rh-litby-"))
  const hooks = harness(root, { requireFrame: true })
  const prov = join(root, ".research", "prov", "runs.jsonl")
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "x"), "1")
  const put = (recs: any[]) => writeFileSync(prov, recs.map((r) => JSON.stringify(r)).join("\n") + "\n")
  const gate = () => {
    const e = ev({ agent: "implementer", action: "edit", resources: ["specs/t.md"] })
    hooks.evaluate(e)
    return e.effect
  }
  const frame = { ts: "t2", kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "c", result: "1", expected: "1", log: "x" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } }
  const run = { ts: "t1", kind: "run", log_path: "x", argv: ["c"], exit_code: 0 }
  put([...baselineRecs(root, "c", [1, 1]), { ts: "t0", kind: "lit", agent: "research", params: { sources: ["s"], summary: "s" } }, run, frame])
  expect(gate()).toBe("deny")
  put([...baselineRecs(root, "c", [1, 1]), { ts: "t0", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } }, run, frame])
  expect(gate()).toBeUndefined()
})

test("a question without text does not count", () => {
  const root = mkd(join(tmpdir(), "rh-qtext-"))
  const hooks = harness(root, { requireFrame: true })
  const prov = join(root, ".research", "prov", "runs.jsonl")
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "x"), "1")
  const put = (recs: any[]) => writeFileSync(prov, recs.map((r) => JSON.stringify(r)).join("\n") + "\n")
  const gate = () => {
    const e = ev({ agent: "implementer", action: "edit", resources: ["specs/t.md"] })
    hooks.evaluate(e)
    return e.effect
  }
  const frame = { ts: "t2", kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "c", result: "1", expected: "1", log: "x" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } }
  const lit = { ts: "t0", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } }
  const run = { ts: "t1", kind: "run", log_path: "x", argv: ["c"], exit_code: 0 }
  const noQ = baselineRecs(root, "c", [1, 1]).filter((r) => r.kind !== "question" && r.kind !== "answer")
  put([...noQ, lit, run, { ts: "t1c", kind: "question", agent: "research", text: "" }, { ts: "t1d", kind: "answer", via: "tool", agent: "research", text: "x" }, frame])
  expect(gate()).toBe("deny")
})

test("an errored question does not wedge the frame (a good reply still opens it)", () => {
  const root = mkd(join(tmpdir(), "rh-erroredq-"))
  const hooks = harness(root, { requireFrame: true })
  const prov = join(root, ".research", "prov", "runs.jsonl")
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "x"), "1")
  const put = (recs: any[]) => writeFileSync(prov, recs.map((r) => JSON.stringify(r)).join("\n") + "\n")
  const gate = () => {
    const e = ev({ agent: "implementer", action: "edit", resources: ["specs/t.md"] })
    hooks.evaluate(e)
    return e.effect
  }
  const frame = { ts: "t2", kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "c", result: "1", expected: "1", log: "x" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } }
  const lit = { ts: "t0", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } }
  const run = { ts: "t1", kind: "run", log_path: "x", argv: ["c"], exit_code: 0 }
  const bad = [
    { ts: "t1a", kind: "question", agent: "research", text: "errored?" },
    { ts: "t1b", kind: "answer", via: "tool", agent: "research", text: "(question error)" },
  ]
  put([...baselineRecs(root, "c", [1, 1]), lit, run, ...bad, frame])
  expect(gate()).toBeUndefined()
})

test("an `assumed` reply closes an errored question (the headless escape)", () => {
  const root = mkd(join(tmpdir(), "rh-assumed-"))
  const hooks = harness(root, { requireFrame: true })
  const prov = join(root, ".research", "prov", "runs.jsonl")
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "x"), "1")
  const put = (recs: any[]) => writeFileSync(prov, recs.map((r) => JSON.stringify(r)).join("\n") + "\n")
  const gate = () => {
    const e = ev({ agent: "implementer", action: "edit", resources: ["specs/t.md"] })
    hooks.evaluate(e)
    return e.effect
  }
  const frame = { ts: "t2", kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "c", result: "1", expected: "1", log: "x" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } }
  const lit = { ts: "t0", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } }
  const run = { ts: "t1", kind: "run", log_path: "x", argv: ["c"], exit_code: 0 }
  const bad = [
    { ts: "t1a", kind: "question", agent: "research", text: "errored?" },
    { ts: "t1b", kind: "answer", via: "tool", agent: "research", text: "(question error)" },
    { ts: "t1c", kind: "answer", via: "assumed", agent: "research", text: "assume this" },
  ]
  put([...baselineRecs(root, "c", [1, 1]), lit, run, ...bad, frame])
  expect(gate()).toBeUndefined()
})

test("the question tool records a question and captures the reply as a tool-origin answer", () => {
  const root = mkd(join(tmpdir(), "rh-capture-"))
  const hooks = harness(root)
  hooks["tool.execute.before"]({ tool: "question", agent: "research", input: { question: "which target?" } })
  hooks["tool.execute.after"]({ tool: "question", agent: "research", status: "completed", result: { content: "make it faster" } })
  const recs = readFileSync(join(root, ".research", "prov", "runs.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l))
  expect(recs.some((r) => r.kind === "question" && r.agent === "research")).toBe(true)
  const ans = recs.find((r) => r.kind === "answer")
  expect(ans?.via).toBe("tool")
  expect(String(ans?.text)).toContain("faster")
})

test("a frame must carry alternatives (the search)", () => {
  const root = mkd(join(tmpdir(), "rh-alt-"))
  const hooks = harness(root, { requireFrame: true })
  const prov = join(root, ".research", "prov", "runs.jsonl")
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "x"), "1")
  for (const r of baselineRecs(root, "c", [1, 1])) appendFileSync(prov, JSON.stringify(r) + "\n")
  appendFileSync(prov, JSON.stringify({ ts: "t0", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } }) + "\n")
  appendFileSync(prov, JSON.stringify({ ts: "t1", kind: "run", log_path: "x", argv: ["c"], exit_code: 0 }) + "\n")
  const base = { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "c", result: "1", expected: "1", log: "x" }, milestones: ["m"], direction: "higher" }
  const gate = () => {
    const e = ev({ agent: "implementer", action: "edit", resources: ["specs/t.md"] })
    hooks.evaluate(e)
    return e.effect
  }
  appendFileSync(prov, JSON.stringify({ ts: "t2", kind: "frame", params: base }) + "\n")
  expect(gate()).toBe("deny")
  appendFileSync(prov, JSON.stringify({ ts: "t3", kind: "frame", params: { ...base, alternatives: ["a"] } }) + "\n")
  expect(gate()).toBe("deny") // a single alternative is not a search
  appendFileSync(prov, JSON.stringify({ ts: "t4", kind: "frame", params: { ...base, alternatives: ["a", "b"] } }) + "\n")
  expect(gate()).toBeUndefined()
})

test("research may write after a PASS (frame gate carve-out, no deadlock)", () => {
  const root = mkd(join(tmpdir(), "rh-draftframe-"))
  const hooks = harness(root, { requireFrame: true })
  const prov = join(root, ".research", "prov", "runs.jsonl")
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "x"), "1")
  for (const r of baselineRecs(root, "c", [1, 1])) appendFileSync(prov, JSON.stringify(r) + "\n")
  const frame = { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "c", result: "1", expected: "1", log: "x" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" }
  appendFileSync(prov, JSON.stringify({ ts: "t-1", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } }) + "\n")
  appendFileSync(prov, JSON.stringify({ ts: "t0", kind: "run", log_path: "x", argv: ["c"], exit_code: 0 }) + "\n")
  appendFileSync(prov, JSON.stringify({ ts: "t1", kind: "frame", params: frame }) + "\n")
  appendFileSync(prov, JSON.stringify({ ts: "t2", kind: "spec", agent: "research" }) + "\n")
  // PASS after the frame -> the frame is now "not current", but `research` may still write
  appendFileSync(prov, JSON.stringify({ ts: "t3", kind: "verdict", pass: true, agent: "verifier" }) + "\n")
  const d = ev({ agent: "research", action: "edit", resources: ["docs/writeup.md"] })
  hooks.evaluate(d)
  expect(d.effect).toBeUndefined()
})

test("role_write_roots restricts a role to named top-level dirs", () => {
  const root = mkd(join(tmpdir(), "rh-role-"))
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  appendFileSync(join(root, ".research", "prov", "runs.jsonl"), JSON.stringify({ kind: "spec", agent: "research" }) + "\n")
  const hooks = harness(root, {}, { roleWriteRoots: { implementer: ["src"] } })
  const bad = ev({ agent: "implementer", action: "edit", resources: ["vendor/x.py"] })
  hooks.evaluate(bad)
  expect(bad.effect).toBe("deny")
  const ok = ev({ agent: "implementer", action: "edit", resources: ["src/x.py"] })
  hooks.evaluate(ok)
  expect(ok.effect).toBeUndefined()
})

test("isDoneVerdict: only a positive pass or a sound refutation is terminal", () => {
  const v = (claim: string, pass: boolean) => ({ kind: "verdict", agent: "verifier", pass, claim })
  expect(isDoneVerdict(v("supported", true))).toBe(true)
  expect(isDoneVerdict(v("reproduced", true))).toBe(true)
  expect(isDoneVerdict(v("refuted", true))).toBe(true)
  expect(isDoneVerdict(v("undetermined", true))).toBe(false) // keep replicating
  expect(isDoneVerdict(v("refuted", false))).toBe(false) // unsound — fix it
})

test("verifier keeps write-capable tools (it writes the cross-check)", () => {
  const hooks = harness("/proj")
  const tools = { read: {}, write: {}, edit: {}, patch: {}, multiedit: {}, run: {}, verdict: {} }
  hooks.context({ agent: "verifier", tools })
  expect(Object.keys(tools)).toEqual(["read", "write", "edit", "patch", "multiedit", "run", "verdict"])
})

test("pipefail is injected (shell event has no agent)", () => {
  const hooks = harness("/proj")
  const r = { shell: "/bin/bash", command: "a | b" }
  hooks["create.before"](r)
  expect(r.command).toBe("set -o pipefail; a | b")
  const already = { shell: "/bin/bash", command: "set -o pipefail; a | b" }
  hooks["create.before"](already)
  expect(already.command).toBe("set -o pipefail; a | b") // not double-injected
})

test("logConfirms prefers a tagged number, else the last number", () => {
  const root = mkd(join(tmpdir(), "rh-conf-"))
  const lp = join(root, "x.log")
  writeFileSync(lp, "seed 1 result=5.0\n")
  expect(logConfirms(root, lp, 5.0, 0.01)).toBe(true)
  expect(logConfirms(root, lp, 1.0, 0.01)).toBe(false) // the tagged 5, not the seed echo 1
  writeFileSync(lp, "noise 9\nvalue 5.0\n")
  expect(logConfirms(root, lp, 5.0, 0.01)).toBe(true)
  expect(logConfirms(root, lp, 9.0, 0.01)).toBe(false)
  writeFileSync(lp, "noise 9\nlast 5.0\n") // untagged -> last number
  expect(logConfirms(root, lp, 5.0, 0.01)).toBe(true)
  expect(logConfirms(root, lp, 9.0, 0.01)).toBe(false)
  expect(logConfirms(root, join(root, "missing.log"), 5.0, 0.01)).toBe(false)
})

test("logHasNumber reads a tagged value, else the last number", () => {
  const root = mkd(join(tmpdir(), "rh-hasnum-"))
  const lp = join(root, "x.log")
  writeFileSync(lp, "seed 1 result=5.0")
  expect(logHasNumber(root, lp, 5.0)).toBe(true)
  expect(logHasNumber(root, lp, 1.0)).toBe(false)
  writeFileSync(lp, "a 9\nb 5.0")
  expect(logHasNumber(root, lp, 5.0)).toBe(true) // last number
  expect(logHasNumber(root, lp, 9.0)).toBe(false)
})

test("logHasNumberWithin accepts any number within tolerance", () => {
  const root = mkd(join(tmpdir(), "rh-hasnumw-"))
  const lp = join(root, "x.log")
  writeFileSync(lp, "a 1 b 5.0 c 9")
  expect(logHasNumberWithin(root, lp, 5.0, 0.1)).toBe(true)
  expect(logHasNumberWithin(root, lp, 5.05, 0.1)).toBe(true)
  expect(logHasNumberWithin(root, lp, 5.5, 0.1)).toBe(false)
})

test("research may write with a spec *file* (after verify)", () => {
  const root = mkd(join(tmpdir(), "rh-drafter-"))
  mkdirSync(join(root, "specs"))
  writeFileSync(join(root, "specs", "t.md"), "# spec")
  const hooks = harness(root)
  const d = ev({ agent: "research", action: "edit", resources: ["docs/report.md"] })
  hooks.evaluate(d)
  expect(d.effect).toBeUndefined()
})

test("the tool hook records a question and its tool-origin answer", () => {
  const root = mkd(join(tmpdir(), "rh-qcap-"))
  const hooks = harness(root)
  hooks["tool.execute.before"]({ agent: "research", tool: "question", input: { question: "which?" } })
  hooks["tool.execute.after"]({ agent: "research", tool: "question", status: "completed", result: { content: "this one" } })
  const recs = readFileSync(join(root, ".research", "prov", "runs.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l))
  expect(recs.find((r) => r.kind === "question")?.text).toBe("which?")
  expect(recs.find((r) => r.kind === "answer")?.via).toBe("tool")
})

test("the context hook hides harness tools from non-research agents", () => {
  const hooks = harness("/proj")
  const t1: any = { run: {}, log: {}, read: {} }
  hooks.context({ agent: "build", tools: t1 })
  expect(t1.run).toBeUndefined()
  expect(t1.read).toBeDefined()
  const t2: any = { write: {}, edit: {}, read: {} }
  hooks.context({ agent: "verifier", tools: t2 })
  expect(t2.write).toBeDefined() // verifier writes the cross-check
  expect(t2.read).toBeDefined()
})

test("the shell hook injects pipefail once", () => {
  const hooks = harness("/proj")
  const e: any = { shell: "bash", command: "a | b" }
  hooks["create.before"](e)
  expect(e.command).toBe("set -o pipefail; a | b")
  const e2: any = { shell: "bash", command: "set -o pipefail; a | b" }
  hooks["create.before"](e2)
  expect(e2.command).toBe("set -o pipefail; a | b")
})

test("logHasNumber/logHasNumberWithin return false for a missing file", () => {
  const root = mkd(join(tmpdir(), "rh-miss-"))
  expect(logHasNumber(root, "nope.log", 1)).toBe(false)
  expect(logHasNumberWithin(root, "nope.log", 1, 1)).toBe(false)
})

test("argvMatches keeps a space-containing argument as one token (array cmd)", () => {
  // An argv array must not be flattened to a string and re-split: `python -c "…"`
  // has a 3-token argv, but joining+splitting yields 5, so it never matched.
  const cmd = ["python", "-c", "import sys; print(1)"]
  expect(argvMatches(cmd, ["python", "-c", "import sys; print(1)"])).toBe(true)
  expect(argvMatches(cmd, ["python", "-c", "import sys; print(2)"])).toBe(false)
  // A string cmd still splits (legacy), and basename-equal tokens still match.
  expect(argvMatches("python bench.py", ["/usr/bin/python", "bench.py"])).toBe(true)
})

test("the frame needs a recon map and a pre-run baseline prediction", () => {
  const root = mkd(join(tmpdir(), "rh-recon-"))
  const hooks = harness(root, { requireFrame: true })
  const prov = join(root, ".research", "prov", "runs.jsonl")
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(join(root, "x"), "1")
  const recs = baselineRecs(root, "c", [1, 1])
  const lit = { ts: "t0", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } }
  const run = { ts: "t1", kind: "run", log_path: "x", argv: ["c"], exit_code: 0 }
  const frame = { ts: "t2", kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "c", result: "1", expected: "1", log: "x" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } }
  const write = (rs: any[]) => writeFileSync(prov, rs.map((r) => JSON.stringify(r)).join("\n") + "\n")
  const gate = () => {
    const e = ev({ agent: "implementer", action: "edit", resources: ["specs/t.md"] })
    hooks.evaluate(e)
    return e.effect
  }
  write([lit, ...recs, run, frame])
  expect(gate()).toBeUndefined()
  write([lit, ...recs.filter((r) => r.kind !== "recon"), run, frame])
  expect(gate()).toBe("deny") // no recon map
  write([lit, ...recs.filter((r) => r.kind !== "expectation"), run, frame])
  expect(gate()).toBe("deny") // baseline not predicted
})

test("the framing critique must be independent (not authored by research)", () => {
  const base = [
    { ts: "t0", kind: "frame" },
    { ts: "t2", kind: "question", agent: "research", text: "target?" },
    { ts: "t3", kind: "answer", via: "tool", agent: "research", text: "yes" },
    { ts: "t4", kind: "target_confirmed", agent: "research" },
  ]
  const withCrit = (agent: string) => [...base, { ts: "t1", kind: "critique", agent, note: "x" }]
  expect(targetProblem(withCrit("research"), "t0")).toMatch(/independent critique/)
  expect(targetProblem(withCrit("verifier"), "t0")).toBeNull()
})

test("the frame requires a skill to have been loaded (domain skills pulled in)", () => {
  const root = mkd(join(tmpdir(), "rh-skillgate-"))
  writeFileSync(join(root, "x"), "1")
  const base = baselineRecs(root, "c", [1, 1], "x").filter((r) => r.kind !== "skill")
  const frame = { ts: "t9", kind: "frame", params: { gap: "g", novelty: "n", sources: ["s"], hypothesis: "h", falsification: "f", baseline: { cmd: "c", result: "1", expected: "1", log: "x" }, milestones: ["m"], alternatives: ["a", "b"], direction: "higher" } }
  const recs = [...base, { ts: "t1", kind: "lit", agent: "recon", params: { sources: ["s"], summary: "s" } }, { ts: "t3", kind: "run", log_path: "x", argv: ["c"], exit_code: 0 }, frame]
  expect(frameProblem(recs, frame, "", root)).toMatch(/no skill loaded/)
  expect(frameProblem([...recs, { ts: "t4", kind: "skill", agent: "research", id: "srw-api" }], frame, "", root)).toBeNull()
  // an injected skill (research-loop) does not count
  expect(frameProblem([...recs, { ts: "t4", kind: "skill", agent: "research", id: "research-loop" }], frame, "", root)).toMatch(/no skill loaded/)
})
