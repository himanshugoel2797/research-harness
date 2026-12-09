// Auto-approve permission `ask`s inside a research project, and nudge a research
// session that goes idle without a recorded PASS verdict.
//
// Empirically (opencode v2.3.2) the event envelope is `{type, data}` and
// `session.created`/`session.agent.selected` carry a flat `data.agent`. The event
// stream is server-global, so we also filter by `data.location.directory`.

import { readFileSync } from "node:fs"
import { resolve } from "node:path"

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

/** True when the event belongs to a different project directory than cfg.root. */
function isForeign(cfg: ResearchConfig, d: any): boolean {
  const dir = locationOf(d)
  return !!dir && !!cfg.root && resolve(dir) !== resolve(cfg.root)
}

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
          if (agentOf(d) === "research" && !isForeign(cfg, d)) primary.add(sid)
          else primary.delete(sid)
          continue
        }
        const sid = d.sessionID
        if (!sid || !primary.has(sid) || reminded.has(sid)) continue
        // The verdict is written by the verifier *subagent* (its own session), and
        // runs are done by subagents too — so judge the project, not this session.
        const recs = provRecords(cfg)
        const worked = recs.some((r) => r.kind === "run" || r.kind === "run_tests")
        const passed = recs.some((r) => r.kind === "verdict" && r.pass === true && r.agent === "verifier")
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

// Non-research *primary* agents whose asks are left to the user. Everything else
// (harness subagents, `explore`, unknown agents) is approvable so nothing hangs.
const NON_RESEARCH_PRIMARIES = new Set(["build", "plan"])

export function registerAutoApprover(ctx: any, cfg: ResearchConfig) {
  if (cfg.limits.autoApprove === false) return undefined
  const controller = new AbortController()
  const research = new Set<string>()
  const nonResearch = new Set<string>()
  void (async () => {
    try {
      for await (const ev of ctx.event.subscribe({
        types: ["permission.asked", "session.created", "session.agent.selected"],
        signal: controller.signal,
      })) {
        const { type, data: d } = eventOf(ev)
        if (type === "session.created" || type === "session.agent.selected") {
          const sid = d.sessionID
          const agent = agentOf(d)
          if (sid && agent && RESEARCH_AGENTS.has(agent) && !isForeign(cfg, d)) {
            research.add(sid)
            nonResearch.delete(sid)
          } else if (sid && agent && (NON_RESEARCH_PRIMARIES.has(agent) || isForeign(cfg, d))) {
            nonResearch.add(sid)
            research.delete(sid)
          }
          // else: unknown/absent agent -> leave unclassified (approved)
          continue
        }
        if (!d.sessionID || !d.id) continue
        // Approve research sessions; leave known build/plan (or other projects) to
        // the user; approve unknown sessions so a subagent never hangs.
        if (nonResearch.has(d.sessionID) && !research.has(d.sessionID)) continue
        try {
          await ctx.permission.reply({
            sessionID: d.sessionID,
            requestID: d.id,
            decision: "once",
            message: "auto-approved (research harness)",
          })
        } catch {}
      }
    } catch {}
  })()
  return () => controller.abort()
}
