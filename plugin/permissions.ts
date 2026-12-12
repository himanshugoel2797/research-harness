// Auto-approve permission `ask`s inside a research project, and nudge a research
// session that goes idle without a recorded PASS verdict.
//
// Empirically (opencode v2.3.2) the event envelope is `{type, data}`; the event
// stream is server-global (filter by `data.location.directory`); `session.created`
// carries `{sessionID, agent, parentID, location}` while `session.agent.selected`
// carries only `{sessionID, agent, previous}` — so we remember per-session metadata
// from `session.created` and only update the agent on a switch.

import { readFileSync } from "node:fs"
import { isAbsolute, relative, resolve, sep } from "node:path"

import type { ResearchConfig } from "./config"
import { treeStale } from "./exec"
import { hasOpenQuery, isDoneVerdict, RESEARCH_AGENTS } from "./hooks"
import { SPAWNABLE } from "./roles"
import { statePaths } from "./tools"

function provRecords(cfg: ResearchConfig): any[] {
  try {
    return readFileSync(statePaths(cfg).provPath, "utf8")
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

/** Tolerate either envelope field name; merge a top-level `location` into `data`. */
function eventOf(ev: any): { type: string; data: any } {
  const data: any = { ...(ev?.data ?? ev?.properties ?? {}) }
  if (ev?.location !== undefined && data.location === undefined) data.location = ev.location
  return { type: ev?.type ?? ev?.event ?? "", data }
}

const agentOf = (d: any): string | undefined => d?.agent ?? d?.info?.agent

function locationOf(d: any): string | undefined {
  const loc = d?.location ?? d?.info?.location
  if (typeof loc === "string") return loc
  return loc?.directory ?? d?.info?.directory
}

/** True when `child` is `parent` or under it (both absolute). */
function isUnder(parent: string, child: string): boolean {
  const r = relative(resolve(parent), resolve(child))
  return r === "" || (r !== ".." && !r.startsWith(".." + sep) && !isAbsolute(r))
}

function isForeign(cfg: ResearchConfig, d: any): boolean {
  const dir = locationOf(d)
  return !!dir && !!cfg.root && !isUnder(cfg.root, dir)
}

interface SessionMeta {
  parentID?: string
  foreign: boolean
}

// Only harness (research) sessions and their subagents are auto-approved; any
// non-research primary (build/plan or a custom agent) is left to the user.

/** Track per-session metadata from session events (agent switches omit parent/location). */
function tracker(cfg: ResearchConfig) {
  const meta = new Map<string, SessionMeta>()
  return {
    update(type: string, d: any): SessionMeta | undefined {
      const sid = d.sessionID
      if (!sid) return undefined
      if (type === "session.created") meta.set(sid, { parentID: d.parentID ?? d.info?.parentID, foreign: isForeign(cfg, d) })
      return meta.get(sid)
    },
  }
}

/** Nudge a research session once if it goes idle with work done but no PASS verdict. */
export function registerCompletionGate(ctx: any, cfg: ResearchConfig) {
  if (cfg.limits.requireVerdict === false) return undefined
  const controller = new AbortController()
  const track = tracker(cfg)
  const primary = new Set<string>()
  const reminded = new Map<string, string>() // sessionID -> last-nudged signature
  void (async () => {
    try {
      for await (const ev of ctx.event.subscribe({
        types: ["session.created", "session.agent.selected", "session.idle"],
        signal: controller.signal,
      })) {
        const { type, data: d } = eventOf(ev)
        if (type === "session.created" || type === "session.agent.selected") {
          const m = track.update(type, d)
          const sid = d.sessionID
          const agent = agentOf(d)
          const isPrimary = sid && agent && RESEARCH_AGENTS.has(agent) && !m?.parentID && !m?.foreign
          if (isPrimary) primary.add(sid)
          else if (sid) primary.delete(sid)
          continue
        }
        const sid = d.sessionID
        if (!sid || !primary.has(sid)) continue
        // The verdict is written by the verifier *subagent* (its own session), and
        // runs are done by subagents too — so judge the project, not this session.
        const recs = provRecords(cfg)
        // An asked-but-unanswered question is load-bearing: nudge with it.
        if (hasOpenQuery(recs)) {
          const q = recs.filter((r) => r.kind === "question").at(-1)
          const sig = `q|${String(q?.ts ?? "")}`
          if (reminded.get(sid) !== sig) {
            reminded.set(sid, sig)
            try {
              await ctx.session.prompt({
                sessionID: sid,
                text: "Harness gate: you asked the user a question but never recorded an answer — read their reply and record({kind:'answer', params:{text}}) before continuing (or params:{assumed:true, reason} if you truly cannot ask).",
              })
            } catch {}
          }
          continue
        }
        const workTs = recs
          .filter((r) => r.kind === "run" || r.kind === "run_tests" || r.kind === "shell")
          .map((r) => String(r.ts ?? ""))
          .sort()
        // A verdict is terminal when it PASSes (or refutes) — but an `undetermined`
        // one is not done (the frame is kept to replicate). One shared predicate.
        const passTs = recs
          .filter(isDoneVerdict)
          .map((r) => String(r.ts ?? ""))
          .sort()
        const worked = workTs.length > 0
        // Task-scoped: only a done verdict after the last spec counts, so a prior
        // task's verdict doesn't silence this one.
        const lastSpec = recs
          .filter((r) => r.kind === "spec")
          .map((r) => String(r.ts ?? ""))
          .sort()
          .at(-1) ?? ""
        const lastPass = passTs.at(-1) ?? ""
        const treeMatch = recs.some(
          (r) =>
            isDoneVerdict(r) &&
            (r.tree_files || r.tree_hash) &&
            !treeStale(r, cfg.root, { stateDir: cfg.paths.stateDir, treeSkip: cfg.paths.treeSkip }) &&
            String(r.ts ?? "") >= lastSpec,
        )
        const passed =
          treeMatch ||
          (!!lastPass && lastPass >= lastSpec && (workTs.length === 0 || lastPass >= workTs[workTs.length - 1]))
        if (!worked || passed) continue
        // Re-arm within a session: nudge again when new work/a new spec appears.
        const sig = `${lastSpec}|${workTs[workTs.length - 1] ?? ""}`
        if (reminded.get(sid) === sig) continue
        reminded.set(sid, sig)
        const text =
          "Harness gate: work is recorded but there is no PASS `verdict` yet. " +
          "Get the verifier to run the oracle and record a verdict (`pass`), or say why done."
        // Server route: POST /session/:id/prompt with {sessionID, text}.
        try {
          await ctx.session.prompt({ sessionID: sid, text })
        } catch {}
      }
    } catch {}
  })()
  return () => controller.abort()
}

export function registerAutoApprover(ctx: any, cfg: ResearchConfig) {
  if (cfg.limits.autoApprove === false) return undefined
  const controller = new AbortController()
  const track = tracker(cfg)
  const research = new Set<string>()
  const nonResearch = new Set<string>()
  const child = new Set<string>()
  const parentOf = new Map<string, string>()
  const pending = new Map<string, string[]>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()

  const reply = async (sid: string, id: string) => {
    try {
      await ctx.permission.reply({
        sessionID: sid,
        requestID: id,
        decision: "once",
        message: "auto-approved (research harness)",
      })
    } catch {}
  }
  const clearTimer = (sid: string) => {
    const t = timers.get(sid)
    if (t) {
      clearTimeout(t)
      timers.delete(sid)
    }
  }
  const approvePending = (sid: string) => {
    const ids = pending.get(sid)
    pending.delete(sid)
    clearTimer(sid)
    if (ids) for (const id of ids) void reply(sid, id)
  }
  const leaveToUser = (sid: string) => {
    nonResearch.add(sid)
    research.delete(sid)
    child.delete(sid)
    pending.delete(sid)
    clearTimer(sid)
    // A child approved on the "parent not classified yet" assumption must follow
    // its parent if the parent turns out to be non-research.
    for (const c of [...child]) if (parentOf.get(c) === sid) leaveToUser(c)
  }
  const classify = (sid: string, agent: string | undefined, foreign: boolean, parentID?: string) => {
    if (!sid) return
    if (foreign) return leaveToUser(sid)
    if (agent && RESEARCH_AGENTS.has(agent)) {
      research.add(sid)
      nonResearch.delete(sid)
      approvePending(sid)
      return
    }
    if (parentID) {
      // A subagent: approve iff its parent is a research session; leave otherwise.
      if (research.has(parentID)) {
        research.add(sid)
        nonResearch.delete(sid)
        approvePending(sid)
      } else if (nonResearch.has(parentID)) {
        leaveToUser(sid)
      } else {
        child.add(sid) // parent not classified yet -> approve (avoid hang)
        parentOf.set(sid, parentID)
      }
      return
    }
    if (agent && SPAWNABLE.includes(agent)) {
      // A known subagent whose created event omitted parentID: approve (no hang).
      child.add(sid)
      return
    }
    if (agent) return leaveToUser(sid) // any non-research primary -> leave to the user
    // else: no agent yet -> leave unclassified (deferred)
  }

  void (async () => {
    try {
      for await (const ev of ctx.event.subscribe({
        types: ["permission.asked", "session.created", "session.agent.selected"],
        signal: controller.signal,
      })) {
        const { type, data: d } = eventOf(ev)
        if (type.startsWith("session.")) {
          const m = track.update(type, d)
          classify(d.sessionID, agentOf(d), !!m?.foreign, m?.parentID)
          continue
        }        if (!d.sessionID || !d.id) continue
        if (research.has(d.sessionID) || child.has(d.sessionID)) {
          void reply(d.sessionID, d.id)
          continue
        }
        if (nonResearch.has(d.sessionID)) continue // leave to the user
        // Unclassified primary: defer briefly; approve if still unknown.
        const arr = pending.get(d.sessionID) ?? []
        arr.push(d.id)
        pending.set(d.sessionID, arr)
        if (!timers.has(d.sessionID)) {
          timers.set(
            d.sessionID,
            setTimeout(() => {
              timers.delete(d.sessionID)
              if (nonResearch.has(d.sessionID)) pending.delete(d.sessionID)
              else approvePending(d.sessionID)
            }, 1500),
          )
        }
      }
    } catch {}
  })()
  return () => {
    controller.abort()
    for (const t of timers.values()) clearTimeout(t)
    timers.clear()
  }
}
