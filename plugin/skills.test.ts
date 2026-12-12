import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { INJECT_BY_AGENT, agentSystemPrompt, injectedSkillBodies, registerSkills } from "./skills"

// The reasoning-discipline rules live in two always-in-context copies (the research
// agent's system prompt and the injected research-loop skill). They must not drift:
// assert every canonical rule and the durable-record syntax appears in both.
const ROOT = import.meta.dir
const CANONICAL = join(ROOT, "skills", "research-loop", "SKILL.md")
const CONDENSED = join(ROOT, "agents", "research.md")

const ANCHORS = [
  "Predict before you run",
  "A contradiction is a bug until proven otherwise",
  "One change at a time; keep a written model",
  "Work the system stage by stage",
  "Don't outsource thinking",
  "Consolidate; don't flail",
  "Cautious claims",
  'kind:"model"',
  'kind:"expectation"',
  'kind:"claim"',
  "log_path",
  "basis:",
  // the gated `brief` example must agree (the gate requires params.raw)
  'kind:"brief"',
  "raw",
  // clone-into-the-project rule (both copies)
  "clone it into the project",
]

test("the two discipline copies stay in sync (same rules + record syntax)", () => {
  const canon = readFileSync(CANONICAL, "utf8")
  const cond = readFileSync(CONDENSED, "utf8")
  for (const a of ANCHORS) {
    expect(canon, `research-loop is missing: ${a}`).toContain(a)
    expect(cond, `research.md is missing: ${a}`).toContain(a)
  }
})

// OpenCode's `autoinvoke` flag only *lists* a skill; it never loads the body. So the
// relevant skill bodies must be injected into the agent prompt, and every skill must be
// listed (not hidden by `autoinvoke: false`).
test("the injected bodies match the agent map, and every referenced skill exists", () => {
  const inj = injectedSkillBodies("research")
  expect(inj).toContain("## Skill: Research Loop")
  expect(inj).toContain("## Skill: Validation")
  expect(inj).toContain("Predict before you run")
  expect(inj).toContain("Analytic ground truth")
  expect(injectedSkillBodies("verifier")).toContain("Analytic ground truth")
  expect(injectedSkillBodies("verifier")).not.toContain("## Skill: Research Loop")
  expect(injectedSkillBodies("recon")).toContain("Analytic ground truth")
  // every referenced skill dir resolves to a SKILL.md (a typo must not inject silently)
  for (const dirs of Object.values(INJECT_BY_AGENT))
    for (const d of dirs) expect(existsSync(join(ROOT, "skills", d, "SKILL.md")), d).toBe(true)
})

// Every agent must be told to scan the (passive) skill list — otherwise the domain
// skills sit unused and only `research` (whose prompt happens to say so) loads them.
test("every agent's prompt points at the skill list; a no-injection role still gets the pointer", () => {
  const ids = new Set([...Object.keys(INJECT_BY_AGENT), "nonexistent"])
  for (const id of ids) {
    const sys = agentSystemPrompt(id, "ROLE BODY")
    expect(sys, id).toContain("<available_skills>")
    expect(sys, id).toContain("skill({id})")
    expect(sys, id).toContain("ROLE BODY") // the role body is preserved
  }
  // a role with no injected skill bodies still gets the pointer
  expect(injectedSkillBodies("nonexistent")).toBe("")
  expect(agentSystemPrompt("nonexistent", "ROLE BODY")).toContain("Before you start: check the skills")
})

test("registerSkills lists every skill for an SRW project (autoinvoke true)", async () => {
  const added: any[] = []
  const ctx = { skill: { transform: (f: Function) => f({ add: (s: any) => added.push(s) }) } }
  await registerSkills(ctx, { root: "/home/hgoel/SRW", skillPacks: ["srw"] })
  expect(added.length).toBeGreaterThan(10)
  expect(added.every((s) => s.autoinvoke === true)).toBe(true)
  expect(added.map((s) => s.id)).toContain("srw-propagation")
})

test("with no skill_packs, domain skills are listed even for a not-yet-SRW root (clone-later)", async () => {
  const added: any[] = []
  const ctx = { skill: { transform: (f: Function) => f({ add: (s: any) => added.push(s) }) } }
  await registerSkills(ctx, { root: "/tmp" })
  // detection at load would miss srwpy the agent clones during the session, so list them
  expect(added.map((s) => s.id)).toContain("srw-propagation")
})

test("a non-SRW project registers only the core skills", async () => {
  const added: any[] = []
  const ctx = { skill: { transform: (f: Function) => f({ add: (s: any) => added.push(s) }) } }
  await registerSkills(ctx, { root: "/tmp", skillPacks: [] })
  const ids = added.map((s) => s.id)
  expect(ids).toContain("research-loop")
  expect(ids).not.toContain("srw-propagation")
})
