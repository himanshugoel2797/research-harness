// Enforcement hooks. Everything the model cannot self-apply lives here.

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"

import type { ResearchConfig } from "./config"
import { isWithinWriteRoots, writeScopeHint } from "./paths"

export const RESEARCH_AGENTS = new Set([
  "research",
  "architect",
  "recon",
  "checker",
  "adversary",
  "scout",
  "recon",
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

// These roles must not write until the front half is framed (literature + gap +
// hypothesis + baseline + decomposition) — the research agent `record`s it.
const FRAME_FIRST_AGENTS = new Set(["architect", "implementer", "checker", "drafter"])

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
export const lastTs = (recs: any[], pred: (r: any) => boolean) =>
  recs.filter(pred).map((r) => String(r.ts ?? "")).sort().at(-1) ?? ""

/**
 * Is there a spec *recorded* for the current task? A spec file alone (e.g. a stray
 * `specs/notes.md`) does not open the code gate for other roles — the architect must
 * `record({kind:"spec"})`. (The drafter, which runs after verify, may use `hasSpec`.)
 */
function hasCurrentSpec(root: string, stateDir: string): boolean {
  const recs = readProv(root, stateDir)
  const lastDoneTs = lastDone(recs)
  const specs = recs.filter((r) => r.kind === "spec")
  if (!lastDoneTs) return specs.length > 0
  return specs.some((r) => String(r.ts ?? "") >= lastDoneTs)
}

/** The spec gate: the drafter may write with any spec (it runs after verify). */
function specOk(agent: string, root: string, stateDir: string): boolean {
  return agent === "drafter" ? hasSpec(root, stateDir) : hasCurrentSpec(root, stateDir)
}

/** Fields a `frame` must carry to count (validated at `record` time too). */
export const FRAME_FIELDS = ["gap", "novelty", "sources", "hypothesis", "falsification", "baseline", "milestones", "alternatives", "direction"]

/** A frame is *valid* when every front-half field is present and non-empty. */
export function isFrame(r: any): boolean {
  const p = r?.params ?? {}
  const nonEmpty = (v: any) => {
    if (v == null) return false
    if (typeof v === "string") return v.trim().length > 0
    if (Array.isArray(v)) return v.length > 0 && v.every((x) => x != null && (typeof x !== "string" || x.trim().length > 0))
    if (typeof v === "object") return Object.keys(v).length > 0
    return true
  }
  if (!FRAME_FIELDS.every((k) => nonEmpty(p[k]))) return false
  // `alternatives` is the search: name at least two candidate approaches (not one).
  const alt = p.alternatives
  return Array.isArray(alt) && alt.length >= 2 && alt.every((x: any) => typeof x === "string" && x.trim().length > 0)
}

const norm = (s: string) => s.trim().replace(/\s+/g, " ")

const claimOf = (r: any) => String(r.claim ?? r.params?.claim ?? "")

/** A verdict that *concludes the task*: a positive pass (supported/reproduced) or a
 *  *sound* refutation (`pass` true). An `undetermined` (underpowered) or unsound
 *  refutation is not terminal — the frame is kept and the hypothesis replicated. This
 *  is both the completion signal and the task boundary (`lastDone`). */
export const isDoneVerdict = (r: any) =>
  r.kind === "verdict" &&
  r.agent === "verifier" &&
  (r.pass ?? r.params?.pass) === true &&
  claimOf(r) !== "undetermined"

export const lastDone = (recs: any[]) => lastTs(recs, isDoneVerdict)

/** Does the log *report* `value`? Targeted: prefer the number after a tag
 *  (`result`/`baseline`/`score`/…), else the last number in the file — so a
 *  timestamp or seed echo can't stand in for the measured output. Numeric match. */
export function logHasNumber(root: string, logPath: string, value: unknown): boolean {
  const target = Number(value)
  if (!Number.isFinite(target)) return false
  let text: string
  try {
    text = readFileSync(resolve(root, String(logPath)), "utf8")
  } catch {
    return false
  }
  const eps = Math.max(1e-12, Math.abs(target) * 1e-9)
  const eq = (s: string) => {
    const n = Number(s)
    return Number.isFinite(n) && Math.abs(n - target) <= eps
  }
  const TAG =
    /\b(?:result|baseline|score|value|metric|outcome|accuracy|mean|median|error|loss)\b\s*[:=]?\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/gi
  const tagged = [...text.matchAll(TAG)].map((m) => m[1])
  const candidates = tagged.length ? tagged : (text.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).slice(-1)
  return candidates.some(eq)
}

/** Does the log report a number within `tol` of `target`? Prefers a *tagged* number
 *  (so an unrelated number can't corroborate), falling back to the last number. */
export function logConfirms(root: string, logPath: string, target: number, tol: number): boolean {
  if (!Number.isFinite(target) || !Number.isFinite(tol)) return false
  let text: string
  try {
    text = readFileSync(resolve(root, String(logPath)), "utf8")
  } catch {
    return false
  }
  const eps = Math.max(1e-12, Math.abs(tol))
  const eq = (s: string) => {
    const n = Number(s)
    return Number.isFinite(n) && Math.abs(n - target) <= eps
  }
  const TAG = /\b(?:result|baseline|score|value|metric|outcome|accuracy|mean|median|cross|reference|check|truth)\b\s*[:=]?\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/gi
  const tagged = [...text.matchAll(TAG)].map((m) => m[1])
  const cands = tagged.length ? tagged : (text.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).slice(-1)
  return cands.some(eq)
}

/** Does the log report a number within `tol` of `target`? (For cross-check corroboration.) */
export function logHasNumberWithin(root: string, logPath: string, target: number, tol: number): boolean {
  if (!Number.isFinite(target) || !Number.isFinite(tol)) return false
  let text: string
  try {
    text = readFileSync(resolve(root, String(logPath)), "utf8")
  } catch {
    return false
  }
  const eps = Math.max(1e-12, Math.abs(tol))
  for (const m of text.matchAll(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g)) {
    const n = Number(m[0])
    if (Number.isFinite(n) && Math.abs(n - target) <= eps) return true
  }
  return false
}

/** Tokenize a command. An argv *array* is taken verbatim, so an argument that
 *  contains a space stays one token; a *string* is split on whitespace (legacy). */
export function cmdTokens(cmd: string | string[] | undefined): string[] {
  if (Array.isArray(cmd)) return cmd.map((x: any) => norm(String(x))).filter(Boolean)
  return norm(String(cmd ?? "")).split(" ").filter(Boolean)
}

/** Does a run's argv execute `cmd`? The cmd tokens must be a *prefix* of argv
 *  (basename-equal per token), so `cmd` denotes the program that ran — not an
 *  arbitrary argument token. `run(["python"])` does NOT ground `python bench.py`.
 *  `cmd` may be an argv array, so a token containing a space is not re-split. */
export function argvMatches(cmd: string | string[], argv: any[]): boolean {
  const c = cmdTokens(cmd)
  const a = (argv ?? []).map((x: any) => norm(String(x))).filter(Boolean)
  if (!c.length || a.length < c.length) return false
  const eq = (x: string, y: string) => x === y || basename(x) === basename(y)
  return c.every((t, i) => eq(t, a[i]))
}

/** Does a recorded run correspond to the frame's stated baseline? Matched on the
 *  run's `log_path`, its argv vs `baseline.cmd`, exit 0, and the log *containing*
 *  `baseline.result`. */
function baselineRunOk(run: any, baseline: any, root: string): boolean {
  if (run.exit_code !== undefined && run.exit_code !== 0) return false
  const log = baseline?.log != null ? String(baseline.log) : ""
  const rl = String(run.log_path ?? "")
  if (!log || !rl) return false
  if (!(rl === log || rl.endsWith(log) || log.endsWith(rl))) return false
  const cmd = baseline?.cmd
  if (!cmd || !argvMatches(cmd, run.argv)) return false
  return logHasNumber(root, rl, baseline?.result)
}

/** Why the frame's baseline is not *replicated*: needs a `baseline` record (>=2
 *  seeds vs the unchanged code, distinct produced logs whose runs execute
 *  `baseline.cmd`, each result a number in its log) whose mean equals
 *  `baseline.result`. */
function baselineProblem(recs: any[], frame: any, root: string): string | null {
  const ts = (r: any) => String(r.ts ?? "")
  const b = frame.params?.baseline ?? {}
  const cmd = Array.isArray(b.cmd) ? b.cmd.join(" ") : String(b.cmd ?? "")
  const rec = recs.filter((r) => r.kind === "baseline" && (!ts(frame) || ts(r) <= ts(frame))).at(-1)
  if (!rec) return "no replicated baseline — record({kind:'baseline', params:{cmd, seeds, results, logs}}) with >=2 seeds before the frame"
  const p = rec.params ?? {}
  const pcmd = Array.isArray(p.cmd) ? p.cmd.join(" ") : String(p.cmd ?? "")
  if (!pcmd || norm(pcmd) !== norm(cmd)) return "the baseline record's `cmd` must match the frame's `baseline.cmd`"
  const seeds = p.seeds
  const results = p.results
  const logs = p.logs
  if (!Array.isArray(seeds) || seeds.length < 2) return "baseline needs >=2 seeds"
  if (new Set(seeds.map(String)).size !== seeds.length) return "baseline seeds must be distinct"
  if (!Array.isArray(results) || results.length !== seeds.length || results.some((v: any) => !Number.isFinite(Number(v))))
    return "baseline needs one numeric result per seed"
  if (!Array.isArray(logs) || logs.length !== seeds.length) return "baseline needs one log per seed"
  if (new Set(logs.map((l: any) => resolve(root, String(l)))).size !== logs.length) return "baseline logs must be distinct"
  const produced = new Set(recs.filter((r) => r.log_path).map((r) => resolve(root, String(r.log_path))))
  for (let i = 0; i < logs.length; i++) {
    const lp = String(logs[i])
    if (!produced.has(resolve(root, lp))) return `baseline logs[${i}] is not a produced run`
    if (!logHasNumber(root, lp, results[i])) return `baseline results[${i}] does not appear in its log`
    const run = recs.find((r) => (r.kind === "run" || r.kind === "run_tests") && resolve(root, String(r.log_path ?? "")) === resolve(root, lp))
    if (!run || !argvMatches(b.cmd, run.argv)) return `baseline log ${lp} was not produced by \`${cmd}\``
  }
  const mean = results.map(Number).reduce((a: number, x: number) => a + x, 0) / results.length
  const stated = Number(b.result)
  if (Math.abs(stated - mean) > Math.max(1e-9, Math.abs(mean) * 1e-6))
    return `baseline.result (${stated}) must equal the replicated baseline mean (${mean.toPrecision(6)})`
  return null
}

/** Is a tolerance so large (vs `scale`/`noise`) that the check is vacuous? (Mirrors
 *  `tools.ts` `vacuous`, inlined here to avoid an import cycle.) */
const vacuousTol = (tol: number, scale: number, noise = 0, factor = 1e7): boolean =>
  Number.isFinite(tol) && tol > factor * Math.max(Math.abs(scale), Math.abs(noise), 1e-6)

/** Are two commands the same invocation (token-equal, basename-tolerant)? */
const sameCmd = (a: any, b: any): boolean => {
  const ta = cmdTokens(a)
  const tb = cmdTokens(b)
  return ta.length > 0 && ta.length === tb.length && ta.every((x, i) => x === tb[i] || basename(x) === basename(tb[i]))
}

/** Why the frame's *recon* is missing/weak: a `recon` subagent must have mapped the
 *  problem (components, entry points, the exact reproduction command, quantities,
 *  unknowns) before the frame, and the baseline must be that reproduction. */
function reconProblem(recs: any[], frame: any, afterTs: string): string | null {
  const ts = (r: any) => String(r.ts ?? "")
  const t = ts(frame)
  const recon = recs.filter((r) => r.kind === "recon" && (!r.agent || r.agent === "recon") && ts(r) >= afterTs && ts(r) <= t).at(-1)
  if (!recon)
    return "no `recon` — have the `recon` subagent map the problem first: record({kind:'recon', params:{problem, components, entry_points, repro_cmd, quantities, unknowns}})"
  const p = recon.params ?? {}
  const str = (v: any) => typeof v === "string" && v.trim().length > 0
  const arr = (v: any, min = 1) => Array.isArray(v) && v.length >= min && v.every((x) => x != null && (typeof x !== "string" || x.trim().length > 0))
  if (!str(p.problem)) return "recon must carry params.problem (the task in one or two sentences)"
  if (!arr(p.components)) return "recon must carry params.components (the parts of the system that matter)"
  if (!arr(p.entry_points)) return "recon must carry params.entry_points (how the thing is invoked)"
  if (!(str(p.repro_cmd) || arr(p.repro_cmd))) return "recon must carry params.repro_cmd (the exact command that reproduces the baseline)"
  if (!arr(p.quantities)) return "recon must carry params.quantities (the numbers that matter)"
  if (!Array.isArray(p.unknowns)) return "recon must carry params.unknowns (an array — intent questions the user must answer; may be empty)"
  const bcmd = frame.params?.baseline?.cmd
  if (!sameCmd(bcmd, p.repro_cmd))
    return `frame.baseline.cmd must be the reproduction \`recon\` identified (${JSON.stringify(p.repro_cmd)}) — not a different command`
  return null
}

/** Why the baseline was not *predicted*: a pre-run `expectation` (by `research`, citing
 *  the baseline log, before its run) plus `baseline.expected` must match the reproduced
 *  number within `tol`. This is the comprehension lever — you predict, then reproduce. */
function baselinePredictionProblem(recs: any[], frame: any, root: string, vacFactor: number): string | null {
  const ts = (r: any) => String(r.ts ?? "")
  const b = frame.params?.baseline ?? {}
  const be = Number(b.expected)
  if (b.expected == null || String(b.expected).trim() === "" || !Number.isFinite(be))
    return "baseline.expected is required — predict the reproduced baseline number (a number) BEFORE running it"
  const log = String(b.log ?? "")
  const run = recs
    .filter((r) => (r.kind === "run" || r.kind === "run_tests") && resolve(root, String(r.log_path ?? "")) === resolve(root, log) && ts(r) <= ts(frame))
    .at(-1)
  if (!run) return "no baseline run for the prediction to precede"
  const exp = recs
    .filter((r) => r.kind === "expectation" && (!r.agent || r.agent === "research") && resolve(root, String(r.params?.log_path ?? "")) === resolve(root, log))
    .at(-1)
  if (!exp)
    return "no pre-run prediction — record({kind:'expectation', params:{log_path, expected, domain, tol}}) BEFORE the baseline run, so the baseline is predicted, not just observed"
  if (ts(exp) > ts(run)) return "the baseline prediction must PRECEDE the baseline run — record the expectation, then run with that log_path"
  const tol = Number(exp.params?.tol)
  if (!(Number.isFinite(tol) && tol > 0)) return "the baseline prediction needs a positive params.tol (the tolerance you will accept)"
  if (vacuousTol(tol, be, 0, vacFactor)) return `the baseline prediction tol (${tol}) is far larger than the value (${be}) — tighten it`
  if (Math.abs(Number(exp.params?.expected) - be) > tol) return "baseline.expected must equal the prediction (the expectation's `expected`) within tol"
  if (!logConfirms(root, log, be, tol)) return `baseline.expected (${be}) was not reproduced within tol (${tol}) — the prediction was wrong, or the reproduction differs`
  return null
}

/** A usable reply: an answer with non-empty text — tool-captured (`via:"tool"`) or
 *  the `assumed` escape recorded when the user cannot be reached (headless). */
function answerOk(r: any): boolean {
  if (r.kind !== "answer" || (r.via !== "tool" && r.via !== "assumed" && r.via !== "record")) return false
  const t = String(r.text ?? "").replace(/^"|"$/g, "").trim()
  return t.length > 0 && t !== "(question error)"
}

/** A real question: tool-origin, with non-empty text. */
function questionOk(r: any): boolean {
  return r.kind === "question" && String(r.text ?? "").trim().length > 0
}

/** Is there a *tool-origin* question with no later `answer`? One-to-one (greedy),
 *  paired against *all* answers so an errored question consumes its own marker
 *  (and an `assumed` reply closes a question whose capture never landed). */
export function hasOpenQuery(recs: any[], before = "", after = ""): boolean {
  const ts = (r: any) => String(r.ts ?? "")
  const inWin = (r: any) => ts(r) >= after && (!before || ts(r) <= before)
  const qs = recs.filter((r) => questionOk(r) && inWin(r)).map(ts).sort()
  const as = recs.filter((r) => r.kind === "answer" && inWin(r)).map(ts).sort()
  let j = 0
  for (const q of qs) {
    while (j < as.length && as[j] < q) j++
    if (j < as.length) j++
    else return true
  }
  return false
}

/** Why the frame's *brief* is missing/weak: the task must be restated (raw + own
 *  words + success criterion), by `research`, after actually asking the user. */
function briefProblem(recs: any[], frame: any, afterTs: string): string | null {
  const ts = (r: any) => String(r.ts ?? "")
  const inWin = (r: any) => ts(r) >= afterTs && ts(r) <= ts(frame)
  const brief = recs.filter((r) => r.kind === "brief" && inWin(r)).at(-1)
  if (!brief)
    return "no brief — restate the task in your own words and ask the user first: record({kind:'brief', params:{raw, interpretation, success_criterion, open_ended}})"
  if (brief.agent && brief.agent !== "research") return "the brief must be recorded by `research`"
  const p = brief.params ?? {}
  if (!p.raw || !String(p.raw).trim()) return "brief must carry params.raw (the verbatim ask)"
  if (!p.interpretation || !String(p.interpretation).trim()) return "brief must carry params.interpretation (the task, in your own words)"
  if (!p.success_criterion || !String(p.success_criterion).trim()) return "brief must carry params.success_criterion (what 'done' means to the user)"
  const q = recs.filter((r) => questionOk(r) && inWin(r)).length
  if (q < 1) return "no question was asked — use `question` (it records a `question`) before the frame"
  if (!recs.some((r) => answerOk(r) && inWin(r)))
    return "no usable reply — a non-interactive `question` errors, so record your assumption: record({kind:'answer', params:{text, assumed:true}})"
  if (p.open_ended && q < 2) return "an open-ended task needs >=2 asked questions before the frame — refine the target"
  return null
}

/** Why the framing is not signed off: needs a `critic` critique, a *target* question
 *  to the user after it, the user's `target_confirmed`, and an answer to that question. */
export function targetProblem(recs: any[], frameTs: string): string | null {
  const ts = (r: any) => String(r.ts ?? "")
  const crit = recs.filter((r) => r.kind === "critique" && (!r.agent || r.agent === "critic") && ts(r) >= frameTs && (r.note || (r.params && Object.keys(r.params).length)))
  if (!crit.length)
    return "no critique by `critic` of the framing — have it attack the target (right problem? right baseline? best alternative?) and record({kind:'critique', note})"
  const critTs = crit.map(ts).sort().at(-1)!
  const tq = recs.filter((r) => questionOk(r) && ts(r) >= critTs).map(ts).sort()[0]
  if (tq === undefined) return "the target was never put to the user — ask (`question`) after the critique"
  const ans = recs.filter((r) => answerOk(r) && ts(r) >= tq).map(ts).sort()[0]
  if (ans === undefined) return "the target question is unanswered — record the user's reply (record({kind:'answer', params:{text}}))"
  if (!recs.some((r) => r.kind === "target_confirmed" && (!r.agent || r.agent === "research") && ts(r) >= ans))
    return "target not confirmed — restate the refined target to the user, then record({kind:'target_confirmed'})"
  return null
}

/** Why a frame is not *grounded*: needs a `lit` note (with sources) and a successful
 *  captured run matching `params.baseline` (cmd + log + reproduced result), both
 *  after `afterTs`, plus a replicated baseline record. */
export function frameProblem(recs: any[], frame: any, afterTs = "", root = "", vacFactor = 1e7): string | null {
  const ts = (r: any) => String(r.ts ?? "")
  if (!isFrame(frame)) return `missing/empty frame fields (${FRAME_FIELDS.join(", ")})`
  const b = frame.params?.baseline ?? {}
  if (!b.cmd || !b.log || b.result == null || String(b.result).trim() === "")
    return "baseline must cite the command, the reproduced result, and the run's log_path: baseline:{cmd,result,log}"
  if (!Number.isFinite(Number(b.result)))
    return "baseline.result must be a number (the reproduced value), so the effect can be compared to the spread"
  const dir = frame.params?.direction
  if (!["higher", "lower", "any"].includes(String(dir ?? "").toLowerCase()))
    return `direction must be "higher", "lower", or "any" (got ${JSON.stringify(dir)}) — so the effect is judged the right way`
  const t = ts(frame)
  const lits = recs.filter((r) => r.kind === "lit" && (!r.agent || r.agent === "scout") && ts(r) >= afterTs && ts(r) <= t)
  const hasSources = (r: any) => Array.isArray(r.params?.sources) && r.params.sources.length
  const hasSummary = (r: any) => typeof r.params?.summary === "string" && r.params.summary.trim()
  if (!lits.some(hasSources))
    return "no `lit` note (with sources) by `scout` before it — delegate the literature"
  if (!lits.some((r) => hasSources(r) && hasSummary(r)))
    return "the `lit` note needs a `summary` (findings + gap) on the same record as its `sources` — have `scout` record({kind:'lit', params:{summary, sources}})"
  if (!recs.some((r) => r.kind === "model" && (!r.agent || r.agent === "research") && (r.note || (r.params && Object.keys(r.params).length)) && ts(r) >= afterTs && ts(r) <= t))
    return "no `model` note by `research` before it — write your current understanding of the system (the mechanism, the quantities, the failure modes) and record({kind:'model', note})"
  if (
    !recs.some(
      (r) =>
        (r.kind === "run" || r.kind === "run_tests") &&
        ts(r) >= afterTs &&
        ts(r) <= t &&
        baselineRunOk(r, b, root),
    )
  )
    return "no successful captured run whose argv matches baseline.cmd and whose log contains baseline.result before it — run the baseline with `run` and cite its log_path"
  const bp = baselineProblem(recs, frame, root)
  if (bp) return bp
  const rp = reconProblem(recs, frame, afterTs)
  if (rp) return rp
  const pp = baselinePredictionProblem(recs, frame, root, vacFactor)
  if (pp) return pp
  const brp = briefProblem(recs, frame, afterTs)
  if (brp) return brp
  if (hasOpenQuery(recs, ts(frame), afterTs)) return "an asked question is unanswered — record({kind:'answer', params:{text, assumed:true}}) before framing"
  return null
}

/** A *valid, grounded* frame at/after `afterTs` (the last task boundary). */
function frameAfter(recs: any[], afterTs: string, root: string, vacFactor = 1e7): boolean {
  const ts = (r: any) => String(r.ts ?? "")
  return recs.some((r) => r.kind === "frame" && ts(r) >= afterTs && frameProblem(recs, r, afterTs, root, vacFactor) === null)
}

/** Any grounded frame (even one spent by a refutation — the drafter may write up a
 *  negative result). */
function hasFrame(root: string, stateDir: string, vacFactor = 1e7): boolean {
  const recs = readProv(root, stateDir)
  return recs.some((r) => r.kind === "frame" && frameProblem(recs, r, "", root, vacFactor) === null)
}
function hasCurrentFrame(root: string, stateDir: string, vacFactor = 1e7): boolean {
  const recs = readProv(root, stateDir)
  return frameAfter(recs, lastDone(recs), root, vacFactor)
}
/** The drafter runs after verify, so it may use any frame (not just a current one). */
function frameOk(agent: string, root: string, stateDir: string, vacFactor = 1e7): boolean {
  return agent === "drafter" ? hasFrame(root, stateDir, vacFactor) : hasCurrentFrame(root, stateDir, vacFactor)
}

/** The plan is confirmed after the latest spec (the human check-in). */
function hasConfirmed(root: string, stateDir: string): boolean {
  const recs = readProv(root, stateDir)
  const lastSpec = lastTs(recs, (r) => r.kind === "spec")
  if (!lastSpec) return false
  return lastTs(recs, (r) => r.kind === "confirmed") >= lastSpec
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

// A `research` agent has no `shell`; running one of these *inline* (`sh -c …`,
// `python -c …`, `node -e …`) reintroduces agent-authored code, so it is denied —
// a script file (a subagent writes it) or `python -m <module>` is the sanctioned route.
const SHELL_PROGRAMS = ["sh", "bash", "zsh", "dash", "ash", "ksh", "fish"]
const INTERPRETERS = ["python", "python2", "python3", "node", "nodejs", "deno", "bun", "ruby", "perl", "php", "lua", "Rscript"]

export function registerHooks(ctx: any, cfg: ResearchConfig) {
  // Deny/ask path. Runs for allow/ask decisions (an explicit deny is final).
  ctx.permission.hook("evaluate", (event: any) => {
    const agent = event.agent
    if (!agent || !RESEARCH_AGENTS.has(agent)) return
    const resources: string[] = event.resources ?? []
    const cmd = resources.join(" ")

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
      // Frame first: no spec or code until the front half is recorded. The
      // architect writes the spec, so it needs the frame too.
      if (cfg.limits.requireFrame && FRAME_FIRST_AGENTS.has(agent) && !frameOk(agent, cfg.root, cfg.paths.stateDir, cfg.limits.vacuousFactor)) {
        event.effect = "deny"
        event.message =
          "no valid frame — read the literature (`scout` records a `lit` note), have `recon` record a `recon` map (its repro_cmd is baseline.cmd), predict the baseline (record an `expectation` before the run), record a `model` note, then record({kind:'frame', params:{gap,novelty,sources,hypothesis,falsification,baseline:{cmd,result,expected,log},milestones,alternatives,direction}}); the frame must carry those fields, with a `lit` note, a `recon` map, a `model` note, a pre-run `expectation` matching the log, a successful run whose argv matches `baseline.cmd` and whose log reports that number (numeric baseline.result), and a replicated `baseline` record (>=2 seeds) predating it (require_frame=false to skip)"
        return
      }
      // Target signed off: a critique of the framing and a user target-confirm
      // must follow the frame, before the spec.
      if (cfg.limits.requireTargetConfirm && FRAME_FIRST_AGENTS.has(agent)) {
        const recs = readProv(cfg.root, cfg.paths.stateDir)
        const tp = targetProblem(recs, lastTs(recs, (r) => r.kind === "frame"))
        if (tp) {
          event.effect = "deny"
          event.message = `${tp} (require_target_confirm=false to skip)`
          return
        }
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
        return
      }
      // Check in: the implementer may not start until the plan is confirmed.
      if (cfg.limits.requireConfirm && agent === "implementer" && !hasConfirmed(cfg.root, cfg.paths.stateDir)) {
        event.effect = "deny"
        event.message =
          "plan not confirmed — present the framed plan to the user, then record({kind:'confirmed'}) before implementing (require_confirm=false to skip)"
      }
      return
    }

    // `research` has no `shell`; an inline command (`run sh -c …`, `run python -c …`)
    // reintroduces agent-authored code, so steer it to argv of the program or a script
    // file. Running a shell *script file* (`run bash ref.sh`) and `python -m <module>`
    // are fine, so only deny when a `-c`/`-e` inline flag is present.
    if (event.action === "run" && agent === "research" && resources.length) {
      const prog = resources[0].split("/").pop() ?? resources[0]
      const inline = resources.slice(1).some((a) => /^-[A-Za-z]*[ce]$/.test(a))
      if ((SHELL_PROGRAMS.includes(prog) || INTERPRETERS.includes(prog)) && inline) {
        event.effect = "deny"
        event.message =
          "`research` runs programs directly (no `shell`): an inline `-c`/`-e` command reintroduces agent-authored code — run a script file (a subagent writes it), or `python -m <module>`; a plain `run bash <script>.sh` is fine"
        return
      }
    }

    // Frame before *any* work too: a frame-first agent may not `run`/`shell`
    // before the frame exists (the edit branch checks it; this closes the bypass).
    if (
      (event.action === "run" || event.action === "run_tests" || event.action === "shell") &&
      cfg.limits.requireFrame &&
      FRAME_FIRST_AGENTS.has(agent) &&
      !frameOk(agent, cfg.root, cfg.paths.stateDir, cfg.limits.vacuousFactor)
    ) {
      event.effect = "deny"
      event.message = "no valid frame — the front half must be recorded before running (require_frame=false to skip)"
      return
    }
    if (
      (event.action === "run" || event.action === "run_tests" || event.action === "shell") &&
      cfg.limits.requireTargetConfirm &&
      FRAME_FIRST_AGENTS.has(agent)
    ) {
      const recs = readProv(cfg.root, cfg.paths.stateDir)
      const tp = targetProblem(recs, lastTs(recs, (r) => r.kind === "frame"))
      if (tp) {
        event.effect = "deny"
        event.message = `${tp} (require_target_confirm=false to skip)`
        return
      }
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
    // …and the implementer may not `run`/`shell` before the plan is confirmed.
    if (
      (event.action === "run" || event.action === "run_tests" || event.action === "shell") &&
      cfg.limits.requireConfirm &&
      agent === "implementer" &&
      !hasConfirmed(cfg.root, cfg.paths.stateDir)
    ) {
      event.effect = "deny"
      event.message = "plan not confirmed — record({kind:'confirmed'}) after the user agrees (require_confirm=false to skip)"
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
      if (event.tool !== "bash" && event.tool !== "shell" && event.tool !== "question") return
      try {
        const prov = join(cfg.root, cfg.paths.stateDir, "prov", "runs.jsonl")
        mkdirSync(dirname(prov), { recursive: true })
        if (event.tool === "question") {
          const inp: any = event.input ?? {}
          const cand =
            inp.question ??
            inp.prompt ??
            inp.text ??
            (Array.isArray(inp.questions) ? inp.questions.map((x: any) => (typeof x === "string" ? x : x?.question)).filter(Boolean).join("; ") : "")
          appendFileSync(prov, JSON.stringify({ ts: new Date().toISOString(), kind: "question", agent: event.agent, text: String(cand ?? "").trim() }) + "\n")
        } else {
          appendFileSync(
            prov,
            JSON.stringify({ ts: new Date().toISOString(), kind: "shell", agent: event.agent, command: String(event.input?.command ?? "") }) + "\n",
          )
        }
      } catch {}
    })
    // Capture the user's *actual* reply to a `question`: the tool result becomes the
    // `answer` (tool-origin), so the answer is not the agent's own paraphrase.
    ctx.tool.hook("execute.after", (event: any) => {
      if (event.tool !== "question" || !event.agent || !RESEARCH_AGENTS.has(event.agent)) return
      try {
        const prov = join(cfg.root, cfg.paths.stateDir, "prov", "runs.jsonl")
        mkdirSync(dirname(prov), { recursive: true })
        const text = event.status === "completed" ? JSON.stringify(event.result?.content ?? event.result ?? "").slice(0, 800) : "(question error)"
        appendFileSync(prov, JSON.stringify({ ts: new Date().toISOString(), kind: "answer", via: "tool", agent: event.agent, text }) + "\n")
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
      for (const t of ["run", "log", "run_tests", "poll", "anchor", "record", "verdict"]) delete event.tools[t]
    }
  })
}
