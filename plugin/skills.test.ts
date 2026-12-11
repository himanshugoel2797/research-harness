import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { injectedSkillBodies } from "./skills"

// The reasoning-discipline rules live in two always-in-context copies (the research
// agent's system prompt and the auto-invoked research-loop skill). They must not
// drift: assert every canonical rule and the durable-record syntax appears in both.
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
// AUTOINVOKE skills must be injected into the research prompt, and every skill must be
// listed (not hidden by `autoinvoke: false`).
test("the research-loop and validation bodies are injected (not just listed)", () => {
  const inj = injectedSkillBodies("research")
  expect(inj).toContain("## Skill: Research Loop")
  expect(inj).toContain("## Skill: Validation")
  expect(inj).toContain("Predict before you run")
  expect(inj).toContain("Analytic ground truth")
  // the verifier/checker/drafter get validation (not the research loop)
  expect(injectedSkillBodies("verifier")).toContain("Analytic ground truth")
  expect(injectedSkillBodies("verifier")).not.toContain("## Skill: Research Loop")
  // an unrelated agent gets nothing
  expect(injectedSkillBodies("scout")).toBe("")
})

test("every skill is listed to the model (autoinvoke: true, not the hiding form)", () => {
  const src = readFileSync(join(ROOT, "skills.ts"), "utf8")
  expect(src).toContain("autoinvoke: true")
  expect(src).not.toMatch(/autoinvoke:\s*AUTOINVOKE_SKILLS\.has/)
})
