// Auto-approve permission `ask`s inside a research project, and nudge a research
// session that goes idle without a recorded PASS verdict.
//
// Empirically (opencode v2.3.2) the event envelope is `{type, data}` and
// `session.created`/`session.agent.selected` carry a flat `data.agent`. The event
// stream is server-global, so we also filter by `data.location.directory`.

import { readFileSync } from "node:fs"
import { isAbsolute, relative, resolve, sep } from "node:path"

import type { ResearchConfig } from "./config"
import { RESEARCH_AGENTS } from "./hooks"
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

/** Tolerate either envelope field name for the event type/payload. */
function eventOf(ev: any): { type: string; data: any } {
  return { type: ev?.type ?? ev?.event ?? "", data: ev?.data ?? ev?.properties ?? {} }
}

const agentOf = (d: any): string | undefined => d?.agent ?? d?.info?.agent

/** Directory of the event, if it carries one (to ignore other projects). */
function locationOf(d: any): string | undefined {
  const loc = d?.location
  return typeof loc === "string" ? loc : loc?.directory
}

/** True when `child` is `parent` or under it (canonical-ish, both absolute). */
function isUnder(parent: string, child: string): boolean {
  const r = relative(resolve(parent), resolve(child))
  return r === "" || (r !== ".." && !r.startsWith(".." + sep) && !isAbsolute(r))
}

/** True when the event belongs to a different project directory than cfg.root. */
function isForeign(cfg: ResearchConfig, d: any): boolean {
  const dir = locationOf(d)
  return !!dir && !!cfg.root && !isUnder(cfg.root, dir)
}

// Non-research *primary* agents whose asks are left to the user. Everything else
// (harness subagents, `explore`, unknown agents) is approvable so nothing hangs.
const NON_RESEARCH_PRIMARIES = new Set(["build", "plan"])

/** Nudge a research session once if it goes idle with work done but no PASS verdict. */
export function registerCompletionGate(ctx: any, cfg: ResearchConfig) {
  if (cfg.limits.requireVerdict === false) return undefined
  const controller = new AbortController()
  const primary = new Set<string>()
  const reminded = new Set<string>()
  void (async () => {
    try {
      for await (const ev of ctx.event.subscribe({
        types: ["session.created", "session.agent.selected", "session.idle"],
        signal: controller.signal,
      })) {
        const { type, data: d } = eventOf(ev)
        if (type === "session.created" || type === "session.agent.selected") {
          const sid = d.sessionID
          const agent = agentOf(d)
          // Track any research-agent *primary* (no parent), so `--agent implementer`
          // etc. are gated too; subagent sessions are not nudged.
          if (!d.parentID && agent && RESEARCH_AGENTS.has(agent) && !isForeign(cfg, d)) primary.add(sid)
          else primary.delete(sid)
          continue
        }
        const sid = d.sessionID
        if (!sid || !primary.has(sid) || reminded.has(sid)) continue
        // The verdict is written by the verifier *subagent* (its own session), and
        // runs are done by subagents too — so judge the project, not this session.
        // "Passed" means the most recent work is followed by a verifier PASS (so a
        // stale PASS from an earlier task doesn't suppress the nudge).
        const recs = provRecords(cfg)
        const workTs = recs
          .filter((r) => r.kind === "run" || r.kind === "run_tests" || r.kind === "shell")
          .map((r) => String(r.ts ?? ""))
          .sort()
        const passTs = recs
          .filter((r) => r.kind === "verdict" && r.pass === true && r.agent === "verifier")
          .map((r) => String(r.ts ?? ""))
          .sort()
        const worked = workTs.length > 0
        const passed = passTs.length > 0 && (workTs.length === 0 || passTs[passTs.length - 1] >= workTs[workTs.length - 1])
        if (!worked || passed) continue
        reminded.add(sid)
        const text =
          "Harness gate: work is recorded but there is no PASS `verdict` yet. " +
          "Get the verifier to run the oracle and record a verdict (`pass`), or say why done."
        const parts = [{ type: "text", text }]
        try {
          await ctx.session.prompt({ sessionID: sid, parts })
        } catch {
          try {
            await ctx.session.inbox?.enqueue?.({ sessionID: sid, parts })
          } catch {}
        }
      }
    } catch {}
  })()
  return () => controller.abort()
}

export function registerAutoApprover(ctx: any, cfg: ResearchConfig) {
  if (cfg.limits.autoApprove === false) return undefined
  const controller = new AbortController()
  const research = new Set<string>()
  const nonResearch = new Set<string>()
  const child = new Set<string>() // known subagent sessions (must never hang)
  // Asks that arrived before their session was classified are deferred briefly, so
  // a `build`/`plan` ask that races `session.created` is not wrongly approved.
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
  const classify = (sid: string, agent: string | undefined, foreign: boolean, isChild: boolean) => {
    if (!sid) return
    if (foreign) {
      // A different project: leave its asks to the user (even for children).
      nonResearch.add(sid)
      research.delete(sid)
      child.delete(sid)
      pending.delete(sid)
      clearTimer(sid)
      return
    }
    if (agent && RESEARCH_AGENTS.has(agent)) {
      research.add(sid)
      nonResearch.delete(sid)
      approvePending(sid)
      return
    }
    if (isChild) {
      child.add(sid) // a subagent of a research session -> approve
      return
    }
    if (agent) {
      // Any non-research primary (build/plan/other): leave to the user.
      nonResearch.add(sid)
      research.delete(sid)
      pending.delete(sid)
      clearTimer(sid)
    }
    // else: no agent yet -> leave unclassified (deferred/approved)
  }

  void (async () => {
    try {
      for await (const ev of ctx.event.subscribe({
        types: ["permission.asked", "session.created", "session.agent.selected"],
        signal: controller.signal,
      })) {
        const { type, data: d } = eventOf(ev)
        if (type.startsWith("session.")) {
          classify(d.sessionID, agentOf(d), isForeign(cfg, d), !!d.parentID)
          continue
        }
        if (!d.sessionID || !d.id) continue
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
  return () => controller.abort()
}
