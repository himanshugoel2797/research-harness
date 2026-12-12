import { afterAll, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { DOMAIN_SKILLS, looksLikeSrw, permissionsFor } from "./roles"

const dirs: string[] = []
const mkd = (p: string) => {
  const d = mkdtempSync(p)
  dirs.push(d)
  return d
}
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))

test("permissions deny by default, allow external_directory, and scope subagent", () => {
  const rules = permissionsFor("research")
  expect(rules[0]).toEqual({ action: "*", resource: "*", effect: "deny" })
  expect(rules).toContainEqual({ action: "external_directory", resource: "*", effect: "allow" })
  // subagent is an explicit allowlist, not `*`
  expect(rules).toContainEqual({ action: "subagent", resource: "architect", effect: "allow" })
  expect(rules.some((r) => r.action === "subagent" && r.resource === "*")).toBe(false)
})

test("verifier has no edit; research has no edit and no shell", () => {
  const actions = (id: string) => new Set(permissionsFor(id).map((r) => r.action))
  expect(actions("verifier").has("edit")).toBe(false)
  expect(actions("research").has("edit")).toBe(false)
  expect(actions("research").has("shell")).toBe(false)
  expect(actions("research").has("execute")).toBe(false) // no Code-Mode no-op scratchpad
  expect(actions("research").has("run")).toBe(true)
  expect(actions("implementer").has("edit")).toBe(true)
  expect(actions("implementer").has("shell")).toBe(true)
  // recon writes (the reproduction) but does not run — so the researcher predicts first
  expect(actions("recon").has("edit")).toBe(true)
  expect(actions("recon").has("run")).toBe(false)
  expect(actions("recon").has("shell")).toBe(false)
  // the adversary is an independent writer (the cross-check)
  expect(actions("adversary").has("edit")).toBe(true)
  expect(actions("adversary").has("run")).toBe(true)
})

test("SRW pack is domain; detection finds a srwpy dir", () => {
  const root = mkd(join(tmpdir(), "rh-xyz-")) // prefix must not contain "srw"
  expect(looksLikeSrw(root)).toBe(false)
  mkdirSync(join(root, "srwpy"))
  expect(looksLikeSrw(root)).toBe(true)
  expect(DOMAIN_SKILLS.has("srw-api")).toBe(true)
  expect(DOMAIN_SKILLS.has("research-loop")).toBe(false)
})
