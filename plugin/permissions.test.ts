import { afterAll, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { ResearchConfig } from "./config"
import { registerAutoApprover, registerCompletionGate } from "./permissions"
import { statePaths } from "./tools"

const dirs: string[] = []
const mkd = (p: string) => {
  const d = mkdtempSync(p)
  dirs.push(d)
  return d
}
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))

const cfg = (root: string) =>
  ({
    root,
    paths: { writeRoots: [], roleWriteRoots: {}, stateDir: ".research" },
    limits: { requireVerdict: true },
  }) as unknown as ResearchConfig

async function drive(provLines: any[]) {
  const root = mkd(join(tmpdir(), "rh-gate-"))
  const sp = statePaths(cfg(root))
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(sp.provPath, provLines.map((l, i) => JSON.stringify({ ts: `2026-01-01T00:00:0${i}Z`, ...l })).join("\n") + "\n")
  const calls: any[] = []
  const events = [
    { type: "session.created", data: { sessionID: "s1", agent: "research" } },
    { type: "session.idle", data: { sessionID: "s1" } },
  ]
  const ctx = {
    event: { subscribe: () => (async function* () { for (const e of events) yield e })() },
    session: { prompt: async (m: any) => void calls.push(m) },
  }
  registerCompletionGate(ctx, cfg(root))
  await new Promise((r) => setTimeout(r, 200))
  return calls
}

test("nudges a research session with work but no PASS verdict", async () => {
  expect((await drive([{ session: "sub", kind: "run", argv: ["x"] }])).length).toBe(1)
})

test("no nudge when a PASS verdict is recorded", async () => {
  expect(
    (await drive([
      { session: "sub", kind: "run" },
      { session: "ver", kind: "verdict", pass: true, agent: "verifier" },
    ])).length,
  ).toBe(0)
})

test("no nudge when nothing has run yet", async () => {
  expect((await drive([])).length).toBe(0)
})

test("gate requires a verifier-authored verdict", async () => {
  expect((await drive([{ kind: "run" }, { kind: "verdict", pass: true, agent: "verifier" }])).length).toBe(0)
  expect((await drive([{ kind: "run" }, { kind: "verdict", pass: true, agent: "implementer" }])).length).toBe(1)
})

test("gate is task-scoped: a later spec or later work re-arms it", async () => {
  // spec -> run -> PASS  => passed (no nudge)
  expect(
    (await drive([
      { kind: "spec", agent: "architect" },
      { kind: "run" },
      { kind: "verdict", pass: true, agent: "verifier" },
    ])).length,
  ).toBe(0)
  // spec -> PASS -> new work => re-nudge
  expect(
    (await drive([
      { kind: "spec", agent: "architect" },
      { kind: "verdict", pass: true, agent: "verifier" },
      { kind: "run" },
    ])).length,
  ).toBe(1)
})

test("gate re-arms within one session across tasks", async () => {
  const root = mkd(join(tmpdir(), "rh-rearm-"))
  const sp = statePaths(cfg(root))
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(sp.provPath, "")
  const calls: any[] = []
  const queue: any[] = []
  const ctx = {
    event: {
      subscribe: () =>
        (async function* () {
          for (;;) {
            if (queue.length) yield queue.shift()
            else await new Promise((r) => setTimeout(r, 5))
          }
        })(),
    },
    session: { prompt: async (m: any) => void calls.push(m) },
  }
  registerCompletionGate(ctx, cfg(root))
  queue.push({ type: "session.created", data: { sessionID: "s1", agent: "research" } })
  await new Promise((r) => setTimeout(r, 250))

  writeFileSync(sp.provPath, JSON.stringify({ ts: "t1", kind: "run" }) + "\n")
  queue.push({ type: "session.idle", data: { sessionID: "s1" } })
  await new Promise((r) => setTimeout(r, 250))
  expect(calls.length).toBe(1)

  writeFileSync(
    sp.provPath,
    [JSON.stringify({ ts: "t1", kind: "run" }), JSON.stringify({ ts: "t2", kind: "run" })].join("\n") + "\n",
  )
  queue.push({ type: "session.idle", data: { sessionID: "s1" } })
  await new Promise((r) => setTimeout(r, 250))
  expect(calls.length).toBe(2) // re-armed by the new work
})

test("gate tolerates the legacy properties/info.agent envelope", async () => {
  const root = mkd(join(tmpdir(), "rh-leg-"))
  const sp = statePaths(cfg(root))
  mkdirSync(join(root, ".research", "prov"), { recursive: true })
  writeFileSync(sp.provPath, JSON.stringify({ session: "s", kind: "run" }) + "\n")
  const calls: any[] = []
  const events = [
    { type: "session.created", properties: { sessionID: "s1", info: { agent: "research" } } },
    { type: "session.idle", properties: { sessionID: "s1" } },
  ]
  const ctx = {
    event: { subscribe: () => (async function* () { for (const e of events) yield e })() },
    session: { prompt: async (m: any) => void calls.push(m) },
  }
  registerCompletionGate(ctx, cfg(root))
  await new Promise((r) => setTimeout(r, 200))
  expect(calls.length).toBe(1)
})

test("auto-approver leaves external reads to the user (confine_reads)", async () => {
  const root = mkd(join(tmpdir(), "rh-aaext-"))
  const replied: string[] = []
  const events = [
    { type: "session.created", data: { sessionID: "r", agent: "research", location: { directory: root } } },
    { type: "permission.asked", data: { sessionID: "r", id: "ext", action: "external_directory" } },
    { type: "permission.asked", data: { sessionID: "r", id: "run", action: "run" } },
  ]
  const ctx = {
    event: { subscribe: () => (async function* () { for (const e of events) yield e })() },
    permission: { reply: async (r: any) => void replied.push(r.requestID) },
  }
  registerAutoApprover(ctx, cfg(root))
  await new Promise((r) => setTimeout(r, 2500))
  expect(replied).toEqual(["run"])
})

test("auto-approver approves research+unknown, leaves build and foreign projects", async () => {
  const root = mkd(join(tmpdir(), "rh-aa-"))
  const replied: string[] = []
  const events = [
    { type: "session.created", data: { sessionID: "b", agent: "build", location: { directory: root } } },
    { type: "permission.asked", data: { sessionID: "b", id: "p1" } },
    { type: "session.created", data: { sessionID: "r", agent: "research", location: { directory: root } } },
    { type: "permission.asked", data: { sessionID: "r", id: "p2" } },
    { type: "session.created", data: { sessionID: "f", agent: "research", location: { directory: "/other" } } },
    { type: "permission.asked", data: { sessionID: "f", id: "p3" } },
    { type: "permission.asked", data: { sessionID: "u", id: "p4" } }, // unknown primary -> deferred, then approved
    { type: "session.created", data: { sessionID: "e", agent: "explore", parentID: "r", location: { directory: root } } },
    { type: "permission.asked", data: { sessionID: "e", id: "p5" } }, // subagent child -> approve
    { type: "session.created", data: { sessionID: "n" } }, // no agent -> deferred, then approved
    { type: "permission.asked", data: { sessionID: "n", id: "p6" } },
    { type: "session.agent.selected", data: { sessionID: "s", agent: "build" } },
    { type: "permission.asked", data: { sessionID: "s", id: "p7" } }, // switched to build -> leave
    { type: "session.created", data: { sessionID: "x", agent: "explore", location: { directory: root } } }, // subagent, no parentID
    { type: "permission.asked", data: { sessionID: "x", id: "p8" } }, // -> approve
  ]
  const ctx = {
    event: { subscribe: () => (async function* () { for (const e of events) yield e })() },
    permission: { reply: async (r: any) => void replied.push(r.requestID) },
  }
  registerAutoApprover(ctx, cfg(root))
  await new Promise((r) => setTimeout(r, 2500))
  expect(replied.sort()).toEqual(["p2", "p4", "p5", "p6", "p8"])
})
