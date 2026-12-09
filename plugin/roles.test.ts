import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { DOMAIN_SKILLS, looksLikeSrw, permissionsFor } from "./roles"

test("permissions deny by default, allow external_directory, and scope subagent", () => {
  const rules = permissionsFor("research")
  expect(rules[0]).toEqual({ action: "*", resource: "*", effect: "deny" })
  expect(rules).toContainEqual({ action: "external_directory", resource: "*", effect: "allow" })
  // subagent is an explicit allowlist, not `*`
  expect(rules).toContainEqual({ action: "subagent", resource: "architect", effect: "allow" })
  expect(rules.some((r) => r.action === "subagent" && r.resource === "*")).toBe(false)
})

test("verifier has no edit; research has no edit", () => {
  const actions = (id: string) => new Set(permissionsFor(id).map((r) => r.action))
  expect(actions("verifier").has("edit")).toBe(false)
  expect(actions("research").has("edit")).toBe(false)
  expect(actions("implementer").has("edit")).toBe(true)
})

test("SRW pack is domain; detection finds a srwpy dir", () => {
  const root = mkdtempSync(join(tmpdir(), "rh-xyz-")) // prefix must not contain "srw"
  expect(looksLikeSrw(root)).toBe(false)
  mkdirSync(join(root, "srwpy"))
  expect(looksLikeSrw(root)).toBe(true)
  expect(DOMAIN_SKILLS.has("srw-api")).toBe(true)
  expect(DOMAIN_SKILLS.has("research-loop")).toBe(false)
})
