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
  expect(rules).toContainEqual({ action: "subagent", resource: "recon", effect: "allow" })
  expect(rules.some((r) => r.action === "subagent" && r.resource === "*")).toBe(false)
})

test("research has edit+shell; the verifier writes the cross-check; recon does not run", () => {
  const actions = (id: string) => new Set(permissionsFor(id).map((r) => r.action))
  expect(actions("research").has("edit")).toBe(true)
  expect(actions("research").has("shell")).toBe(true)
  expect(actions("verifier").has("edit")).toBe(true)
  expect(actions("verifier").has("verdict")).toBe(true)
  expect(actions("implementer").has("edit")).toBe(true)
  expect(actions("implementer").has("shell")).toBe(true)
  // recon authors the reproduction but does not run — so the researcher predicts first
  expect(actions("recon").has("edit")).toBe(true)
  expect(actions("recon").has("run")).toBe(false)
  expect(actions("recon").has("shell")).toBe(false)
})

test("SRW pack is domain; detection finds a srwpy dir", () => {
  const root = mkd(join(tmpdir(), "rh-xyz-")) // prefix must not contain "srw"
  expect(looksLikeSrw(root)).toBe(false)
  mkdirSync(join(root, "srwpy"))
  expect(looksLikeSrw(root)).toBe(true)
  expect(DOMAIN_SKILLS.has("srw-api")).toBe(true)
  expect(DOMAIN_SKILLS.has("research-loop")).toBe(false)
})
