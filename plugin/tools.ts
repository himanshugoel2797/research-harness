// Research tools: run (argv + full log), log, run_tests (throttled), record (provenance).

import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs"
import { createHash, randomUUID } from "node:crypto"
import { cpus, totalmem } from "node:os"
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path"

import type { ResearchConfig } from "./config"
import { changedPaths, ensureGitIdentity, execCapture, git, headLines, isGitRepo, readLog, shq, tailLines, treeHash, treeManifest, treeStale } from "./exec"
import { argvMatches, cmdTokens, FRAME_FIELDS, frameProblem, lastDone, lastTs, logConfirms, logHasNumber, logHasNumberWithin, RESEARCH_AGENTS, targetProblem } from "./hooks"

interface CacheEntry {
  status: string
  logPath: string
  finished: number
}

/** The record kinds the `record` tool accepts (a whitelist — no ad hoc kinds). */
const RECORD_KINDS = new Set([
  "brief", "recon", "model", "expectation", "baseline", "frame", "critique", "spec",
  "anchor", "ref_source", "oracle", "prediction", "fit", "convergence", "verdict",
  "confirmed", "target_confirmed", "lit", "claim", "note",
  "run", "run_tests", "shell", // normally written by the tools, but allowed here too
])

/** Kinds whose records are compared for staleness → they carry a `tree_files` manifest. */
const STAMPED_KINDS = new Set(["run", "run_tests", "oracle", "anchor", "ref_source", "verdict"])

/** The working-tree options (state dir + skips) for hashing/manifest. */
const treeOpts = (cfg: ResearchConfig) => ({ stateDir: cfg.paths.stateDir, treeSkip: cfg.paths.treeSkip })

/** Is `rec` stale against the *current* tree? Containment: a recorded file changed
 *  or vanished. Adding a new file does NOT invalidate (see `exec.treeStale`). */
const stale = (rec: any, cfg: ResearchConfig, cur?: Record<string, string>) => treeStale(rec, cfg.root, treeOpts(cfg), cur)

export function statePaths(cfg: ResearchConfig) {
  const state = join(cfg.root, cfg.paths.stateDir)
  return {
    state,
    logDir: join(state, "logs"),
    cachePath: join(state, "cache.json"),
    provPath: join(state, "prov", "runs.jsonl"),
  }
}

function readCache(path: string): Record<string, any> {
  try {
    return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {}
  } catch {
    return {}
  }
}

const norm = (s: string) => s.trim().replace(/\s+/g, " ")

/** Canonical JSON (sorted keys) so two parameter blobs compare structurally. */
function canon(x: any): string {
  if (Array.isArray(x)) return "[" + x.map(canon).join(",") + "]"
  if (x && typeof x === "object") return "{" + Object.keys(x).sort().map((k) => JSON.stringify(k) + ":" + canon(x[k])).join(",") + "}"
  return JSON.stringify(x)
}

/** Sample standard deviation (n-1); 0 for n<2. A better noise floor than a range. */
function std(xs: number[]): number {
  const n = xs.length
  if (n < 2) return 0
  const m = xs.reduce((a, b) => a + b, 0) / n
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) * (b - m), 0) / (n - 1))
}

/** Content hashes of the file arguments an anchor reads (so its input data is pinned,
 *  not just its path). */
function dataHashes(args: string[], root: string): Record<string, string> {
  const out: Record<string, string> = {}
  const files: string[] = []
  for (const a of args) {
    if (a.startsWith("-")) {
      const eq = a.indexOf("=")
      if (eq > 0) files.push(a.slice(eq + 1))
      continue
    }
    files.push(a)
  }
  for (const a of files) {
    const abs = resolve(root, a)
    try {
      if (existsSync(abs) && statSync(abs).isFile()) out[a] = createHash("sha256").update(readFileSync(abs)).digest("hex").slice(0, 16)
    } catch {}
  }
  return out
}

/** Files changed since the spec's base commit that are outside the spec's scope —
 *  informational, recorded on a verdict so the verifier can flag drift. */
function outOfScopeFiles(cfg: ResearchConfig, recs: any[]): string[] {
  try {
    const specs = recs.filter((r) => r.kind === "spec")
    const spec = specs.filter((r) => r.base_ref).at(-1) ?? specs.at(-1)
    if (!spec) return []
    const files: string[] = Array.isArray(spec?.params?.files) ? spec.params.files : []
    const norm = (s: string) => relative(cfg.root, resolve(cfg.root, String(s))).replace(/^\.\//, "")
    const inFiles = (p: string) =>
      files.some((f) => {
        const n = norm(f)
        return n === "" || p === n || p.startsWith(n.replace(/\/$/, "") + "/")
      })
    const state = cfg.paths.stateDir.replace(/\/$/, "")
    const specLike = (p: string) => /\.(md|txt|rst|adoc)$/i.test(p) && /spec(s|ification)?/i.test(basename(p))
    return changedPaths(cfg.root, spec.base_ref).filter(
      (p) =>
        !inFiles(p) &&
        !specLike(p) &&
        !/(^|\/)specs?(\/|$)/i.test(p) &&
        !/(^|\/)tests?(\/|$)/i.test(p) &&
        !/(^|\/)oracle(\/|$)/i.test(p) &&
        !/^(test|oracle)[_.-]/i.test(basename(p)) &&
        !/\.log$/i.test(p) &&
        p !== state &&
        !p.startsWith(state + "/"),
    )
  } catch {
    return []
  }
}

/** Resolve a program token to an absolute path (a repo file, or via PATH). */
function programPath(p: string, root: string): string | null {  if (!p || p.startsWith("-")) return null
  if (p.includes("/")) {
    const abs = resolve(root, p)
    return existsSync(abs) ? abs : null
  }
  for (const d of (process.env.PATH ?? "").split(":")) {
    if (!d) continue
    const c = join(d, p)
    if (existsSync(c)) return c
  }
  return null
}

/** Resolve a `reference` value to the in-tree program it names: an existing path, or
 *  the first token of a command that exists in the tree. Lets a spec cite prose and an
 *  oracle cite a command (`python tests/oracle.py`) without breaking the binding. */
function referenceProgram(ref: string, root: string): string | null {
  const s = String(ref ?? "").trim()
  if (!s) return null
  if (existsSync(resolve(root, s))) return resolve(root, s)
  for (const tok of s.split(/\s+/)) {
    if (!tok || tok.startsWith("-")) continue
    const abs = resolve(root, tok)
    if (existsSync(abs)) return abs
  }
  return null
}

/** Two commands are compatible when either is a positional prefix of the other, so a
 *  seed-agnostic oracle `cmd` matches a spec `oracle_cmd` that names a specific seed. */
function cmdCompatible(a: string | string[], b: string | string[]): boolean {
  return argvMatches(a, cmdTokens(b)) || argvMatches(b, cmdTokens(a))
}

/** True when a value appears numerically among the command's tokens — the program
 *  merely relays its argument rather than computing it (e.g. `echo 3.14`). */
// A tolerance far larger than the data it is compared against is vacuous. The factor is
// `limits.vacuous_factor` — the researcher sets what scale of difference is vacuous here.
/** Is `tol` so large (vs `scale` and any observed `noise`) that the check is vacuous? */
const vacuous = (tol: number, scale: number, noise = 0, factor = 1e7): boolean =>
  Number.isFinite(tol) && tol > factor * Math.max(Math.abs(scale), Math.abs(noise), 1e-6)

function cmdRelaysValue(cmd: string, values: number[]): boolean {
  const nums = cmd
    .split(" ")
    .flatMap((t) => (t.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(Number))
  return values.some((v) => nums.some((n) => Math.abs(n - v) <= Math.max(1e-9, Math.abs(v) * 1e-9)))
}

/** Like `cmdRelaysValue`, but a value that follows a `--seed`/`-s` flag is a seed, not the
 *  relayed result — so a reference invoked per seed isn't falsely flagged. */
function argvRelaysResult(argv: any[], value: number): boolean {
  const toks = (argv ?? []).map(String)
  const eps = Math.max(1e-9, Math.abs(value) * 1e-9)
  for (let i = 0; i < toks.length; i++) {
    const n = Number(toks[i])
    if (Number.isFinite(n) && Math.abs(n - value) <= eps && !/^-{1,2}s(eed)?$/i.test(toks[i - 1] ?? "")) return true
  }
  return false
}

/** Best-effort "the anchor cmd is agent code (a shim)": the *program* is a repo file or
 *  a non-system path (e.g. /tmp, ~/bin); or the interpreter runs inline code (`-c`) or a
 *  repo module (`-m`); or an argument is a repo file or a source script. A pre-existing
 *  PATH program / system binary is not a shim; a data-file argument is not a shim. */
function anchorShimProblem(cmd: string[], root: string): string | null {
  const prog = String(cmd[0] ?? "")
  if (!prog) return "external_reference.cmd is empty"
  const underRoot = (p: string) => {
    const abs = resolve(root, p)
    const r = relative(root, abs)
    return r === "" || (!r.startsWith("..") && !isAbsolute(r))
  }
  const SYSTEM = ["/usr", "/bin", "/sbin", "/opt", "/lib", "/lib64", "/etc"]
  const isRepoFile = (p: string) => underRoot(p) && existsSync(resolve(root, p))
  const which = (p: string): string | null => {
    if (p.includes("/")) {
      const abs = resolve(root, p)
      return existsSync(abs) ? abs : null
    }
    for (const d of (process.env.PATH ?? "").split(":")) {
      if (!d) continue
      const c = join(d, p)
      if (existsSync(c)) return c
    }
    return null
  }
  const isAgentProgram = (p: string) => {
    if (!p || p.startsWith("-")) return false
    if (isRepoFile(p)) return true // a repo file
    const abs = which(p)
    if (!abs) return false // not resolvable -> assume a program
    if (SYSTEM.some((s) => abs === s || abs.startsWith(s + "/"))) return false // a system binary
    return true // resolvable but outside system dirs (~/bin, ~/.local/bin, /tmp) -> agent-writable
  }
  if (isAgentProgram(prog)) return `the anchor program \`${prog}\` is agent code — a shim (use a pre-existing program on PATH, or set shim:true)`
  const args = cmd.slice(1)
  const INTERP = /^(python[0-9.]*|pypy[0-9.]*|node(js)?[0-9.]*|deno|bun|ruby[0-9.]*|perl[0-9.]*|php[0-9.]*|bash|sh|dash|zsh|ksh|awk|gawk|mawk|nawk|sed|dc|bc|tclsh[0-9.]*|wish[0-9.]*|lua[0-9.]*|julia|Rscript|octave(-cli)?|gnuplot|escript|raku|jq|guile[0-9.]*|sbcl|racket|scala|swift|nix|csi|groovy|crystal|elixir|erl)$/i
  const SRC = /\.(py|pyx|js|mjs|cjs|ts|rb|pl|pm|php|sh|bash|zsh|tcl|lua|jl|r|R|awk|sed|scala|clj|groovy|rs|go|c|cc|cpp|h|hpp)$/i
  if (INTERP.test(basename(prog)))
    return `the anchor runs the interpreter \`${prog}\` — inline/script code is agent-authored (use a pre-existing program, or set shim:true)`
  for (const a of args) {
    if (/^-{1,2}(c|e|E|m|module|eval|command|r|p|n|R|input|file)$/.test(a)) return `the anchor passes inline/module code (\`${a}\`) — a shim (set shim:true to accept)`
    if (a.startsWith("-")) continue
    if (isRepoFile(a)) return `the anchor cmd invokes the repo file \`${a}\` — a shim (set shim:true to accept)`
    if (SRC.test(a) && existsSync(resolve(root, a))) return `the anchor cmd runs the script \`${a}\` — a shim (set shim:true to accept)`
  }
  return null
}

/** Best-effort "the reference imports the candidate (a file under spec.files)". */
function referenceImportsCandidate(ref: string, files: string[], root: string): string | null {
  if (!/\.(py|js|ts|mjs)$/i.test(ref)) return null
  let txt = ""
  try {
    txt = readFileSync(resolve(root, ref), "utf8")
  } catch {
    return null
  }
  if (!/import|from|require|exec|eval|open|load/.test(txt)) return null
  for (const f of files) {
    const mod = basename(String(f)).replace(/\.\w+$/, "")
    if (mod && mod !== "." && new RegExp(`\\b${mod.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(txt))
      return `the reference (\`${basename(ref)}\`) mentions \`${mod}\` (under spec.files) in code — the reference may be the candidate, not independent`
  }
  return null
}

/** A spec's tolerances may be a number or `{rel|abs|tolerance}`. A `{rel}` is scaled
 *  by `|scale|` (a real relative bound). */
function tolScaled(t: any, scale: number): number {
  if (typeof t === "number") return Number.isFinite(t) ? t : NaN
  if (t && typeof t === "object") {
    if (t.rel != null) {
      const r = Number(t.rel)
      return Number.isFinite(r) ? Math.abs(r) * Math.abs(scale) : NaN
    }
    const v = Number(t.abs ?? t.tolerance ?? NaN)
    return Number.isFinite(v) ? v : NaN
  }
  const n = Number(t)
  return Number.isFinite(n) ? n : NaN
}

/** Wall-clock cap in ms: invalid/non-positive falls back to the default. */
function timeoutMsOf(v: unknown, defaultS: number | undefined): number | undefined {
  const n = v == null ? NaN : Number(v)
  const s = Number.isFinite(n) && n > 0 ? n : defaultS
  return s && s > 0 ? Math.min(s, 604_800) * 1000 : undefined
}

/** Minimal hardware fingerprint so cost claims are comparable. */
function hardware() {
  return {
    cpu: cpus()?.[0]?.model?.trim(),
    cores: cpus()?.length,
    mem_gb: Math.round(totalmem() / 1e9),
    threads: process.env.OMP_NUM_THREADS ?? process.env.MKL_NUM_THREADS,
  }
}

/** Append one provenance record; full context so a run is reproducible. */
function appendProv(provPath: string, rec: Record<string, unknown>): void {
  try {
    mkdirSync(dirname(provPath), { recursive: true })
    appendFileSync(provPath, JSON.stringify(rec) + "\n")
  } catch {}
}

/** Why an `oracle` record is not a valid replication. A replication must rest on
 *  *executed* evidence: a `cmd`, >=`minSeeds` distinct seeds, a numeric result per
 *  seed, a distinct *produced* run log per seed whose run executes `cmd` and which
 *  contains that result, and — for a degenerate spread — distinct seed invocations. */
export function oracleProblem(rec: any, recs: any[], root: string, produced: Set<string>, minSeeds: number, vacFactor = 1e7): string | null {
  const p = rec?.params ?? {}
  const cmd = Array.isArray(p.cmd) ? p.cmd.join(" ") : String(p.cmd ?? "")
  if (!cmd) return "needs params.cmd: the command the oracle ran (so the seed runs are tied to it)"
  const seeds = p.seeds
  const results = p.results
  const logs = p.logs
  if (!Array.isArray(seeds) || seeds.length < minSeeds) return `needs params.seeds: >=${minSeeds} distinct seed(s)`
  if (new Set(seeds.map(String)).size !== seeds.length) return "params.seeds must be distinct — [7,7] is not two seeds"
  if (!Array.isArray(results) || results.length !== seeds.length) return "needs one params.results entry per seed"
  if (results.some((v: any) => v == null || !Number.isFinite(Number(v)))) return "params.results must be numeric (the measured outcome per seed)"
  if (p.tolerance != null && !(Number.isFinite(Number(p.tolerance)) && Number(p.tolerance) > 0)) return "params.tolerance must be a positive number"
  if (!Array.isArray(logs) || logs.length !== seeds.length) return "needs one params.logs entry per seed"
  if (new Set(logs.map((l: any) => resolve(root, String(l)))).size !== logs.length) return "params.logs must be distinct — one run per seed"
  const runOf = (l: any) =>
    recs.find((r) => (r.kind === "run" || r.kind === "run_tests") && resolve(root, String(r.log_path ?? "")) === resolve(root, String(l)))
  for (let i = 0; i < logs.length; i++) {
    const lp = String(logs[i])
    if (!produced.has(resolve(root, lp))) return `params.logs[${i}] is not a produced run log`
    const run = runOf(logs[i])
    if (!run || !argvMatches(p.cmd, run.argv)) return `params.logs[${i}] was not produced by \`${cmd}\` — the oracle must run the command`
    if (run.exit_code !== undefined && run.exit_code !== 0) return `params.logs[${i}] seed run exited nonzero — the oracle must succeed`
    if (!logHasNumber(root, lp, results[i])) return `params.results[${i}] (${results[i]}) does not appear as a number in its run log — the number must be measured`
  }
  // The trusted reference must itself be *executed*, per seed, on distinct logs, with
  // its numbers present — so candidate-vs-reference parity is an artifact, not prose.
  const ref = String(p.reference ?? "")
  const rres = p.reference_results
  const rlogs = p.reference_logs
  if (!Array.isArray(rres) || rres.length !== seeds.length) return "needs one params.reference_results entry per seed (the trusted reference's outcome)"
  if (rres.some((v: any) => v == null || !Number.isFinite(Number(v)))) return "params.reference_results must be numeric (the reference's outcome per seed)"
  if (!Array.isArray(rlogs) || rlogs.length !== seeds.length) return "needs one params.reference_logs entry per seed (the reference must be executed per seed)"
  if (new Set(rlogs.map((l: any) => resolve(root, String(l)))).size !== rlogs.length) return "params.reference_logs must be distinct — one reference run per seed"
  const refProg = referenceProgram(ref, root)
  const rb = refProg ? basename(refProg) : ref ? basename(ref) : ""
  for (let i = 0; i < rlogs.length; i++) {
    const lp = String(rlogs[i])
    if (!produced.has(resolve(root, lp))) return `params.reference_logs[${i}] is not a produced run log`
    const run = runOf(lp)
    if (!run) return `params.reference_logs[${i}] has no run record`
    if (rb && !(run.argv ?? []).some((t: any) => basename(String(t)) === rb)) return `params.reference_logs[${i}] was not produced by the reference (${ref}) — the reference must be executed`
    if (run.exit_code !== undefined && run.exit_code !== 0) return `params.reference_logs[${i}] reference run exited nonzero`
    if (!logHasNumber(root, lp, rres[i])) return `params.reference_results[${i}] (${rres[i]}) does not appear as a number in its run log`
  }
  const nums = results.map(Number)
  const spread = std(nums)
  if (p.tolerance != null) {
    const tol = Number(p.tolerance)
    const mean = nums.reduce((a, b) => a + b, 0) / nums.length
    if (vacuous(tol, mean, spread, vacFactor))
      return `params.tolerance (${tol}) is far larger than the data (spread ${spread.toPrecision(3)}, |mean| ${Math.abs(mean).toPrecision(3)}) — the effect check becomes vacuous`
  }
  if (seeds.length >= 2 && spread === 0) {
    if (!(Number.isFinite(Number(p.tolerance)) && Number(p.tolerance) > 0))
      return "results are identical across seeds — state params.tolerance (the noise floor) or vary the seed"
    const argvs = logs.map((l: any) => (runOf(l)?.argv ?? []).join(" "))
    if (new Set(argvs).size !== argvs.length)
      return "identical results with identical seed argv — pass the seed to the command so the runs are distinct invocations"
  }
  return null
}

/** The external anchor must exist (after the spec), predate the oracle, and be
 *  recorded by a role other than the oracle's. Shared by the oracle-record path and
 *  the verdict so the two cannot drift. */
export function anchorBindingProblem(recs: any[], spec: any, candTs: string, candAgent: string, cfg: ResearchConfig): string | null {
  const hasEr = !!spec?.params?.external_reference
  const t = (r: any) => String(r.ts ?? "")
  const specTs = lastTs(recs, (r) => r.kind === "spec")
  const anchors = recs.filter((r) => r.kind === "anchor" && t(r) >= specTs)
  if (!anchors.length)
    return cfg.limits.requireAnchor && hasEr && !spec?.params?.anchor_exempt
      ? "no fresh external anchor — invoke the anchor (harness-run, machine-read) after the spec, before the oracle (set spec.params.anchor_exempt to skip)"
      : null
  const bound = anchors.filter((r) => t(r) <= candTs).at(-1) ?? anchors.at(-1)
  if (t(bound) > candTs) return "the anchor must PREDATE the oracle (run it after the spec, before the candidate)"
  if (bound.agent && candAgent && bound.agent === candAgent) {
    // A single role re-recording the spec, the anchor and the oracle (e.g. a fresh
    // verifier) is independent by construction, so the different-role rule would
    // otherwise be unsatisfiable. Only fire when the anchor's role is *not* the
    // spec's — i.e. the oracle author reached back for its own anchor.
    const specAgent = String(spec?.agent ?? "")
    if (!specAgent || specAgent !== candAgent)
      return `the anchor and the oracle were both recorded by "${candAgent}" — have a different role run the anchor before the oracle`
  }
  return null
}

/** Why a declared held-out prediction is not sound: a quantity NOT fit, with the fit
 *  parameters frozen, machine-read from produced runs. */
function predictionProblem(recs: any[], spec: any, cfg: ResearchConfig, cur: string): string | null {
  if (!spec.params.prediction) return null
  const ts = (r: any) => String(r.ts ?? "")
  const specTs = lastTs(recs, (r) => r.kind === "spec")
  const pr = recs.filter((r) => r.kind === "prediction" && ts(r) >= specTs).at(-1)
  if (!pr) return "spec.params.prediction is set — record a held-out prediction ({kind:'prediction', params:{value, log_path}}) before a positive verdict"
  const plp = String(pr.params?.log_path ?? "")
  if (!plp || !existsSync(resolve(cfg.root, plp))) return "the prediction's log_path must be an existing produced run"
  const prun = recs.find((r) => (r.kind === "run" || r.kind === "run_tests") && resolve(cfg.root, String(r.log_path ?? "")) === resolve(cfg.root, plp))
  if (!prun) return "the prediction must be a produced run (its log_path is not a run)"
  if (stale(prun, cfg)) return "stale prediction: it ran on a different tree"
  if (!logHasNumber(cfg.root, plp, pr.params?.value)) return "the predicted value must appear as a number in its run log"
  const fit = recs.filter((r) => r.kind === "fit" && ts(r) >= specTs).at(-1)
  if (!fit) return "spec.params.prediction is set — record the fit ({kind:'fit', params:{coordinate, params, log_path}}) whose parameters the prediction froze"
  if (String(fit.params?.coordinate) !== String(spec.params.prediction.fit_coordinate))
    return "the fit record's coordinate must equal spec.prediction.fit_coordinate"
  const flp = String(fit.params?.log_path ?? "")
  if (!flp || !existsSync(resolve(cfg.root, flp))) return "the fit's log_path must be a produced run"
  const frun = recs.find((r) => (r.kind === "run" || r.kind === "run_tests") && resolve(cfg.root, String(r.log_path ?? "")) === resolve(cfg.root, flp))
  if (!frun) return "the fit must be a produced run (its log_path is not a run)"
  if (stale(frun, cfg)) return "stale fit: it ran on a different tree"
  if (resolve(cfg.root, flp) === resolve(cfg.root, plp)) return "the fit log must differ from the prediction log"
  const pv = Object.values(fit.params?.params ?? {}).map(Number).filter(Number.isFinite)
  if (pv.length && !pv.every((v) => logHasNumberWithin(cfg.root, flp, v, Math.max(1e-9, Math.abs(v) * 1e-9))))
    return "the fit log must report the fit params (they must appear in its log)"
  const fpv = Object.values(pr.params?.frozen ?? {}).map(Number).filter(Number.isFinite)
  if (fpv.length && !fpv.every((v) => logHasNumberWithin(cfg.root, plp, v, Math.max(1e-9, Math.abs(v) * 1e-9))))
    return "the prediction log must report the frozen params (the run must have used them)"
  if (!pr.params?.frozen || canon(pr.params.frozen) !== canon(fit.params?.params))
    return "the prediction's frozen params must equal the fit record's params — otherwise it is a refit"
  const cal = String(spec.params.held_out?.calibration ?? "")
  const test = String(spec.params.held_out?.test ?? "")
  const names = (run: any, p: string) => !!p && (run?.argv ?? []).some((t: any) => { const s = String(t); const v = s.includes("=") ? s.slice(s.indexOf("=") + 1) : s; return v === p || basename(v) === basename(p) })
  if (cal && !names(frun, cal)) return "the fit run must name the held-out calibration data (spec.held_out.calibration)"
  if (test && !names(prun, test)) return "the prediction run must name the held-out test data (spec.held_out.test)"
  const truth0 = Number(spec.params.prediction.truth)
  if (test && Number.isFinite(truth0)) {
    const tr = recs.find(
      (r) =>
        (r.kind === "run" || r.kind === "run_tests") &&
        resolve(cfg.root, String(r.log_path ?? "")) !== resolve(cfg.root, plp) &&
        names(r, test) &&
        logHasNumber(cfg.root, String(r.log_path ?? ""), truth0),
    )
    if (!tr) return "the held-out truth must be machine-read: a produced run on the test data (distinct from the prediction run) must report it"
    if (stale(tr, cfg)) return "stale truth run: it ran on a different tree"
    if (!spec.params.allow_relay && cmdRelaysValue(((tr as any).argv ?? []).join(" "), [truth0])) return "the truth run relays its argument — machine-read the truth from a computing program"
  }
  const truth = Number(spec.params.prediction.truth)
  const ptol = Number(spec.params.prediction.tol)
  if (vacuous(ptol, truth, 0, cfg.limits.vacuousFactor)) return `prediction.tol (${ptol}) is far larger than the truth (${truth}) — the prediction check is vacuous`
  if (Math.abs(Number(pr.params?.value) - truth) > ptol)
    return `the held-out prediction (${pr.params?.value}) is off the truth (${truth} ± ${ptol}) — the candidate does not predict the held-out coordinate`
  return null
}

/** Predict before you run: at least one per-run `expectation` (a value + domain, grounded
 *  in a produced run log) must exist after the spec. Distinct from the held-out
 *  `prediction` (which freezes a fit); this is the ordinary hypothesis-test prediction. */
function expectationProblem(recs: any[], cfg: ResearchConfig, cur: string): string | null {
  const ts = (r: any) => String(r.ts ?? "")
  const specTs = lastTs(recs, (r) => r.kind === "spec")
  const exps = recs.filter((r) => r.kind === "expectation" && ts(r) >= specTs)
  if (!exps.length)
    return "no `expectation` record — predict before you run: record({kind:'expectation', params:{log_path, expected, domain}}) with `expected` a number that appears in that run's log"
  // Any expectation may satisfy the gate; report the last one's problem otherwise.
  const problem = (ex: any): string | null => {
    if (!Number.isFinite(Number(ex.params?.expected))) return "the expectation's `expected` must be a number (predict a value)"
    const lp = String(ex.params?.log_path ?? "")
    if (!lp || !existsSync(resolve(cfg.root, lp))) return "the expectation's log_path must be an existing produced run"
    // The LAST run for that path (a reused path may have an older run).
    const run = recs
      .filter((r) => (r.kind === "run" || r.kind === "run_tests") && resolve(cfg.root, String(r.log_path ?? "")) === resolve(cfg.root, lp))
      .at(-1)
    if (!run) return "the expectation must cite a produced run (its log_path is not a run)"
    if (ts(ex) > ts(run))
      return "the expectation must PRECEDE its run — predict before you run: choose a log_path, record the expectation, then run with that log_path"
    if (stale(run, cfg)) return "stale expectation: it ran on a different tree"
    if (!logHasNumber(cfg.root, lp, ex.params?.expected)) return "the expected value must appear as a number in its run log"
    return null
  }
  const probs = exps.map(problem)
  return probs.some((p) => p === null) ? null : probs.at(-1)!
}

/** The oracle stage: a fresh, spec-bound, executed oracle with a replicated reference,
 *  a failing control, and an independent cross-check — plus the numbers the effect
 *  stage needs. Returns a problem, or the context. */
function oracleGate(
  recs: any[],
  input: any,
  cfg: ResearchConfig,
  producedLogs: Set<string>,
  cur: string,
  ncRun: any,
): { problem: string | null; ctx: { cand: any; spec: any; nums: number[]; mean: number; refMean: number; spread: number; stol: number; minSeeds: number } | null } {
  const ts = (r: any) => String(r.ts ?? "")
  const ol = String(input.oracle_log ?? "")
  const nc = String(input.negative_control_log ?? "")
  const minTs = [lastTs(recs, (r) => r.kind === "spec"), lastTs(recs, (r) => r.kind === "verdict")].sort().at(-1) ?? ""
  const cand = recs.filter((r) => r.kind === "oracle" && ts(r) >= minTs).at(-1)
  if (!cand) return { problem: "no `oracle` record — a verdict needs an executed oracle", ctx: null }
  const minSeeds = cfg.limits.requireReplication ? cfg.limits.minSeeds : 1
  const curFiles = treeManifest(cfg.root, treeOpts(cfg)) // build once; the tree can't change mid-check
  const prob = oracleProblem(cand, recs, cfg.root, producedLogs, minSeeds, cfg.limits.vacuousFactor)
  if (prob) return { problem: `verdict requires a fresh \`oracle\` record (after the last spec/verdict): ${prob}`, ctx: null }
  const candLogs = (cand.params.logs as any[]).map((l) => resolve(cfg.root, String(l)))
  if (!candLogs.includes(resolve(cfg.root, ol))) return { problem: "oracle_log must be one of the fresh oracle's own params.logs (not an unrelated run)", ctx: null }
  const nums = (cand.params.results as any[]).map(Number)
  const rnums = (cand.params.reference_results as any[]).map(Number)
  const mean = nums.reduce((a, b) => a + b, 0) / nums.length
  const refMean = rnums.reduce((a, b) => a + b, 0) / rnums.length
  const spread = std(nums)
  // The oracle must run the command the *spec* named, against the spec's reference.
  const spec = recs.filter((r) => r.kind === "spec" && ts(r) >= lastDone(recs)).at(-1)
  if (!spec) return { problem: "no *current* spec (after the last concluding verdict) — record({kind:'spec', ...}); the oracle is bound to the current contract", ctx: null }
  const scmd = Array.isArray(spec.params.oracle_cmd) ? spec.params.oracle_cmd.join(" ") : String(spec.params.oracle_cmd ?? "")
  const ccmd = Array.isArray(cand.params.cmd) ? cand.params.cmd.join(" ") : String(cand.params.cmd ?? "")
  if (!cmdCompatible(cand.params.cmd, spec.params.oracle_cmd)) return { problem: `the oracle cmd (\`${ccmd}\`) does not match the spec's oracle_cmd (\`${scmd}\`) — the oracle must run the specified command`, ctx: null }
  // The negative control must be the *same command* (prefix-match tolerates a
  // `--baseline`/`--perturb` flag) on a wrong/unchanged solution.
  if (!ncRun || !argvMatches(spec.params.oracle_cmd, ncRun.argv)) return { problem: "the negative control must run the spec's oracle_cmd on a wrong/unchanged solution (a bare `false` is not enough)", ctx: null }
  // The reference may be cited as a path, a command, or prose; resolve it to the
  // program that actually runs, so the binding is on the artifact, not the spelling.
  const ref = String(cand.params?.reference ?? "")
  const refProg = referenceProgram(ref, cfg.root)
  if (!refProg) return { problem: "the oracle must cite the spec's trusted reference (params.reference: an existing path or a command naming one)", ctx: null }
  const specProg = referenceProgram(String(spec.params.reference ?? ""), cfg.root)
  if (specProg && specProg !== refProg) return { problem: "the oracle's reference must be the spec's reference", ctx: null }
  const files: string[] = Array.isArray(spec.params.files) ? spec.params.files : []
  const refRel = relative(cfg.root, refProg).replace(/^\.\//, "")
  const refAttested = spec.params.reference_independent === true || input.attest?.reference_independent === true
  if (!refAttested && files.some((f) => {
    const n = relative(cfg.root, resolve(cfg.root, String(f))).replace(/^\.\//, "").replace(/\/$/, "")
    return n !== "" && (refRel === n || refRel.startsWith(n + "/"))
  }))
    return { problem: "the oracle's reference is under the spec's files — it may be the solver's own code, not a trusted reference (attest reference_independent to accept)", ctx: null }
  if (!recs.some((r) => (r.kind === "run" || r.kind === "run_tests") && (r.argv ?? []).some((t: any) => basename(String(t)) === basename(refProg))))
    return { problem: "the reference must be *executed* — a produced run whose argv contains it, not just cited", ctx: null }
  if (!spec.params.allow_relay) {
    const refLogs = ((cand.params.reference_logs as any[]) ?? []).map((l) => resolve(cfg.root, String(l)))
    const refResults = ((cand.params.reference_results as any[]) ?? []).map(Number)
    for (let i = 0; i < refLogs.length; i++) {
      const run = recs.find((r) => (r.kind === "run" || r.kind === "run_tests") && resolve(cfg.root, String(r.log_path ?? "")) === refLogs[i])
      if (run && argvRelaysResult(run.argv, refResults[i]))
        return { problem: "the reference relays its argument (it just prints the value passed in) — it must *compute* the number", ctx: null }
    }
  }
  // Reference independence: the verifier's attestation *overrides* the text heuristic;
  // `false` is a veto; absent → the heuristic governs. The architect can also clear it.
  if (input.attest?.reference_independent === false)
    return { problem: "the verifier judged the reference not independent — fix the reference, or re-attest", ctx: null }
  if (!refAttested) {
    const rip = referenceImportsCandidate(refProg, files, cfg.root)
    if (rip) return { problem: `${rip} — have the verifier attest reference_independent, or set spec.params.reference_independent:true`, ctx: null }
  }
  const stol = tolScaled(spec.params.tolerances, refMean)
  if (Number.isFinite(stol)) {
    if (cand.params.tolerance != null) {
      if (!(Number(cand.params.tolerance) <= stol)) return { problem: `the oracle tolerance (${cand.params.tolerance}) exceeds the spec's tolerances (${stol}) — the bound is the contract`, ctx: null }
    } else if (spread > stol) {
      return { problem: `the oracle's spread (${spread.toPrecision(3)}) exceeds the spec's tolerances (${stol}) and no params.tolerance is stated — state params.tolerance, or use {abs:…} if the metric is already a relative error`, ctx: null }
    }
  }
  // The independent cross-check must be an executed artifact on a *different* command,
  // disjoint from the reference logs, and must report the oracle's mean.
  const cc = String(input.cross_check_log ?? "")
  if (!cc || !existsSync(resolve(cfg.root, cc))) return { problem: "verdict requires an existing `cross_check_log` (an independent cross-check)", ctx: null }
  if ([ol, nc].some((x) => resolve(cfg.root, x) === resolve(cfg.root, cc))) return { problem: "cross_check_log must differ from oracle_log and negative_control_log", ctx: null }
  if (!producedLogs.has(resolve(cfg.root, cc))) return { problem: "cross_check_log must be a produced run log", ctx: null }
  const ccRun = recs.find((r) => (r.kind === "run" || r.kind === "run_tests") && resolve(cfg.root, String(r.log_path ?? "")) === resolve(cfg.root, cc))
  if (!ccRun) return { problem: "cross_check_log must be produced by a run/run_tests record (so the independent-check checks fire)", ctx: null }
  if (ccRun.agent && cand.agent && ccRun.agent === cand.agent)
    return { problem: "the independent cross-check must be produced by a *different* role than the oracle's author", ctx: null }
  if (stale(ccRun, cfg, curFiles)) return { problem: "stale cross-check: it ran on a different tree", ctx: null }
  if (argvMatches(cand.params.cmd, ccRun.argv)) return { problem: "cross_check_log must be a *different* command than the oracle (an independent method)", ctx: null }
  if (!spec.params.allow_relay && cmdRelaysValue(ccRun.argv.join(" "), [mean]))
    return { problem: "the cross_check command relays its argument (e.g. `echo <mean>`) — it is not an independent computation; use a program that computes the number", ctx: null }
  // A cross-check script (any argv token that resolves in-tree, e.g. `python cross.py`) that
  // names a candidate module may *be* the candidate (shared bugs).
  const ccProg = (ccRun.argv ?? []).map(String).find((a) => /\.(py|js|ts|mjs|cjs|rb|pl|sh)$/i.test(a) && existsSync(resolve(cfg.root, a)))
  if (ccProg && !spec.params.reference_independent && input.attest?.reference_independent !== true) {
    const rip = referenceImportsCandidate(ccProg, files, cfg.root)
    if (rip) return { problem: `the cross-check may reuse the candidate's code (${rip}) — it must be an independent method`, ctx: null }
  }
  // The verifier must *re-execute* the oracle itself (not just read the checker's record),
  // after the oracle ran — a fresh execution.
  // The verifier must *re-execute* the oracle itself (a real `run`, not a `run_tests` cache
  // hit), after the oracle, and its own log must reproduce the mean.
  const vtol = Number.isFinite(stol) ? stol : Math.max(1e-9, Math.abs(mean) * 1e-6)
  const vruns = recs.filter((r) => (r.kind === "run" || (r.kind === "run_tests" && r.action === "run")) && r.agent === "verifier" && ts(r) >= ts(cand) && argvMatches(spec.params.oracle_cmd, r.argv))
  const vrun = vruns
    .filter((r) => (r.exit_code == null || r.exit_code === 0) && r.log_path && logConfirms(cfg.root, String(r.log_path), mean, vtol))
    .at(-1)
  if (!vrun) return { problem: "the verifier must successfully re-run the oracle itself (a `run` of the spec's oracle_cmd) whose own log reproduces the mean — not a cached re-use", ctx: null }
  if (stale(vrun, cfg, curFiles)) return { problem: "stale verifier re-run: it ran on a different tree — re-run the oracle", ctx: null }
  const refLogs = (cand.params.reference_logs as any[]).map((l) => resolve(cfg.root, String(l)))
  if (refLogs.includes(resolve(cfg.root, cc))) return { problem: "cross_check_log must differ from the reference logs (the cross-check must not be the reference)", ctx: null }
  const cstol = Number.isFinite(Number(spec.params.cross_check_tolerance)) ? Number(spec.params.cross_check_tolerance) : (Number.isFinite(stol) ? stol : Math.max(1e-9, Math.abs(mean) * 1e-6))
  if (vacuous(cstol, mean, spread, cfg.limits.vacuousFactor)) return { problem: `cross_check_tolerance (${cstol}) is far larger than the mean — the cross-check becomes vacuous`, ctx: null }
  if (!logConfirms(cfg.root, cc, mean, cstol))
    return { problem: `the cross_check_log must *confirm* — report the oracle's mean (${mean.toPrecision(4)}) within tolerance; a bare run is not an independent check`, ctx: null }
  // The oracle's seed runs must have executed on the current tree.
  for (const l of cand.params.logs as any[]) {
    const run = recs.find((r) => (r.kind === "run" || r.kind === "run_tests") && resolve(cfg.root, String(r.log_path ?? "")) === resolve(cfg.root, String(l)))
    if (run && stale(run, cfg, curFiles)) return { problem: "stale oracle: a seed run executed on a different tree — re-run the oracle", ctx: null }
  }
  if (Array.isArray(cand.params.reference_logs)) {
    for (const l of cand.params.reference_logs as any[]) {
      const run = recs.find((r) => (r.kind === "run" || r.kind === "run_tests") && resolve(cfg.root, String(r.log_path ?? "")) === resolve(cfg.root, String(l)))
      if (run && stale(run, cfg, curFiles)) return { problem: "stale reference: a reference run executed on a different tree — re-run it", ctx: null }
    }
  }
  if (stale(cand, cfg, curFiles)) return { problem: `stale oracle: recorded on tree ${String(cand.tree_hash ?? "").slice(0, 8)}, working tree is ${cur.slice(0, 8)} — re-run the oracle`, ctx: null }
  return { problem: null, ctx: { cand, spec, nums, mean, refMean, spread, stol, minSeeds } }
}

/** The effect stage: force the claim from the numbers vs the baseline, constrain parity,
 *  and compute `pass` (the PASS matrix). Returns a problem or null. */
function effectProblem(
  recs: any[], spec: any, cfg: ResearchConfig, input: any, claim: string, parity: string,
  v: { cand: any; nums: number[]; mean: number; refMean: number; spread: number; stol: number; minSeeds: number; ncText: string; hasAnchor: boolean; anchorMean: number; atol: number; anchorVals: any[] },
): string | null {
  const { cand, nums, mean, refMean, spread, stol, minSeeds, ncText, hasAnchor, anchorMean, atol, anchorVals } = v
  const ts = (r: any) => String(r.ts ?? "")
  const frame = recs.filter((r) => r.kind === "frame" && ts(r) >= lastDone(recs)).at(-1)
  if (!frame) return "no *current* grounded frame (after the last concluding verdict) — a concluding verdict must be compared to a current baseline"
  const prob2 = frameProblem(recs, frame, "", cfg.root)
  if (prob2) return `the frame is no longer grounded: ${prob2}`
  const raw = frame.params?.baseline?.result
  const bnum = Number(raw)
  if (!Number.isFinite(bnum)) return `baseline.result ("${raw}") is not numeric — the effect cannot be compared to the spread`
  const brec = recs.filter((r) => r.kind === "baseline" && (!ts(frame) || ts(r) <= ts(frame))).at(-1)
  const bres: any[] = Array.isArray(brec?.params?.results) ? brec.params.results : []
  const base = bres.length ? bres.map(Number).reduce((a: number, x: number) => a + x, 0) / bres.length : bnum
  const baseSpread = bres.length ? std(bres.map(Number)) : 0
  const minEffect = Number.isFinite(Number(spec.params.min_effect)) ? Number(spec.params.min_effect) : 0
  const dir = String(frame.params?.direction ?? "any").toLowerCase()
  // Declared *properties*: either a one-sided resource bound (`{name, max|baseline}`)
  // or a two-sided target (`{name, target, tol}`) — so a property meant as "≈ X"
  // (e.g. an exponent ≈2) is not silently satisfied by a wildly different value.
  for (const pr of Array.isArray(spec.params.properties) ? spec.params.properties : []) {
    const val = Number(cand.params?.properties?.[pr.name])
    if (!Number.isFinite(val)) return `spec declares property \`${pr.name}\` — record its measured value in oracle.params.properties.${pr.name}`
    const eps = (x: number) => Math.max(1e-9, Math.abs(x) * 1e-9)
    const inALog = (x: number) => (cand.params.logs as any[]).some((l) => logHasNumberWithin(cfg.root, String(l), x, eps(x)))
    if (!inALog(val)) return `property \`${pr.name}\` (${val}) must appear in a produced seed log — it must be measured`
    const target = Number(pr.target)
    if (Number.isFinite(target) && Number.isFinite(Number(pr.tol))) {
      const tol = Number(pr.tol)
      if (vacuous(tol, target, 0, cfg.limits.vacuousFactor)) return `property \`${pr.name}\` tol (${tol}) is far larger than the target (${target}) — vacuous`
      if (Math.abs(val - target) > tol) return `property \`${pr.name}\` (${val}) is not within tol (${tol}) of the target (${target})`
      continue
    }
    const base = Number(pr.baseline)
    const bound = Math.min(Number.isFinite(Number(pr.max)) ? Number(pr.max) : Infinity, Number.isFinite(base) ? base : Infinity)
    // Guard the binding bound against the achieved value (scale floored at 1). Live for a
    // resource property: only a >factor× cut or ceiling is flagged.
    if (vacuous(bound, Math.max(Math.abs(val), 1), 0, cfg.limits.vacuousFactor))
      return `property \`${pr.name}\` bound (${bound}) is far larger than the value (${val}) — the bound is vacuous`
    // The baseline must be the *reproduced* one (in the frame's baseline run), not typed.
    if (Number.isFinite(base) && !logHasNumberWithin(cfg.root, String(frame.params?.baseline?.log ?? ""), base, eps(base)))
      return `property \`${pr.name}\` baseline (${base}) must appear in the frame's reproduced baseline log — it must be measured, not typed`
    if (val > bound) return `property \`${pr.name}\` (${val}) exceeds its bound (${bound}) — the change does not meet the spec`
    if (Number.isFinite(base) && !(val < base)) return `property \`${pr.name}\` (${val}) is not below its baseline (${base}) — the resource was not cut`
  }
  // For an improvement task the control must be the *unchanged* solution, so any
  // number it reports must be the baseline's.
  if (dir !== "any") {
    const ncNums = (ncText.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(Number).filter(Number.isFinite)
    // A measured baseline is rounded (RSS in whole MB), so allow a 0.1% slack —
    // else a control that reproduces 1691 vs a typed 1690 would be called wrong.
    if (ncNums.length && !ncNums.some((n) => Math.abs(n - base) <= Math.max(baseSpread, Math.abs(base) * 1e-3, 1e-9)))
      return `the negative control must run the unchanged solution — its number(s) are not the baseline (${base.toPrecision(4)})`
  }
  const diff = mean - base
  const E = Math.abs(diff)
  // The uncertainty of the *difference of means* is the standard error (proportional
  // to 1/sqrt(n)), not the raw std — else replicating could not tighten the floor.
  const nBase = bres.length || 1
  const se = Math.sqrt((spread * spread) / nums.length + (baseSpread * baseSpread) / nBase)
  // A deterministic solver gives identical seed results (se = 0), so the seeds would be
  // silently decorative; fall back to the oracle's *declared* noise floor instead.
  const declared = spread === 0 && baseSpread === 0 ? Number(cand.params?.tolerance) : NaN
  const floor = Number.isFinite(declared) && declared > 0 ? declared : se
  // The effect must clear *two* standard errors (~95%); a 1-SE test false-positives ~32%.
  const noise = 2 * floor
  const theta = Math.max(noise, minEffect)
  const dirOk = dir === "higher" ? diff > 0 : dir === "lower" ? diff < 0 : true
  const candRefNow = Number.isFinite(stol) ? Math.abs(mean - refMean) <= stol : true
  let eff: string
  if (minEffect > 0 && noise >= minEffect && E <= noise) eff = "undetermined"
  else if (E > theta) eff = dir === "any" ? (candRefNow ? "supported" : "refuted") : dirOk ? "supported" : "refuted"
  else eff = "reproduced"
  if (claim !== eff)
    return `claim "${claim}" does not match the evidence (effect is "${eff}", want direction ${dir}): supported needs |effect| > max(noise ${noise.toPrecision(3)}, min_effect ${minEffect}) in the frame's direction, refuted the opposite, reproduced within, undetermined when noise ≥ min_effect`
  if (claim === "undetermined") {
    if (!(minEffect > 0)) return "an `undetermined` verdict needs spec.params.min_effect (the pre-registered effect floor)"
    // To shrink the standard error to `min_effect`, n must grow by (noise/min_effect)²
    // (noise ∝ 1/√n), so scale the *current* seed count, not the floor.
    const need = Math.max(Math.ceil(nums.length * Math.pow(noise / minEffect, 2)), minSeeds, nums.length + 1)
    const sn = Number(input.seeds_needed)
    if (!Number.isFinite(sn) || sn < need) return `an underpowered verdict must record seeds_needed >= ${need} (derived from noise/min_effect)`
  }

  // ---- Parity + the PASS matrix (a transitive conjunction). ----
  const cand_ref = Number.isFinite(stol) ? Math.abs(mean - refMean) <= stol : true
  const ref_anchor = hasAnchor ? Math.abs(refMean - anchorMean) <= atol : true
  const cand_anchor = hasAnchor ? Math.abs(mean - anchorMean) <= atol : true
  if (claim === "supported" || claim === "reproduced") {
    if (parity === "match" && !(cand_ref && ref_anchor && cand_anchor))
      return `parity "match" but the numbers disagree (cand≈ref ${cand_ref}, ref≈anchor ${ref_anchor}, cand≈anchor ${cand_anchor})`
    if (parity === "diverge") {
      if (!hasAnchor) return `parity "diverge" needs an external anchor to arbitrate the overturn`
      if (anchorVals.length < 2) return "a divergence/overturn needs a >=2-point anchor (a curve)"
      if (!(cand_anchor && !ref_anchor)) return `parity "diverge" needs the candidate to side with the anchor and the reference not to (cand≈anchor ${cand_anchor}, ref≈anchor ${ref_anchor})`
      if (nums.length < 3) return "a divergence/overturn needs >=3 seeds"
    }
  }
  if (claim === "refuted" && parity) {
    // `parity` describes the candidate-vs-reference relation; it must match the
    // numbers, else a `refuted` stores an unchecked/contradictory parity.
    const want = cand_ref ? "match" : "diverge"
    if (parity !== want)
      return `a refuted with ${cand_ref ? "a reference-matching" : "an off-reference"} candidate must use parity "${want}" (got "${parity}", cand≈ref ${cand_ref})`
    if (parity === "diverge") {
      if (!hasAnchor) return "a divergent refutation needs an external anchor"
      if (!(cand_anchor && !ref_anchor)) return `parity "diverge" needs the candidate to side with the anchor and the reference not to (cand≈anchor ${cand_anchor}, ref≈anchor ${ref_anchor})`
    }
  }
  const correct = parity === "match" ? cand_ref && ref_anchor && cand_anchor : cand_anchor && !ref_anchor
  // A `refuted` is a claim about the *effect*, so it is only sound if the candidate
  // is a correct implementation: for a directional hypothesis it must match the
  // reference (and the reference must match the anchor, or the reference is a
  // strawman). For `direction:"any"` the hypothesis *is* "matches the reference",
  // so a refutation is the candidate being off it. `undetermined` is a replicate-more
  // terminal — correctness is not yet claimed.
  const pass = claim === "undetermined" ? true : claim === "refuted" ? (dir === "any" ? !cand_ref : cand_ref && ref_anchor) : correct
  if ((input.pass === true) !== pass)
    return `pass=${input.pass === true} but the matrix says ${pass} (claim "${claim}", parity "${parity}") — supported/reproduced need correctness, a directional refuted needs cand≈ref (${cand_ref}) and ref≈anchor (${ref_anchor})`
  return null
}

/** Why a verdict is not sound. Shared by the `verdict` tool and `record({kind:"verdict"})`
 *  so the gate cannot be bypassed. Returns a message or null. */
export function verdictProblem(recs: any[], input: any, cfg: ResearchConfig, producedLogs: Set<string>): string | null {
  const ts = (r: any) => String(r.ts ?? "")
  const ol = String(input.oracle_log ?? "")
  const nc = String(input.negative_control_log ?? "")
  let claim = String(input.claim ?? "")
  const parity = input.parity ? String(input.parity) : "match"
  const CLAIMS = ["supported", "refuted", "reproduced", "undetermined"]
  if (!CLAIMS.includes(claim)) return `claim must be ${CLAIMS.join("|")} (got "${input.claim}")`
  if (parity !== "match" && parity !== "diverge") return `parity must be "match" or "diverge" (got "${parity}")`
  if (!ol || !existsSync(resolve(cfg.root, ol))) return "verdict requires an existing `oracle_log`"
  if (!nc || !existsSync(resolve(cfg.root, nc))) return "verdict requires an existing `negative_control_log`"
  if (resolve(cfg.root, nc) === resolve(cfg.root, ol)) return "negative_control_log must differ from oracle_log"
  for (const [name, log] of [["oracle_log", ol], ["negative_control_log", nc]] as const) {
    if (!producedLogs.has(resolve(cfg.root, log))) return `verdict requires ${name} to be a produced run log`
  }
  // The negative control must be a run that actually FAILED (it proves the oracle
  // discriminates). It is produced by the spec's `oracle_cmd` on a wrong/unchanged
  // solution — a `--baseline` flag keeps the tree constant, so it must be on the
  // current tree (checked below).
  const ncRun = recs.find((r) => (r.kind === "run" || r.kind === "run_tests") && resolve(cfg.root, String(r.log_path ?? "")) === resolve(cfg.root, nc))
  let ncText = ""
  try {
    ncText = readFileSync(resolve(cfg.root, nc), "utf8")
  } catch {}
  const failed = typeof ncRun?.exit_code === "number" ? ncRun.exit_code !== 0 : /\b(fail|failed|failure|traceback|refut)/i.test(ncText)
  if (!failed) return "negative_control_log must be a run that FAILED (non-zero exit or a FAIL marker) — it proves the oracle is discriminating"
  const cur = treeHash(cfg.root, treeOpts(cfg))
  if (ncRun && stale(ncRun, cfg)) return "stale negative control: it ran on a different tree — re-run it"

  {
    const gate = oracleGate(recs, input, cfg, producedLogs, cur, ncRun)
    if (gate.problem) return gate.problem
    const { cand, spec, nums, mean, refMean, spread, stol, minSeeds } = gate.ctx!

    // Optional cost/latency budget: if the spec declares one, the *candidate* seed
    // runs must meet it (the reference is a trusted computation; its cost may differ).
    const maxS = Number(spec.params.max_seconds)
    const maxRss = Number(spec.params.max_rss_kb)
    if (Number.isFinite(maxS) || Number.isFinite(maxRss)) {
      for (const l of cand.params.logs as any[]) {
        const run = recs.find((r) => (r.kind === "run" || r.kind === "run_tests") && resolve(cfg.root, String(r.log_path ?? "")) === resolve(cfg.root, String(l)))
        if (Number.isFinite(maxS)) {
          if (run?.duration_s == null) return `spec.params.max_seconds is set but a seed run recorded no duration`
          if (Number(run.duration_s) > maxS) return `a seed run took ${run.duration_s}s > spec.params.max_seconds (${maxS})`
        }
        if (Number.isFinite(maxRss)) {
          if (run?.peak_rss_kb == null) return `spec.params.max_rss_kb is set but a seed run recorded no RSS — run with measure:true (needs /usr/bin/time on Linux)`
          if (Number(run.peak_rss_kb) > maxRss) return `a seed run used ${run.peak_rss_kb} KB > spec.params.max_rss_kb (${maxRss})`
        }
      }
    }

    // ---- The external anchor: correctness is bound to something outside the repo. ----
    const abp = anchorBindingProblem(recs, spec, ts(cand), String(cand.agent ?? ""), cfg)
    if (abp) return abp
    const specTs = ts(spec)
    const anchorsAfterSpec = recs.filter((r) => r.kind === "anchor" && ts(r) >= specTs)
    const predating = anchorsAfterSpec.filter((r) => ts(r) <= ts(cand))
    const anchorRec = predating.at(-1) ?? anchorsAfterSpec.at(-1)
    const er: any = spec.params.external_reference ?? {}
    const atol = Number(er.tol)
    const anchorVals: any[] = anchorRec
      ? Array.isArray(anchorRec.values)
        ? anchorRec.values
        : Array.isArray(anchorRec.params?.values)
          ? anchorRec.params.values
          : []
      : []
    const hasAnchor = !!anchorRec && Number.isFinite(atol) && anchorVals.length > 0
    if (anchorRec && !hasAnchor) return "the anchor record must carry numeric values and the spec an external_reference.tol"
    // Every verdict needs the verifier's own read of the semantic properties code cannot
    // judge. `anchor_external` is only required when an anchor actually exists.
    {
      const a: any = input.attest
      if (!a || typeof a !== "object") return "a verdict needs an `attest` — the verifier's read of {reference_independent, anchor_external, control_valid, log_confirms}"
      for (const k of ["control_valid", "log_confirms"] as const)
        if (a[k] !== true) return `the verifier must attest \`${k}\` (read it and confirm) — attest.${k} is not true`
      if (hasAnchor && a.anchor_external !== true) return "the verifier must attest `anchor_external` (read the anchor program) — attest.anchor_external is not true"
      // `reference_independent` is optional: if omitted, the reference-import heuristic governs;
      // if set true, it overrides the heuristic (the verifier's read wins).
    }
    const anchorMean = hasAnchor ? anchorVals.map(Number).reduce((a, b) => a + b, 0) / anchorVals.length : NaN
    if (hasAnchor && vacuous(atol, anchorMean, spread, cfg.limits.vacuousFactor))
      return `external_reference.tol (${atol}) is far larger than the anchor (|${anchorMean.toPrecision(3)}|) — parity becomes vacuous`
    if (anchorRec && typeof (anchorRec.data ?? anchorRec.params?.data) === "object") {
      for (const [p, h] of Object.entries((anchorRec.data ?? anchorRec.params?.data) as Record<string, string>)) {
        try {
          const abs = resolve(cfg.root, p)
          const target = existsSync(abs) ? abs : programPath(p, cfg.root)
          if (!target) return `the anchor's program/data \`${p}\` is missing`
          const cur2 = createHash("sha256").update(readFileSync(target)).digest("hex").slice(0, 16)
          if (cur2 !== h) return `the anchor's data \`${p}\` changed since the anchor ran — the anchor's input is not pinned`
        } catch {
          return `the anchor's data \`${p}\` is missing`
        }
      }
    }
    if (spec.params.held_out_hashes && spec.params.held_out) {
      for (const [k, h] of Object.entries(spec.params.held_out_hashes as Record<string, string>)) {
        try {
          const cur2 = createHash("sha256").update(readFileSync(resolve(cfg.root, String(spec.params.held_out[k])))).digest("hex")
          if (cur2 !== h) return `the held-out ${k} data changed since the spec — re-run the anchor/fit`
        } catch {
          return `the held-out ${k} data is missing`
        }
      }
    }
    // The reference validated against the paper's published curve, if declared.
    const rs: any = spec.params.reference_source ?? {}
    if (rs.cmd) {
      const rsRec = recs.filter((r) => r.kind === "ref_source" && ts(r) >= specTs).at(-1)
      if (!rsRec) return "spec.params.reference_source is set — run it (anchor({which:'reference_source'})) so the reference is validated against the paper"
      const rsVals: any[] = Array.isArray(rsRec.values) ? rsRec.values : (rsRec.params?.values ?? [])
      const rstol = Number(rs.tol)
      if (rsRec.data ?? rsRec.params?.data) {
        for (const [dp, dh] of Object.entries((rsRec.data ?? rsRec.params?.data) as Record<string, string>)) {
          try {
            const abs = resolve(cfg.root, dp)
            const target = existsSync(abs) ? abs : programPath(dp, cfg.root)
            if (!target) return `the paper data \`${dp}\` is missing`
            const cur2 = createHash("sha256").update(readFileSync(target)).digest("hex").slice(0, 16)
            if (cur2 !== dh) return `the paper data \`${dp}\` changed since the ref_source ran`
          } catch {
            return `the paper data \`${dp}\` is missing`
          }
        }
      }
      if (Number.isFinite(rstol) && rsVals.length) {
        const rsMean = rsVals.map(Number).reduce((a, b) => a + b, 0) / rsVals.length
        if (vacuous(rstol, rsMean, spread, cfg.limits.vacuousFactor)) return "reference_source.tol is far larger than the paper value — the check becomes vacuous"
        if (Math.abs(refMean - rsMean) > rstol)
          return `the reference does not match the paper's published value (|${refMean.toPrecision(4)} − ${rsMean.toPrecision(4)}| > ${rstol}) — the reference may be a strawman`
      }
    }
    // The held-out prediction: a quantity NOT fit, with the fit parameters frozen.
    const pp = predictionProblem(recs, spec, cfg, cur)
    if (pp) return pp
    // Predict before you run: a per-run expectation must exist (the discipline's artifact).
    const xp = expectationProblem(recs, cfg, cur)
    if (xp) return xp

    // ---- The frame, the baseline, the effect table. ----
    const ep = effectProblem(recs, spec, cfg, input, claim, parity, { cand, nums, mean, refMean, spread, stol, minSeeds, ncText, hasAnchor, anchorMean, atol, anchorVals })
    if (ep) return ep
    if (spec.params.convergence && (claim === "supported" || claim === "reproduced")) {
      const conv = recs.filter((r) => r.kind === "convergence" && ts(r) >= specTs).at(-1)
      if (!conv) return "spec.params.convergence is set — record a fresh convergence study ({kind:'convergence', params:{knob, points}}) before a positive verdict"
      if (String(conv.params?.knob) !== String(spec.params.convergence.knob)) return "the convergence record's knob must match spec.convergence.knob"
    }
  }
  if (cfg.limits.maxAttempts > 0 && claim === "undetermined") {
    const frameTs = lastTs(recs, (r) => r.kind === "frame")
    const n = recs.filter((r) => r.kind === "verdict" && (r.claim ?? r.params?.claim) === "undetermined" && ts(r) >= frameTs).length
    if (n >= cfg.limits.maxAttempts) return `attempt budget exhausted (${n}/${cfg.limits.maxAttempts} undetermined verdicts since the frame) — re-frame (this resets the budget); the evidence still forces \`undetermined\`, so a concluding claim needs a fresh frame`
  }
  return null
}


export function registerTools(ctx: any, cfg: ResearchConfig) {
  const { logDir, cachePath, provPath } = statePaths(cfg)
  // Handles for detached runs, resolved by `poll` (so the run record is written once,
  // with a real exit code — a detached submit must not skip the exit check).
  const detached = new Map<string, { proc: any; logPath: string; exitPath: string; argv: string[]; tree: string; tree_files: Record<string, string>; started: number; cwd: string; env: any; timedOut: boolean }>()
  const defaultTimeoutS = cfg.limits.runGateSeconds > 0 ? cfg.limits.runGateSeconds : undefined
  // Set up git state inside an *existing* repo on first harness tool use. Never
  // `git init` here: the research agent checks and asks the user, so running from
  // e.g. $HOME doesn't turn the whole home dir into a repo.
  let gitEnsured = false
  const readyGit = (context: any) => {
    if (!context?.agent || !RESEARCH_AGENTS.has(context.agent)) return
    if (gitEnsured) return
    if (!isGitRepo(cfg.root)) return
    gitEnsured = true
    ensureGitIdentity(cfg.root, cfg.paths.stateDir)
  }

  // Harness tools are research-agent-only (they may still be reachable via Code
  // Mode for other agents, where tool-hiding does not apply).
  const researchOnly = (context: any) => {
    if (context?.agent && !RESEARCH_AGENTS.has(context.agent)) {
      throw new Error(`"${context.agent}" is not a research agent — harness tools (run/log/run_tests/record/verdict) are research-only`)
    }
  }

  ctx.tool.transform((editor: any) => {
    editor.add({
      name: "run",
      description:
        "Run one program with argv (no shell chaining). Full stdout+stderr is captured to a log file; you get exit code, a head/tail preview, and log_path.",
      input: {
        type: "object",
        properties: {
          command: { type: "string", description: "Program to execute (argv[0])." },
          args: { type: "array", items: { type: "string" } },
          cwd: { type: "string" },
          timeout_s: { type: "number", description: "Wall-clock cap (default: limits.run_gate_seconds)." },
          env: { type: "object", additionalProperties: { type: "string" } },
          measure: { type: "boolean", description: "Also record peak RSS and a hardware fingerprint (for cost/memory claims)." },
          detach: { type: "boolean", description: "Submit and return immediately (for long/HPC jobs); call `poll` to record the result." },
          log_path: { type: "string", description: "Use this log path (resolved against the project root) instead of a random one — lets you record an `expectation` before the run. Prefer a path under the state dir (e.g. .research/logs/pred.log) so the log is not a tree change." },
        },
        required: ["command"],
        additionalProperties: false,
      },
      execute: async (input: any, context: any) => {
        researchOnly(context)
        readyGit(context)
        const argv = [String(input.command), ...((input.args as string[]) ?? [])]
        const cwd = input.cwd ? resolve(cfg.root, input.cwd) : cfg.root
        // A caller-chosen log path lets the agent record a prediction *before* the run.
        const wantLog = input.log_path ? resolve(cfg.root, String(input.log_path)) : undefined
        const timeoutMs = timeoutMsOf(input.timeout_s, defaultTimeoutS)
        await ctx.permission.assert({
          sessionID: context.sessionID,
          agent: context.agent,
          source: { type: "tool", messageID: context.messageID, id: context.id },
          action: "run",
          resources: argv,
        })
        // Stamp the tree *before* the process starts, so the run is bound to the code
        // that executed (an edit made while a long job runs must show as stale).
        const tree = treeHash(cfg.root, treeOpts(cfg))
        const treeFiles = treeManifest(cfg.root, treeOpts(cfg))
        if (input.detach === true) {
          mkdirSync(logDir, { recursive: true })
          const logPath = wantLog ?? join(logDir, randomUUID().replace(/-/g, "").slice(0, 16) + ".log")
          mkdirSync(dirname(logPath), { recursive: true })
          const fd = openSync(logPath, "w")
          writeSync(fd, "$ " + argv.map(shq).join(" ") + "\n")
          // Run under a thin `sh` wrapper that writes the real exit code to a sidecar
          // file and exits with it. The sidecar survives a plugin reload, so `poll`'s
          // reload fallback reads the true code instead of guessing from the log/PID.
          const exitPath = logPath + ".exit"
          try {
            rmSync(exitPath)
          } catch {}
          const script = 'o="$0"; "$@"; c=$?; printf "%s" "$c" > "$o"; exit $c'
          const prefix = input.measure === true && existsSync("/usr/bin/time") ? ["/usr/bin/time", "-v"] : []
          const proc = Bun.spawn([...prefix, "sh", "-c", script, exitPath, ...argv], {
            cwd,
            env: { ...process.env, ...(input.env ?? {}) },
            stdout: fd,
            stderr: fd,
            detached: true,
          })
          const h = { proc, logPath, exitPath, argv, tree, tree_files: treeFiles, started: Date.now(), cwd, env: input.env, timedOut: false }
          if (timeoutMs && timeoutMs > 0) {
            const t = setTimeout(() => {
              h.timedOut = true
              try {
                process.kill(-proc.pid, "SIGKILL")
              } catch {}
              // The killed wrapper can't write its own sidecar — write the timeout
              // code so `poll` (incl. after a reload) reports 124, not a guess.
              try {
                writeFileSync(h.exitPath, "124")
              } catch {}
              try {
                const c = readCache(cachePath)
                if (c.__detached?.[logPath]) {
                  c.__detached[logPath].timedOut = true
                  writeFileSync(cachePath, JSON.stringify(c))
                }
              } catch {}
            }, timeoutMs)
            void proc.exited.then(() => clearTimeout(t))
          }
          closeSync(fd)
          detached.set(logPath, h)
          // Persist the handle so a config reload / restart does not lose the run.
          try {
            const cache = readCache(cachePath)
            cache.__detached = { ...(cache.__detached ?? {}), [logPath]: { pid: proc.pid, argv, tree, tree_files: treeFiles, started: h.started, cwd, env: input.env, timedOut: false, exitPath, timeoutMs } }
            mkdirSync(dirname(cachePath), { recursive: true })
            writeFileSync(cachePath, JSON.stringify(cache))
          } catch {}
          return { content: JSON.stringify({ detached: true, log_path: logPath, pid: proc.pid, note: "call poll({log_path}) to record the result" }) }
        }
        const res = await execCapture(argv, {
          cwd,
          env: input.env,
          timeoutMs,
          logDir,
          measure: input.measure === true,
          logPath: wantLog,
        })
        appendProv(provPath, {
          ts: new Date().toISOString(),
          kind: "run",
          agent: context.agent,
          session: context.sessionID,
          cwd,
          argv,
          measured: input.measure === true,
          peak_rss_kb: res.peakRssKb,
          hardware: hardware(),
          env: input.env,
          tree_hash: tree,
          tree_files: treeFiles,
          exit_code: res.code,
          timed_out: res.timedOut,
          duration_s: +(res.durationMs / 1000).toFixed(3),
          log_path: res.logPath,
        })
        return {
          content: JSON.stringify({
            exit_code: res.code,
            timed_out: res.timedOut,
            duration_s: +(res.durationMs / 1000).toFixed(2),
            peak_rss_kb: res.peakRssKb,
            log_path: res.logPath,
            head: headLines(res.text, 15),
            tail: tailLines(res.text, 60),
          }),
        }
      },
    })

    editor.add({
      name: "log",
      description: "Inspect a captured log file (grep/tail/head) without re-running the command.",
      input: {
        type: "object",
        properties: {
          path: { type: "string" },
          grep: { type: "string" },
          tail: { type: "number" },
          head: { type: "number" },
        },
        required: ["path"],
        additionalProperties: false,
      },
      execute: async (input: any, context: any) => {
        researchOnly(context)
        return {
          content: readLog(resolve(cfg.root, String(input.path)), {
            grep: input.grep,
            tail: input.tail,
            head: input.head,
          }),
        }
      },
    })

    editor.add({
      name: "anchor",
      description:
        "Run the spec's external anchor and machine-read its value(s) from the program's own stdout (a spec-pinned `parse` regex). Binds correctness to something outside the repo. Run it after the spec and BEFORE the oracle, by a role different from the oracle's (the anchor must predate and be independent of the candidate). which='external' (default) or 'reference_source'.",
      input: {
        type: "object",
        properties: { which: { type: "string", enum: ["external", "reference_source"] } },
        additionalProperties: false,
      },
      execute: async (input: any, context: any) => {
        researchOnly(context)
        readyGit(context)
        let recs: any[] = []
        try {
          recs = readFileSync(provPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
        } catch {}
        const spec = recs.filter((r) => r.kind === "spec").at(-1)
        if (!spec) throw new Error("no spec — record the spec (with external_reference) before running the anchor")
        const which = input.which === "reference_source" ? "reference_source" : "external"
        const field = which === "external" ? "external_reference" : "reference_source"
        const src: any = spec.params?.[field]
        if (!src || !Array.isArray(src.cmd) || !src.cmd.length)
          throw new Error(`spec.params.${field} must carry a cmd (argv) — the external ${which} program`)
        const argv = src.cmd.map(String)
        // Re-check at run time: a program created after the spec (name-before-create)
        // is now visible, so a shim can't slip through the spec-time check.
        const shim = anchorShimProblem(argv, cfg.root)
        if (shim && !src.shim) throw new Error(`${shim}`)
        await ctx.permission.assert({
          sessionID: context.sessionID,
          agent: context.agent,
          source: { type: "tool", messageID: context.messageID, id: context.id },
          action: "run",
          resources: argv,
        })
        const res = await execCapture(argv, { cwd: cfg.root, logDir, timeoutMs: timeoutMsOf(undefined, defaultTimeoutS) })
        if (res.code !== 0) throw new Error(`the anchor program exited ${res.code} — fix external_reference.cmd before relying on it`)
        // Strip the `$ <argv>` header line so a `key=value` arg can't double-match.
        const text = res.text.split("\n").slice(1).join("\n")
        const values: number[] = []
        const parse = String(src.parse ?? "")
        if (parse) {
          let re: RegExp
          try {
            re = new RegExp(parse, "g")
          } catch {
            throw new Error(`external_reference.parse is not a valid regex: ${parse}`)
          }
          for (const m of text.matchAll(re)) {
            const v = Number(m[1] ?? m[0])
            if (Number.isFinite(v)) values.push(v)
          }
        } else {
          for (const m of text.matchAll(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g)) {
            const v = Number(m[0])
            if (Number.isFinite(v)) values.push(v)
          }
        }
        if (!values.length) throw new Error(`the anchor produced no parseable number (parse=${JSON.stringify(parse)}, exit ${res.code})`)
        if (!spec.params.allow_relay && cmdRelaysValue(argv.join(" "), values)) throw new Error("the anchor value appears in the cmd — the program relays its argument; use a program that computes it")
        const data = dataHashes(argv, cfg.root)
        // Pin the anchor program itself (incl. a bare PATH name) so it can't change.
        const pp = programPath(argv[0], cfg.root)
        if (pp) {
          try {
            data[argv[0]] = createHash("sha256").update(readFileSync(pp)).digest("hex").slice(0, 16)
          } catch {}
        }
        appendProv(provPath, {
          ts: new Date().toISOString(),
          kind: which === "external" ? "anchor" : "ref_source",
          agent: context.agent,
          values,
          source: src.source,
          cmd: argv,
          shim: !!shim,
          data,
          log_path: res.logPath,
          tree_hash: treeHash(cfg.root, treeOpts(cfg)),
          tree_files: treeManifest(cfg.root, treeOpts(cfg)),
        })
        return { content: JSON.stringify({ values, source: src.source, log_path: res.logPath }) }
      },
    })

    editor.add({
      name: "poll",
      description: "Wait for a detached `run` to finish and record it ONCE (exit code + log) — so a detached job's exit check is real, not skipped.",
      input: { type: "object", properties: { log_path: { type: "string" } }, required: ["log_path"], additionalProperties: false },
      execute: async (input: any, context: any) => {
        researchOnly(context)
        const lp = String(input.log_path)
        const h = detached.get(lp)
        if (!h) {
          // Resolved after a config reload: fall back to the persisted handle + liveness.
          const cache = readCache(cachePath)
          const ph = cache.__detached?.[lp]
          if (!ph) throw new Error("no detached run for that log_path (detach it first, or it was already polled)")
          const exitPath = String(ph.exitPath ?? lp + ".exit")
          // The wrapper writes the real exit code here; prefer it over a PID guess.
          let code: number | undefined
          try {
            const n = Number(readFileSync(exitPath, "utf8").trim())
            if (Number.isFinite(n)) code = n
          } catch {}
          if (code === undefined) {
            let alive = true
            try {
              process.kill(ph.pid, 0)
            } catch {
              alive = false
            }
            if (alive) {
              // The reload killed the in-process timer; re-enforce the timeout here.
              const tmo = Number(ph.timeoutMs)
              if (Number.isFinite(tmo) && tmo > 0 && Date.now() - Number(ph.started ?? 0) > tmo) {
                try {
                  process.kill(-Number(ph.pid), "SIGKILL")
                } catch {}
                try {
                  writeFileSync(exitPath, "124")
                } catch {}
                code = 124
                ;(ph as any).timedOut = true
              } else {
                return { content: JSON.stringify({ running: true, log_path: lp }) }
              }
            }
          }
          let text = ""
          try {
            text = readFileSync(lp, "utf8")
          } catch {}
          if (code === undefined) {
            if (ph.timedOut === true) code = 124
            else code = /(^|\n)\s*(?:Traceback|Error)|\bFAIL\b/.test(text) ? 1 : 0
          }
          appendProv(provPath, {
            ts: new Date().toISOString(),
            kind: "run",
            agent: context.agent,
            session: context.sessionID,
            cwd: ph.cwd ?? cfg.root,
            env: ph.env,
            argv: ph.argv,
            tree_hash: ph.tree,
            tree_files: ph.tree_files,
            exit_code: code,
            timed_out: ph.timedOut === true,
            log_path: lp,
            detached: true,
            note: "resolved after reload; exit from the sidecar file",
          })
          try {
            delete cache.__detached[lp]
            writeFileSync(cachePath, JSON.stringify(cache))
          } catch {}
          return { content: JSON.stringify({ exit_code: code, log_path: lp, tail: tailLines(text, 40) }) }
        }
        const cap = (defaultTimeoutS ?? 600) * 1000
        const code = await Promise.race([h.proc.exited, new Promise((r) => setTimeout(() => r("__timeout__"), cap))])
        if (code === "__timeout__") return { content: JSON.stringify({ running: true, log_path: lp }) }
        let text = ""
        try {
          text = readFileSync(h.logPath, "utf8")
        } catch {}
        const rss = /Maximum resident set size \(kbytes\):\s*(\d+)/.exec(text)
        appendProv(provPath, {
          ts: new Date().toISOString(),
          kind: "run",
          agent: context.agent,
          session: context.sessionID,
          cwd: h.cwd,
          env: h.env,
          argv: h.argv,
          tree_hash: h.tree,
          tree_files: h.tree_files,
          exit_code: h.timedOut === true ? 124 : typeof code === "number" ? code : 127,
          timed_out: h.timedOut === true,
          peak_rss_kb: rss ? Number(rss[1]) : undefined,
          duration_s: +((Date.now() - h.started) / 1000).toFixed(3),
          log_path: h.logPath,
          detached: true,
        })
        detached.delete(lp)
        try {
          const c = readCache(cachePath)
          if (c.__detached) {
            delete c.__detached[lp]
            writeFileSync(cachePath, JSON.stringify(c))
          }
        } catch {}
        return { content: JSON.stringify({ exit_code: h.timedOut === true ? 124 : typeof code === "number" ? code : 127, peak_rss_kb: rss ? Number(rss[1]) : undefined, log_path: h.logPath, tail: tailLines(text, 40) }) }
      },
    })

    editor.add({
      name: "yield",
      description:
        "Pause until something happens — a new provenance record (a subagent or run reporting) or a detached run finishing — or ~`seconds` elapse, then return. Use it to wait instead of looping `log`/`ls`.",
      input: { type: "object", properties: { seconds: { type: "number", description: "Max seconds to wait (default 30, cap 300)." } }, additionalProperties: false },
      execute: async (input: any, context: any) => {
        researchOnly(context)
        const cap = Math.min(Math.max(Number(input?.seconds) || 30, 1), 300) * 1000
        const size = () => {
          try {
            return statSync(provPath).size
          } catch {
            return 0
          }
        }
        const start = size()
        const t0 = Date.now()
        const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
        const secs = () => +((Date.now() - t0) / 1000).toFixed(1)
        while (Date.now() - t0 < cap) {
          if (detached.size) {
            const done = await Promise.race([
              Promise.race([...detached.values()].map((h) => h.proc.exited)),
              wait(400).then(() => "__t__"),
            ])
            if (done !== "__t__")
              return {
                content: JSON.stringify({
                  changed: true,
                  detached_done: true,
                  waited_s: secs(),
                  note: "a detached run finished — call poll({log_path}) to record it",
                }),
              }
          } else {
            await wait(400)
          }
          if (size() !== start) return { content: JSON.stringify({ changed: true, waited_s: secs() }) }
        }
        return { content: JSON.stringify({ changed: false, waited_s: secs() }) }
      },
    })

    editor.add({
      name: "run_tests",
      description:
        "Run the project's test command (auto-detected: pytest/npm/cargo/go; override with `test_command`), throttled and cached by input hash. Refuses a re-run when nothing changed. Use force=true to bypass.",
      input: {
        type: "object",
        properties: {
          paths: { type: "array", items: { type: "string" } },
          force: { type: "boolean" },
          measure: { type: "boolean", description: "Also record peak RSS (for cost/memory claims)." },
          timeout_s: { type: "number", description: "Wall-clock cap (default: limits.run_gate_seconds)." },
        },
        additionalProperties: false,
      },
      execute: async (input: any, context: any) => {
        researchOnly(context)
        readyGit(context)
        // Assert before cache/throttle so the spec gate bites even on a cache hit.
        await ctx.permission.assert({
          sessionID: context.sessionID,
          agent: context.agent,
          source: { type: "tool", messageID: context.messageID, id: context.id },
          action: "run_tests",
          resources: [...cfg.env.test, ...((input.paths as string[]) ?? [])],
        })
        const paths = (input.paths as string[]) ?? []
        const argv = [...cfg.env.test, ...paths]
        // Stamp the tree *before* the run so the record is bound to the code that ran.
        const tree = treeHash(cfg.root, treeOpts(cfg))
        const treeFiles = treeManifest(cfg.root, treeOpts(cfg))
        // Hash the whole tree (paths only select which tests run, not what they import).
        const key = tree + "|" + JSON.stringify(argv) + (input.measure === true ? "|m" : "")
        const cache = readCache(cachePath)
        const force = input.force === true
        const prior = cache[key] as CacheEntry | undefined
        // Count executions per *task* (since the last spec), not per session — so the
        // cap doesn't multiply across subagents that each hold their own session.
        let priorRecs: any[] = []
        try {
          priorRecs = readFileSync(provPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
        } catch {}
        const taskTs = lastTs(priorRecs, (r) => r.kind === "spec")
        const runs = priorRecs.filter((r) => r.kind === "run_tests" && r.status && (!taskTs || String(r.ts ?? "") >= taskTs)).length

        const prov = (action: string, extra: Record<string, unknown> = {}) =>
          appendProv(provPath, {
            ts: new Date().toISOString(),
            kind: "run_tests",
            agent: context.agent,
            session: context.sessionID,
            action,
            argv,
            tree_hash: tree,
            tree_files: treeFiles,
            ...extra,
          })

        if (!force && prior && prior.status === "pass") {
          prov("cached_pass", { log_path: prior.logPath })
          return {
            content: JSON.stringify({
              action: "cached_pass",
              reason: "identical inputs already passed",
              log_path: prior.logPath,
              note: "not executed",
            }),
          }
        }
        // `0` (the config floor) means *unlimited*, not "no runs" — make it explicit.
        if (!force && runs >= (cfg.limits.maxTestRunsPerTask > 0 ? cfg.limits.maxTestRunsPerTask : Infinity)) {
          prov("throttled", { log_path: prior?.logPath })
          return {
            content: JSON.stringify({
              action: "throttled",
              reason: `max_test_runs_per_task (${cfg.limits.maxTestRunsPerTask}) reached`,
              log_path: prior?.logPath,
            }),
          }
        }

        const res = await execCapture(argv, {
          cwd: cfg.root,
          timeoutMs: timeoutMsOf(input.timeout_s, defaultTimeoutS),
          logDir,
          measure: input.measure === true,
        })
        const status = res.code === 0 ? "pass" : "fail"
        cache[key] = { status, logPath: res.logPath, finished: Date.now() }
        mkdirSync(dirname(cachePath), { recursive: true })
        writeFileSync(cachePath, JSON.stringify(cache))
        prov("run", {
          status,
          exit_code: res.code,
          timed_out: res.timedOut,
          duration_s: +(res.durationMs / 1000).toFixed(3),
          peak_rss_kb: res.peakRssKb,
          log_path: res.logPath,
        })
        return {
          content: JSON.stringify({
            action: "run",
            status,
            exit_code: res.code,
            timed_out: res.timedOut,
            log_path: res.logPath,
            tail: tailLines(res.text, 60),
          }),
        }
      },
    })

    editor.add({
      name: "verdict",
      description: "Record a structured verifier verdict (PASS/FAIL) into provenance.",
      input: {
        type: "object",
        properties: {
          pass: { type: "boolean" },
          claim: { type: "string", enum: ["supported", "refuted", "reproduced", "undetermined"], description: "The effect finding vs the baseline (the gate forces it from the evidence)." },
          parity: { type: "string", enum: ["match", "diverge"], description: "Candidate vs the trusted reference/anchor: match, or a reproduced overturn." },
          seeds_needed: { type: "number", description: "For `undetermined`: the N that would resolve min_effect." },
          oracle_log: { type: "string", description: "log_path of the oracle run the verdict is based on." },
          negative_control_log: { type: "string", description: "log_path of the oracle_cmd failing on a wrong/unchanged solution." },
          cross_check_log: { type: "string", description: "log_path of an *independent* cross-check run (a different command/method)." },
          attest: {
            type: "object",
            description: "The verifier's own read of the semantic properties a regex cannot judge (required for every verdict; `reference_independent` is optional).",
            properties: {
              reference_independent: { type: "boolean", description: "you read the reference — it does not reuse the candidate's code" },
              anchor_external: { type: "boolean", description: "you read the anchor program — it computes an external value" },
              control_valid: { type: "boolean", description: "the negative control is a *plausible wrong* solution, not a trivial crash" },
              log_confirms: { type: "boolean", description: "the oracle log actually reports the measured result" },
            },
            required: ["control_valid", "log_confirms"],
          },
          note: { type: "string" },
        },
        required: ["pass", "claim", "parity", "oracle_log", "negative_control_log", "cross_check_log"],
        additionalProperties: false,
      },
      execute: async (input: any, context: any) => {
        researchOnly(context)
        readyGit(context)
        await ctx.permission.assert({
          sessionID: context.sessionID,
          agent: context.agent,
          source: { type: "tool", messageID: context.messageID, id: context.id },
          action: "verdict",
          resources: ["verdict"],
        })
        if (context.agent && context.agent !== "verifier") throw new Error("a verdict must be recorded by the verifier")
        let recs: any[] = []
        try {
          recs = readFileSync(provPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
        } catch {}
        const producedLogs = new Set(recs.filter((r) => r.log_path).map((r) => resolve(cfg.root, String(r.log_path))))
        const prob = verdictProblem(recs, input, cfg, producedLogs)
        if (prob) throw new Error(prob)
        const outOfScope = outOfScopeFiles(cfg, recs)
        const rec = {
          ts: new Date().toISOString(),
          kind: "verdict",
          session: context.sessionID,
          agent: context.agent,
          pass: input.pass === true,
          claim: input.claim,
          parity: input.parity,
          seeds_needed: input.seeds_needed,
          oracle_log: input.oracle_log,
          negative_control_log: input.negative_control_log,
          cross_check_log: input.cross_check_log,
          note: input.note,
          out_of_scope: outOfScope,
          attest: input.attest,
          tree_hash: treeHash(cfg.root, treeOpts(cfg)),
          tree_files: treeManifest(cfg.root, treeOpts(cfg)),
        }
        mkdirSync(dirname(provPath), { recursive: true })
        appendFileSync(provPath, JSON.stringify(rec) + "\n")
        return { content: JSON.stringify({ recorded: rec.ts, pass: rec.pass, path: provPath }) }
      },
    })

    editor.add({
      name: "record",
      description: "Append a provenance record. Reserved kinds: `spec` (pins the base commit for diff-scope), `oracle` (params.seeds + params.results + params.logs, one produced run log per seed), `verdict` (gated the same as the `verdict` tool).",
      input: {
        type: "object",
        properties: {
          kind: { type: "string" },
          params: { type: "object" },
          metrics: { type: "object" },
          outputs: { type: "array", items: { type: "string" } },
          note: { type: "string" },
        },
        required: ["kind"],
        additionalProperties: false,
      },
      execute: async (input: any, context: any) => {
        researchOnly(context)
        readyGit(context)
        const kind = String(input.kind ?? "").toLowerCase()
        const ts = new Date().toISOString()
        let recs: any[] = []
        try {
          recs = readFileSync(provPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
        } catch {}
        const p: any = input.params ?? {}
        if (kind === "question") throw new Error("`question` is recorded by the question tool — call `question`, not record()")
        // An answer is normally captured by the question tool (via:"tool"). This is the
        // escape hatch when the user cannot be reached (e.g. headless, where the
        // question auto-cancels) — the reply is then recorded as `assumed`.
        if (kind === "answer") {
          const text = String(p.text ?? p.reply ?? input.note ?? "").trim()
          if (!text)
            throw new Error("answer needs text — record({kind:'answer', params:{text}}); use params.assumed:true + params.reason when the user cannot be reached")
          appendProv(provPath, { ts, kind: "answer", via: p.assumed === true ? "assumed" : "record", agent: context.agent, text, assumed: p.assumed === true, reason: p.reason })
          return { content: JSON.stringify({ recorded: ts, path: provPath }) }
        }
        if (!RECORD_KINDS.has(kind))
          throw new Error(`unknown record kind "${kind}" — one of: ${[...RECORD_KINDS].sort().join(", ")}`)
        if (kind === "brief") {
          if (!p.raw || !String(p.raw).trim() || !p.interpretation || !String(p.interpretation).trim() || !p.success_criterion || !String(p.success_criterion).trim())
            throw new Error("brief must carry params.raw (verbatim ask), params.interpretation (your words) and params.success_criterion (what 'done' means)")
        }
        if (kind === "recon") {
          const str = (v: any) => typeof v === "string" && v.trim().length > 0
          const arr = (v: any, min = 1) => Array.isArray(v) && v.length >= min && v.every((x) => x != null && (typeof x !== "string" || x.trim().length > 0))
          if (!str(p.problem)) throw new Error("recon needs params.problem (the task in one or two sentences)")
          if (!arr(p.components)) throw new Error("recon needs params.components (the parts of the system that matter)")
          if (!arr(p.entry_points)) throw new Error("recon needs params.entry_points (how the thing is invoked)")
          if (!(str(p.repro_cmd) || arr(p.repro_cmd))) throw new Error("recon needs params.repro_cmd (the exact command that reproduces the baseline)")
          if (!arr(p.quantities)) throw new Error("recon needs params.quantities (the numbers that matter)")
          if (!Array.isArray(p.unknowns)) throw new Error("recon needs params.unknowns (an array of intent questions; may be empty)")
        }
        if (kind === "spec") {
          // The spec must be grounded in a *current* frame (when the frame gate is on).
          if (cfg.limits.requireFrame) {
            const fr = recs.filter((r) => r.kind === "frame").at(-1)
            if (!fr) throw new Error("spec rejected: no frame — record the front half first")
            const fp = frameProblem(recs, fr, lastDone(recs), cfg.root, cfg.limits.vacuousFactor)
            if (fp) throw new Error(`spec rejected: the frame is not current/grounded: ${fp}`)
          }
          const need = ["task_class", "reference", "oracle_cmd", "tolerances"].filter((k) => {
            const v = p[k]
            return v == null || (typeof v === "string" ? !v.trim() : Array.isArray(v) ? !v.length : false)
          })
          if (need.length || !Array.isArray(p.files) || !p.files.length)
            throw new Error(`spec must carry params.task_class, params.files, params.reference, params.oracle_cmd, params.tolerances (missing: ${[...need, ...(Array.isArray(p.files) && p.files.length ? [] : ["files"])].join(", ")})`)
          const TASK_CLASSES = ["numeric", "resource", "refactor", "security", "ui", "data", "proof", "literature"]
          if (!TASK_CLASSES.includes(String(p.task_class)))
            throw new Error(`params.task_class must be one of ${TASK_CLASSES.join("|")} (got "${p.task_class}")`)
          if (String(p.task_class) === "resource" && !(Array.isArray(p.properties) && p.properties.length))
            throw new Error("a `resource` task must declare params.properties:[{name, baseline|target,tol}] — the resource bound is the point")
          if (
            String(p.task_class) === "resource" &&
            Array.isArray(p.properties) &&
            p.properties.some((x: any) => !(Number.isFinite(Number(x?.baseline)) || (Number.isFinite(Number(x?.target)) && Number(x?.tol) > 0)))
          )
            throw new Error("a `resource` property needs params.baseline (the unchanged value) or {target,tol} — a ceiling alone isn't a cut")
          if (!Number.isFinite(tolScaled(p.tolerances, 1)))
            throw new Error("spec params.tolerances must be a number or an object with a numeric `rel`/`abs`")
          // The external anchor: correctness is bound outside the repo (unless exempted).
          const er = p.external_reference
          if (!er && !p.anchor_exempt)
            throw new Error("spec needs params.external_reference {cmd, parse, source, tol} (an executed external anchor) — or params.anchor_exempt {reason}")
          if (er) {
            if (!Array.isArray(er.cmd) || !er.cmd.length) throw new Error("external_reference needs cmd (argv)")
            if (!String(er.parse ?? "").trim()) throw new Error("external_reference needs a parse regex")
            if (er.tol == null || !Number.isFinite(Number(er.tol))) throw new Error("external_reference needs a numeric tol")
            if (er.parse) { try { new RegExp(String(er.parse)) } catch { throw new Error("external_reference.parse is not a valid regex") } }
            if (!String(er.source ?? "").trim()) throw new Error("external_reference needs a source (what the anchor program is)")
            if (!er.shim) {
              const shim = anchorShimProblem(er.cmd.map(String), cfg.root)
              if (shim) throw new Error(`${shim} — or set external_reference.shim:true to accept a shim`)
            }
          }
          if (p.reference_source) {
            const rs = p.reference_source
            if (!Array.isArray(rs.cmd) || !rs.cmd.length) throw new Error("reference_source needs cmd (argv)")
            if (!String(rs.source ?? "").trim()) throw new Error("reference_source needs a source (the paper/citation)")
            if (rs.tol == null || !(Number(rs.tol) > 0)) throw new Error("reference_source needs a positive tol")
            if (rs.parse) { try { new RegExp(String(rs.parse)) } catch { throw new Error("reference_source.parse is not a valid regex") } }
            if (!rs.shim) {
              const shim = anchorShimProblem(rs.cmd.map(String), cfg.root)
              if (shim) throw new Error(`reference_source: ${shim}`)
            }
          }
          if (er && !p.reference_source && !p.reference_source_exempt && !p.anchor_exempt)
            throw new Error("spec needs params.reference_source (the paper's published value) — or params.reference_source_exempt {reason}")
          if (p.prediction) {
            if (!String(p.prediction.coordinate ?? "").trim()) throw new Error("params.prediction needs a coordinate (a held-out quantity not fit)")
            if (!p.held_out) throw new Error("params.prediction needs params.held_out {calibration, test} — a prediction without a held-out split is unbound")
            if (!String(p.prediction.fit_coordinate ?? "").trim()) throw new Error("params.prediction needs fit_coordinate (where the params were fit)")
            if (String(p.prediction.coordinate) === String(p.prediction.fit_coordinate)) throw new Error("prediction coordinate must differ from fit_coordinate (a held-out point)")
            if (!Number.isFinite(Number(p.prediction.truth))) throw new Error("params.prediction needs a numeric truth (the held-out value)")
            if (!(Number(p.prediction.tol) > 0)) throw new Error("params.prediction needs a positive tol")
          }
          if (p.held_out) {
            if (!p.held_out.calibration || !p.held_out.test) throw new Error("params.held_out needs calibration and test paths")
            if (typeof p.held_out.header !== "boolean") throw new Error("params.held_out needs header:true/false (does the first line name columns?)")
            if (!existsSync(resolve(cfg.root, String(p.held_out.calibration))) || !existsSync(resolve(cfg.root, String(p.held_out.test)))) throw new Error("held_out calibration/test must exist")
            if (resolve(cfg.root, String(p.held_out.calibration)) === resolve(cfg.root, String(p.held_out.test))) throw new Error("held_out calibration and test must be distinct files")
            const h1 = createHash("sha256").update(readFileSync(resolve(cfg.root, String(p.held_out.calibration)))).digest("hex")
            const h2 = createHash("sha256").update(readFileSync(resolve(cfg.root, String(p.held_out.test)))).digest("hex")
            if (h1 === h2) throw new Error("held_out calibration and test must differ in content")
            // A partition, not just two files: neither may contain the other, and no
            // record may appear in both. Whether the first line is a header is declared
            // (params.held_out.header) — a heuristic can't tell a header from a record.
            const c1 = readFileSync(resolve(cfg.root, String(p.held_out.calibration)), "utf8")
            const c2 = readFileSync(resolve(cfg.root, String(p.held_out.test)), "utf8")
            if (c1.includes(c2) || c2.includes(c1))
              throw new Error("held_out calibration and test overlap (one contains the other) — the split is not a partition")
            const recsOf = (s: string) => s.split("\n").map((l) => l.trim()).filter(Boolean)
            const drop = (rs: string[]) => (p.held_out.header === true ? rs.slice(1) : rs)
            const s1 = new Set(drop(recsOf(c1)))
            const s2 = new Set(drop(recsOf(c2)))
            const shared = [...s1].filter((l) => s2.has(l))
            if (shared.length) throw new Error(`held_out calibration and test overlap — ${shared.length} shared record(s) (e.g. \`${shared[0]}\`); the split is not a partition`)
            p.held_out_hashes = { calibration: h1, test: h2 }
          }
          if (p.min_effect != null && !(Number.isFinite(Number(p.min_effect)) && Number(p.min_effect) > 0)) throw new Error("params.min_effect must be a positive number")
          if (p.min_effect == null) throw new Error("spec needs params.min_effect (the smallest effect worth detecting)")
          // Sanity-bound it against the baseline scale: a min_effect far larger than
          // the baseline makes `supported` unreachable (|effect| can never exceed it).
          const base0 = Number(recs.filter((r) => r.kind === "frame").at(-1)?.params?.baseline?.result)
          // min_effect has no lower bound: a tiny value only means more seeds
          // (`seeds_needed` covers it). It needs only an upper sanity bound — a value
          // larger than any achievable effect makes `supported` unreachable.
          if (Number.isFinite(base0) && Number(p.min_effect) > Math.max(Math.abs(base0), 1) * 1e3)
            throw new Error(`params.min_effect (${p.min_effect}) is >1000x the baseline scale (${base0}) — \`supported\` may be unreachable`)
          if (p.anchor_exempt && !String(p.anchor_exempt.reason ?? "").trim()) throw new Error("anchor_exempt needs a reason")
          if (p.reference_source_exempt && !String(p.reference_source_exempt.reason ?? "").trim()) throw new Error("reference_source_exempt needs a reason")
          if (p.reference_independent != null && typeof p.reference_independent !== "boolean") throw new Error("params.reference_independent must be a boolean")
          if (p.allow_relay != null && typeof p.allow_relay !== "boolean") throw new Error("params.allow_relay must be a boolean")
          if (p.cross_check_tolerance != null && !(Number.isFinite(Number(p.cross_check_tolerance)) && Number(p.cross_check_tolerance) > 0)) throw new Error("params.cross_check_tolerance must be a positive number")
          if (p.max_seconds != null && !(Number.isFinite(Number(p.max_seconds)) && Number(p.max_seconds) > 0)) throw new Error("params.max_seconds must be a positive number")
          if (p.max_rss_kb != null && !(Number.isFinite(Number(p.max_rss_kb)) && Number(p.max_rss_kb) > 0)) throw new Error("params.max_rss_kb must be a positive number")
          if (p.properties != null && (!Array.isArray(p.properties) || p.properties.some((x: any) => !String(x?.name ?? "").trim() || !(Number.isFinite(Number(x?.max)) || Number.isFinite(Number(x?.baseline)) || (Number.isFinite(Number(x?.target)) && Number(x?.tol) > 0)))))
            throw new Error("params.properties must be [{name, max|baseline}] (a bound) or [{name, target, tol}] (a two-sided target)")
          if (p.convergence && !String(p.convergence.knob ?? "").trim()) throw new Error("params.convergence needs a knob (the refinement parameter)")
          if (cfg.limits.requireTargetConfirm) {
            const tp = targetProblem(recs, lastTs(recs, (r) => r.kind === "frame"))
            if (tp) throw new Error(`spec rejected: ${tp}`)
          }
        }
        if (kind === "frame") {
          const prob = frameProblem(recs, { ts, params: input.params }, lastDone(recs), cfg.root, cfg.limits.vacuousFactor)
          if (prob) throw new Error(`frame not grounded: ${prob} — the frame opens the gate only once its fields, a \`lit\` note (with sources), and a matching baseline run are recorded`)
        }
        if (kind === "oracle") {
          if (cfg.limits.requireReplication) {
            const produced = new Set(recs.filter((r) => r.log_path).map((r) => resolve(cfg.root, String(r.log_path))))
            const prob = oracleProblem({ ts, agent: context.agent, params: input.params }, recs, cfg.root, produced, cfg.limits.minSeeds, cfg.limits.vacuousFactor)
            if (prob) throw new Error(`oracle record rejected: ${prob} (require_replication=false to skip)`)
          }
          // Enforce the anchor binding here too, so the agent learns the ordering at
          // record time rather than only at the verdict. Same helper — no drift.
          const spec0 = recs.filter((r) => r.kind === "spec" && String(r.ts ?? "") >= lastDone(recs)).at(-1)
          const abp = anchorBindingProblem(recs, spec0, ts, String(context.agent ?? ""), cfg)
          if (abp) throw new Error(`oracle record rejected: ${abp}`)
        }
        if (kind === "convergence") {
          const pts = p.points
          if (!Array.isArray(pts) || pts.length < 3) throw new Error("convergence needs params.points: >=3 {knob, observable} refinements")
          if (pts.some((x: any) => x == null || !Number.isFinite(Number(x.knob)) || !Number.isFinite(Number(x.observable))))
            throw new Error("each convergence point needs a numeric knob and observable")
          const knobs = pts.map((x: any) => Number(x.knob))
          const inc = knobs.every((k: number, i: number) => i === 0 || k > knobs[i - 1])
          const dec = knobs.every((k: number, i: number) => i === 0 || k < knobs[i - 1])
          if (!inc && !dec) throw new Error("convergence points must be ordered by the knob (strictly monotone) — the refinement sequence is the study")
          const obs = pts.map((x: any) => Number(x.observable))
          const diffs = obs.slice(1).map((o: number, i: number) => Math.abs(o - obs[i]))
          if (!diffs.every((d: number, i: number) => i === 0 || d <= diffs[i - 1])) throw new Error("the observable must converge monotonically — each refinement's change must not grow")
          if (!diffs.some((d: number, i: number) => i > 0 && d < diffs[i - 1])) throw new Error("the observable must actually shrink, not just plateau")
          const clp = String(p.log_path ?? "")
          if (!clp || !existsSync(resolve(cfg.root, clp))) throw new Error("convergence needs params.log_path (a produced run reporting the observables)")
          if (!recs.some((r) => (r.kind === "run" || r.kind === "run_tests") && resolve(cfg.root, String(r.log_path ?? "")) === resolve(cfg.root, clp)))
            throw new Error("convergence params.log_path must be a produced run")
          if (!obs.every((o: number) => logHasNumberWithin(cfg.root, clp, o, Math.max(1e-9, Math.abs(o) * 1e-9)))) throw new Error("each convergence observable must appear in its log")
        }
        if (kind === "prediction") {
          if (p.value == null || !Number.isFinite(Number(p.value))) throw new Error("prediction needs a numeric params.value (the predicted held-out outcome)")
          if (!p.log_path) throw new Error("prediction needs params.log_path (a produced run whose log reports the value)")
          if (!p.frozen || typeof p.frozen !== "object" || !Object.keys(p.frozen).length) throw new Error("prediction needs params.frozen (the fit-coordinate parameters, applied unchanged)")
        }
        if (kind === "ref_source") {
          if (!Array.isArray(p.values) || !p.values.length || p.values.some((v: any) => !Number.isFinite(Number(v)))) throw new Error("ref_source needs params.values (numeric, machine-read)")
          const lp = String(p.log_path ?? "")
          if (!lp || !existsSync(resolve(cfg.root, lp))) throw new Error("ref_source needs params.log_path (a produced run)")
          const run = recs.find((r) => (r.kind === "run" || r.kind === "run_tests") && resolve(cfg.root, String(r.log_path ?? "")) === resolve(cfg.root, lp))
          if (!run) throw new Error("ref_source params.log_path must be a produced run")
          const spec = recs.filter((r) => r.kind === "spec").at(-1)
          const rsc = spec?.params?.reference_source?.cmd
          if (Array.isArray(rsc) && norm(run.argv.join(" ")) !== norm(rsc.join(" "))) throw new Error("the ref_source log's argv must equal the spec's reference_source.cmd")
          if (!p.values.every((v: any) => logHasNumber(cfg.root, lp, v))) throw new Error("ref_source values must appear in its log")
          p.data = dataHashes(run.argv ?? [], cfg.root)
          const rpp = programPath(String((run.argv ?? [])[0] ?? ""), cfg.root)
          if (rpp) {
            try {
              p.data[String(run.argv[0])] = createHash("sha256").update(readFileSync(rpp)).digest("hex").slice(0, 16)
            } catch {}
          }
        }
        if (kind === "fit") {
          if (!String(p.coordinate ?? "").trim()) throw new Error("fit needs params.coordinate (where the parameters were fit)")
          if (!p.params || typeof p.params !== "object" || !Object.keys(p.params).length) throw new Error("fit needs params.params (the fitted parameters)")
          if (!p.log_path) throw new Error("fit needs params.log_path (a produced run whose log reports the fit)")
        }
        if (kind === "anchor") {
          const vals = Array.isArray(p.values) ? p.values : null
          if (!vals || !vals.length || vals.some((v: any) => !Number.isFinite(Number(v)))) throw new Error("anchor needs params.values (numeric, machine-read from the program)")
          const lp = String(p.log_path ?? "")
          if (!lp || !existsSync(resolve(cfg.root, lp))) throw new Error("anchor needs params.log_path (a produced run) — a typed value is not an anchor")
          const run = recs.find((r) => (r.kind === "run" || r.kind === "run_tests") && resolve(cfg.root, String(r.log_path ?? "")) === resolve(cfg.root, lp))
          if (!run) throw new Error("anchor params.log_path must be a produced run")
          const spec = recs.filter((r) => r.kind === "spec").at(-1)
          const er = spec?.params?.external_reference
          const cmd = Array.isArray(er?.cmd) ? er.cmd.join(" ") : ""
          if (cmd && norm(run.argv.join(" ")) !== norm(cmd)) throw new Error("the anchor log's argv must equal the spec's external_reference.cmd (no smuggled args)")
          p.data = dataHashes(run.argv ?? [], cfg.root)
          const rpp = programPath(String((run.argv ?? [])[0] ?? ""), cfg.root)
          if (rpp) {
            try {
              p.data[String(run.argv[0])] = createHash("sha256").update(readFileSync(rpp)).digest("hex").slice(0, 16)
            } catch {}
          }
          const cmd2 = cmd
          if (cmd2 && !spec?.params?.allow_relay && cmdRelaysValue(cmd2, vals.map(Number)))
            throw new Error("the anchor value appears numerically in the cmd — the program just relays its argument; use a program that computes it")
          if (!vals.every((v: any) => logHasNumber(cfg.root, lp, v))) throw new Error("anchor values must appear in its log — they must be measured")
          if (er && Array.isArray(er.cmd) && !er.shim) {
            const shim = anchorShimProblem(er.cmd.map(String), cfg.root)
            if (shim) throw new Error(`anchor: ${shim}`)
          }
        }
        // A verdict written through `record` must clear the same gate as the `verdict`
        // tool, or the gate is bypassable.
        if (kind === "verdict") {
          if (context.agent && context.agent !== "verifier") throw new Error("a verdict must be recorded by the verifier")
          const produced = new Set(recs.filter((r) => r.log_path).map((r) => resolve(cfg.root, String(r.log_path))))
          const vp = verdictProblem(
            recs,
            { pass: p.pass ?? input.pass, claim: p.claim ?? input.claim, parity: p.parity ?? input.parity, seeds_needed: p.seeds_needed ?? input.seeds_needed, oracle_log: p.oracle_log, negative_control_log: p.negative_control_log, cross_check_log: p.cross_check_log, attest: p.attest ?? input.attest },
            cfg,
            produced,
          )
          if (vp) throw new Error(`verdict record rejected: ${vp}`)
        }
        const rec = {
          ts,
          session: context.sessionID,
          agent: context.agent,
          tree_hash: treeHash(cfg.root, treeOpts(cfg)),
          ...(STAMPED_KINDS.has(kind) ? { tree_files: treeManifest(cfg.root, treeOpts(cfg)) } : {}),
          // A spec pins the base commit so diff-scope works after later commits.
          base_ref:
            kind === "spec"
              ? git(cfg.root, ["rev-parse", "--verify", "--quiet", "HEAD"]).out.trim() || undefined
              : undefined,
          kind,
          params: input.params,
          metrics: input.metrics,
          outputs: input.outputs,
          note: input.note,
          // Keep a `record({kind:"verdict"})` the same shape as the `verdict` tool.
          ...(kind === "verdict"
            ? {
                pass: (p.pass ?? input.pass) === true,
                claim: p.claim ?? input.claim,
                parity: p.parity ?? input.parity,
                seeds_needed: p.seeds_needed ?? input.seeds_needed,
                oracle_log: p.oracle_log,
                negative_control_log: p.negative_control_log,
                cross_check_log: p.cross_check_log,
                attest: p.attest ?? input.attest,
                out_of_scope: outOfScopeFiles(cfg, recs),
              }
            : {}),
        }
        mkdirSync(dirname(provPath), { recursive: true })
        appendFileSync(provPath, JSON.stringify(rec) + "\n")
        return { content: JSON.stringify({ recorded: rec.ts, path: provPath }) }
      },
    })
  })
}
