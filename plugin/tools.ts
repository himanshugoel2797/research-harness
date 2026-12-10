// Research tools: run (argv + full log), log, run_tests (throttled), record (provenance).

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { cpus, totalmem } from "node:os"
import { basename, dirname, join, relative, resolve } from "node:path"

import type { ResearchConfig } from "./config"
import { changedPaths, ensureGitIdentity, execCapture, git, headLines, isGitRepo, readLog, tailLines, treeHash } from "./exec"
import { argvMatches, FRAME_FIELDS, frameProblem, lastDone, lastTs, logHasNumber, logHasNumberWithin, RESEARCH_AGENTS, targetProblem } from "./hooks"

interface CacheEntry {
  status: string
  logPath: string
  finished: number
}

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

/** A spec's tolerances may be a number or `{rel|abs|tolerance}`; normalize to a number. */
function tolValue(t: any): number {
  if (typeof t === "number") return Number.isFinite(t) ? t : NaN
  if (t && typeof t === "object") {
    const v = Number(t.rel ?? t.abs ?? t.tolerance ?? NaN)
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
export function oracleProblem(rec: any, recs: any[], root: string, produced: Set<string>, minSeeds: number): string | null {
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
    if (!run || !argvMatches(cmd, run.argv)) return `params.logs[${i}] was not produced by \`${cmd}\` — the oracle must run the command`
    if (run.exit_code !== undefined && run.exit_code !== 0) return `params.logs[${i}] seed run exited nonzero — the oracle must succeed`
    if (!logHasNumber(root, lp, results[i])) return `params.results[${i}] (${results[i]}) does not appear as a number in its run log — the number must be measured`
  }
  const nums = results.map(Number)
  const spread = Math.max(...nums) - Math.min(...nums)
  if (p.tolerance != null) {
    const tol = Number(p.tolerance)
    const mean = nums.reduce((a, b) => a + b, 0) / nums.length
    const bound = 100 * Math.max(spread, Math.abs(mean), 1e-6)
    if (tol > bound)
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

/** Why a verdict is not sound. Shared by the `verdict` tool and `record({kind:"verdict"})`
 *  so the gate cannot be bypassed. Returns a message or null. */
export function verdictProblem(recs: any[], input: any, cfg: ResearchConfig, producedLogs: Set<string>): string | null {
  const ts = (r: any) => String(r.ts ?? "")
  const ol = String(input.oracle_log ?? "")
  const nc = String(input.negative_control_log ?? "")
  const claim = String(input.claim ?? "")
  if (!["supported", "refuted", "inconclusive"].includes(claim)) return `claim must be supported|refuted|inconclusive (got "${claim}")`
  if (!ol || !existsSync(resolve(cfg.root, ol))) return "verdict requires an existing `oracle_log`"
  if (!nc || !existsSync(resolve(cfg.root, nc))) return "verdict requires an existing `negative_control_log`"
  if (resolve(cfg.root, nc) === resolve(cfg.root, ol)) return "negative_control_log must differ from oracle_log"
  for (const [name, log] of [["oracle_log", ol], ["negative_control_log", nc]] as const) {
    if (!producedLogs.has(resolve(cfg.root, log))) return `verdict requires ${name} to be a produced run log`
  }
  // The negative control must be a run that actually FAILED — and, if the run recorded
  // a tree hash, on the current tree (so it is not a stale/other run).
  const ncRun = recs.find((r) => (r.kind === "run" || r.kind === "run_tests") && resolve(cfg.root, String(r.log_path ?? "")) === resolve(cfg.root, nc))
  let ncText = ""
  try {
    ncText = readFileSync(resolve(cfg.root, nc), "utf8")
  } catch {}
  const failed = typeof ncRun?.exit_code === "number" ? ncRun.exit_code !== 0 : /\b(fail|failed|refut)/i.test(ncText)
  if (!failed) return "negative_control_log must be a run that FAILED (non-zero exit or a FAIL marker) — it proves the oracle is discriminating"
  const cur = treeHash(cfg.root, { stateDir: cfg.paths.stateDir })
  if (ncRun?.tree_hash && ncRun.tree_hash !== cur) return "stale negative control: it ran on a different tree"
  if (cfg.limits.requireReplication) {
    const minTs = [lastTs(recs, (r) => r.kind === "spec"), lastTs(recs, (r) => r.kind === "verdict")].sort().at(-1) ?? ""
    const cand = recs.filter((r) => r.kind === "oracle" && ts(r) >= minTs).at(-1)
    const prob = cand ? oracleProblem(cand, recs, cfg.root, producedLogs, 2) : "no fresh `oracle` record"
    if (prob) return `verdict requires a fresh \`oracle\` record (after the last spec/verdict): ${prob}`
    const candLogs = (cand.params.logs as any[]).map((l) => resolve(cfg.root, String(l)))
    if (!candLogs.includes(resolve(cfg.root, ol))) return "oracle_log must be one of the fresh oracle's own params.logs (not an unrelated run)"
    const nums = (cand.params.results as any[]).map(Number)
    const mean = nums.reduce((a, b) => a + b, 0) / nums.length
    const spread = Math.max(...nums) - Math.min(...nums)
    // The oracle must run the command the *spec* named, against the spec's reference,
    // within the spec's tolerances — the executed oracle is the written contract.
    const spec = recs.filter((r) => r.kind === "spec").at(-1)
    if (!spec) return "no spec record — record({kind:'spec', params:{task_class, files, reference, oracle_cmd, tolerances}}); the oracle is bound to the contract"
    const scmd = Array.isArray(spec.params.oracle_cmd) ? spec.params.oracle_cmd.join(" ") : String(spec.params.oracle_cmd ?? "")
    const ccmd = Array.isArray(cand.params.cmd) ? cand.params.cmd.join(" ") : String(cand.params.cmd ?? "")
    if (norm(ccmd) !== norm(scmd)) return `the oracle cmd (\`${ccmd}\`) does not match the spec's oracle_cmd (\`${scmd}\`) — the oracle must run the specified command`
    // The negative control must be the *same command* on a wrong/unchanged solution,
    // so it actually proves the oracle discriminates.
    if (!ncRun || !argvMatches(scmd, ncRun.argv)) return "the negative control must run the spec's oracle_cmd on a wrong/unchanged solution (a bare `false` is not enough)"
    const ref = cand.params?.reference
    if (!ref || !existsSync(resolve(cfg.root, String(ref)))) return "the oracle must cite the spec's trusted reference (params.reference, an existing path)"
    if (spec.params.reference && resolve(cfg.root, String(ref)) !== resolve(cfg.root, String(spec.params.reference)))
      return "the oracle's reference must be the spec's reference"
    const files: string[] = Array.isArray(spec.params.files) ? spec.params.files : []
    const refRel = relative(cfg.root, resolve(cfg.root, String(ref))).replace(/^\.\//, "")
    if (files.some((f) => {
      const n = relative(cfg.root, resolve(cfg.root, String(f))).replace(/^\.\//, "").replace(/\/$/, "")
      return n !== "" && (refRel === n || refRel.startsWith(n + "/"))
    }))
      return "the oracle's reference is under the spec's files — it may be the solver's own code, not a trusted reference"
    if (!recs.some((r) => (r.kind === "run" || r.kind === "run_tests") && (r.argv ?? []).some((t: any) => basename(String(t)) === basename(String(ref)))))
      return "the reference must be *executed* — a produced run whose argv contains it, not just cited"
    const stol = tolValue(spec.params.tolerances)
    if (Number.isFinite(stol)) {
      if (cand.params.tolerance != null) {
        if (!(Number(cand.params.tolerance) <= stol)) return `the oracle tolerance (${cand.params.tolerance}) exceeds the spec's tolerances (${stol}) — the bound is the contract`
      } else if (spread > stol) {
        return `the oracle's spread (${spread.toPrecision(3)}) exceeds the spec's tolerances (${stol}) and no params.tolerance is stated`
      }
    }
    // The independent cross-check must be an executed artifact on a *different* command.
    const cc = String(input.cross_check_log ?? "")
    if (!cc || !existsSync(resolve(cfg.root, cc))) return "verdict requires an existing `cross_check_log` (an independent cross-check)"
    if ([ol, nc].some((x) => resolve(cfg.root, x) === resolve(cfg.root, cc))) return "cross_check_log must differ from oracle_log and negative_control_log"
    if (!producedLogs.has(resolve(cfg.root, cc))) return "cross_check_log must be a produced run log"
    const ccRun = recs.find((r) => (r.kind === "run" || r.kind === "run_tests") && resolve(cfg.root, String(r.log_path ?? "")) === resolve(cfg.root, cc))
    if (!ccRun) return "cross_check_log must be produced by a run/run_tests record (so the independent-check checks fire)"
    if (ccRun.tree_hash && ccRun.tree_hash !== cur) return "stale cross-check: it ran on a different tree"
    if (argvMatches(ccmd, ccRun.argv)) return "cross_check_log must be a *different* command than the oracle (an independent method)"
    const cstol = Number.isFinite(stol) ? stol : Math.max(1e-9, Math.abs(mean) * 1e-6)
    if (!logHasNumberWithin(cfg.root, cc, mean, cstol))
      return `the cross_check_log must *confirm* — report the oracle's mean (${mean.toPrecision(4)}) within the spec tolerance; a bare run is not an independent check`
    // The oracle's seed runs must have executed on the current tree.
    for (const l of cand.params.logs as any[]) {
      const run = recs.find((r) => (r.kind === "run" || r.kind === "run_tests") && resolve(cfg.root, String(r.log_path ?? "")) === resolve(cfg.root, String(l)))
      if (run?.tree_hash && run.tree_hash !== cur) return "stale oracle: a seed run executed on a different tree — re-run the oracle"
    }
    if (cand.tree_hash && cand.tree_hash !== cur) return `stale oracle: recorded on tree ${String(cand.tree_hash).slice(0, 8)}, working tree is ${cur.slice(0, 8)} — re-run the oracle`
    const frame = recs.filter((r) => r.kind === "frame").at(-1)
    if (!frame) return "no grounded frame — a concluding verdict must be compared to a baseline"
    if (frame) {
      const prob2 = frameProblem(recs, frame, "", cfg.root)
      if (prob2) return `the frame is no longer grounded: ${prob2}`
      const raw = frame.params?.baseline?.result
      const bnum = Number(raw)
      if (!Number.isFinite(bnum)) return `baseline.result ("${raw}") is not numeric — the effect cannot be compared to the spread`
      const brec = recs.filter((r) => r.kind === "baseline" && (!ts(frame) || ts(r) <= ts(frame))).at(-1)
      const bres: any[] = Array.isArray(brec?.params?.results) ? brec.params.results : []
      const base = bres.length ? bres.map(Number).reduce((a: number, x: number) => a + x, 0) / bres.length : bnum
      const baseSpread = bres.length ? Math.max(...bres.map(Number)) - Math.min(...bres.map(Number)) : 0
      const tol = Number(cand.params.tolerance)
      const hasTol = Number.isFinite(tol) && tol > 0
      const dir = String(frame.params?.direction ?? "any").toLowerCase()
      const diff = mean - base
      const noise = spread + baseSpread
      const beats = dir === "higher" ? diff > noise : dir === "lower" ? -diff > noise : Math.abs(diff) > noise
      const opposite = dir === "higher" ? -diff > noise : dir === "lower" ? diff > noise : false
      const within = Math.abs(diff) <= noise
      const reproduce = hasTol && Math.abs(diff) <= tol
      const refutedOk = dir === "any" ? within : opposite
      const ok = claim === "supported" ? beats || (reproduce && !opposite) : claim === "refuted" ? refutedOk : within || reproduce
      if (!ok)
        return `the evidence (mean ${mean.toPrecision(4)} vs baseline ${base.toPrecision(4)}${dir !== "any" ? `, want ${dir}` : ""}; noise ${noise.toPrecision(4)}) does not support claim "${claim}" — supported must beat the noise${dir !== "any" ? " in direction" : ""}, refuted must be opposite or null, inconclusive must be within the noise`
    }
  }
  if (cfg.limits.maxAttempts > 0 && claim === "inconclusive") {
    const frameTs = lastTs(recs, (r) => r.kind === "frame")
    const attempts = recs.filter((r) => r.kind === "verdict" && (r.claim ?? r.params?.claim) === "inconclusive" && ts(r) >= frameTs).length
    if (attempts >= cfg.limits.maxAttempts) return `attempt budget exhausted (${attempts}/${cfg.limits.maxAttempts} inconclusive verdicts since the frame) — conclude (supported/refuted) or re-frame`
  }
  return null
}

export function registerTools(ctx: any, cfg: ResearchConfig) {
  const { logDir, cachePath, provPath } = statePaths(cfg)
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
        },
        required: ["command"],
        additionalProperties: false,
      },
      execute: async (input: any, context: any) => {
        researchOnly(context)
        readyGit(context)
        const argv = [String(input.command), ...((input.args as string[]) ?? [])]
        const cwd = input.cwd ? resolve(cfg.root, input.cwd) : cfg.root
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
        const tree = treeHash(cfg.root, { stateDir: cfg.paths.stateDir })
        const res = await execCapture(argv, {
          cwd,
          env: input.env,
          timeoutMs,
          logDir,
          measure: input.measure === true,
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
      name: "run_tests",
      description:
        "Run the project's test command (auto-detected: pytest/npm/cargo/go; override with `test_command`), throttled and cached by input hash. Refuses a re-run when nothing changed. Use force=true to bypass.",
      input: {
        type: "object",
        properties: {
          paths: { type: "array", items: { type: "string" } },
          force: { type: "boolean" },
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
        const tree = treeHash(cfg.root, { stateDir: cfg.paths.stateDir })
        // Hash the whole tree (paths only select which tests run, not what they import).
        const key = tree + "|" + JSON.stringify(argv)
        const cache = readCache(cachePath)
        const force = input.force === true
        const prior = cache[key] as CacheEntry | undefined
        const runs = cache.__runs?.[context.sessionID] ?? 0

        const prov = (action: string, extra: Record<string, unknown> = {}) =>
          appendProv(provPath, {
            ts: new Date().toISOString(),
            kind: "run_tests",
            agent: context.agent,
            session: context.sessionID,
            action,
            argv,
            tree_hash: tree,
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
        if (!force && runs >= (cfg.limits.maxTestRunsPerTask || Infinity)) {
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
        })
        const status = res.code === 0 ? "pass" : "fail"
        cache[key] = { status, logPath: res.logPath, finished: Date.now() }
        cache.__runs = { ...(cache.__runs ?? {}), [context.sessionID]: runs + 1 }
        mkdirSync(dirname(cachePath), { recursive: true })
        writeFileSync(cachePath, JSON.stringify(cache))
        prov("run", {
          status,
          exit_code: res.code,
          timed_out: res.timedOut,
          duration_s: +(res.durationMs / 1000).toFixed(3),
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
          claim: { type: "string", enum: ["supported", "refuted", "inconclusive"], description: "Status of the spec's hypothesis (independent of evidence validity)." },
          oracle_log: { type: "string", description: "log_path of the oracle run the verdict is based on." },
          negative_control_log: { type: "string", description: "log_path of a run that FAILS on a wrong/unchanged solution (proves the oracle is discriminating)." },
          cross_check_log: { type: "string", description: "log_path of an *independent* cross-check run (a different command/method: analytic limit, second implementation, external tool)." },
          cross_check: { description: "Independent cross-check (analytic limit / second implementation / external tool) — object or string." },
          note: { type: "string" },
        },
        required: ["pass", "claim", "oracle_log", "negative_control_log", "cross_check_log"],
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
        let outOfScope: string[] = []
        try {
          const recs = readFileSync(provPath, "utf8")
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
          const specs = recs.filter((r) => r.kind === "spec")
          const spec = specs.filter((r) => r.base_ref).at(-1) ?? specs.at(-1)
          const files: string[] = Array.isArray(spec?.params?.files) ? spec.params.files : []
          const norm = (s: string) => relative(cfg.root, resolve(cfg.root, String(s))).replace(/^\.\//, "")
          const inFiles = (p: string) =>
            files.some((f) => {
              const n = norm(f)
              return n === "" || p === n || p.startsWith(n.replace(/\/$/, "") + "/")
            })
          const state = cfg.paths.stateDir.replace(/\/$/, "")
          const specLike = (p: string) =>
            /\.(md|txt|rst|adoc)$/i.test(p) && /(^|[^a-z])spec(s|ification)?([^a-z]|$)|[a-z]spec(s|ification)?([^a-z]|$)/i.test(basename(p))
          outOfScope = spec
            ? changedPaths(cfg.root, spec.base_ref).filter(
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
            : []
        } catch {}
        const rec = {
          ts: new Date().toISOString(),
          kind: "verdict",
          session: context.sessionID,
          agent: context.agent,
          pass: input.pass === true,
          claim: input.claim,
          oracle_log: input.oracle_log,
          negative_control_log: input.negative_control_log,
          cross_check_log: input.cross_check_log,
          cross_check: input.cross_check,
          note: input.note,
          out_of_scope: outOfScope,
          tree_hash: treeHash(cfg.root, { stateDir: cfg.paths.stateDir }),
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
          appendProv(provPath, { ts, kind: "answer", via: "assumed", agent: context.agent, text, assumed: p.assumed === true, reason: p.reason })
          return { content: JSON.stringify({ recorded: ts, path: provPath }) }
        }
        if (kind === "brief") {
          if (!p.raw || !String(p.raw).trim() || !p.interpretation || !String(p.interpretation).trim() || !p.success_criterion || !String(p.success_criterion).trim())
            throw new Error("brief must carry params.raw (verbatim ask), params.interpretation (your words) and params.success_criterion (what 'done' means)")
        }
        if (kind === "spec") {
          const need = ["task_class", "reference", "oracle_cmd", "tolerances"].filter((k) => {
            const v = p[k]
            return v == null || (typeof v === "string" ? !v.trim() : Array.isArray(v) ? !v.length : false)
          })
          if (need.length || !Array.isArray(p.files) || !p.files.length)
            throw new Error(`spec must carry params.task_class, params.files, params.reference, params.oracle_cmd, params.tolerances (missing: ${[...need, ...(Array.isArray(p.files) && p.files.length ? [] : ["files"])].join(", ")})`)
          if (!Number.isFinite(tolValue(p.tolerances)))
            throw new Error("spec params.tolerances must be a number or an object with a numeric `rel`/`abs`")
          if (cfg.limits.requireTargetConfirm) {
            const tp = targetProblem(recs, lastTs(recs, (r) => r.kind === "frame"))
            if (tp) throw new Error(`spec rejected: ${tp}`)
          }
        }
        if (kind === "frame") {
          const prob = frameProblem(recs, { ts, params: input.params }, lastDone(recs), cfg.root)
          if (prob) throw new Error(`frame not grounded: ${prob} — the frame opens the gate only once its fields, a \`lit\` note (with sources), and a matching baseline run are recorded`)
        }
        if (kind === "oracle" && cfg.limits.requireReplication) {
          const produced = new Set(recs.filter((r) => r.log_path).map((r) => resolve(cfg.root, String(r.log_path))))
          const prob = oracleProblem({ params: input.params }, recs, cfg.root, produced, 1)
          if (prob) throw new Error(`oracle record rejected: ${prob} (require_replication=false to skip)`)
        }
        // A verdict written through `record` must clear the same gate as the `verdict`
        // tool, or the gate is bypassable.
        if (kind === "verdict") {
          if (context.agent && context.agent !== "verifier") throw new Error("a verdict must be recorded by the verifier")
          const produced = new Set(recs.filter((r) => r.log_path).map((r) => resolve(cfg.root, String(r.log_path))))
          const vp = verdictProblem(
            recs,
            { pass: p.pass ?? input.pass, claim: p.claim ?? input.claim, oracle_log: p.oracle_log, negative_control_log: p.negative_control_log, cross_check_log: p.cross_check_log },
            cfg,
            produced,
          )
          if (vp) throw new Error(`verdict record rejected: ${vp}`)
        }
        const rec = {
          ts,
          session: context.sessionID,
          agent: context.agent,
          tree_hash: treeHash(cfg.root, { stateDir: cfg.paths.stateDir }),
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
        }
        mkdirSync(dirname(provPath), { recursive: true })
        appendFileSync(provPath, JSON.stringify(rec) + "\n")
        return { content: JSON.stringify({ recorded: rec.ts, path: provPath }) }
      },
    })
  })
}
