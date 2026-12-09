import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { isWithinWriteRoots } from "./paths"

const ROOT = "/proj"
const STATE = ".research"

// Default: no assumed layout — any path inside the project is writable.
const ok = (p: string, roots: string[] = []) => isWithinWriteRoots(ROOT, roots, STATE, p)

test("allows any path inside the project, whatever the layout", () => {
  expect(ok("topk-redo/spec.md")).toBe(true)
  expect(ok("oracle/check.py")).toBe(true)
  expect(ok("app/main.ts")).toBe(true)
  expect(ok("lib/foo.rs")).toBe(true)
  expect(ok("notebooks/n.ipynb")).toBe(true)
  expect(ok("src/a.py")).toBe(true)
  expect(ok("scripts/nested/deep/x.py")).toBe(true)
  expect(ok("/proj/build/out.bin")).toBe(true)
})

test("allows root-level files and the temp dir; excludes the harness state dir", () => {
  expect(ok("README.md")).toBe(true)
  expect(ok(".research/logs/x.log")).toBe(false) // harness-owned
  expect(ok("/tmp/scratch.txt")).toBe(true)
})

test("denies paths outside the project (stay in your directory)", () => {
  expect(ok("/home/other/x.py")).toBe(false)
  expect(ok("../elsewhere/f.py")).toBe(false)
})

test("write_roots restricts in-root nested writes; '.' allows root files", () => {
  expect(ok("src/a.py", ["src", "tests"])).toBe(true)
  expect(ok("tests/t.py", ["src", "tests"])).toBe(true)
  expect(ok("vendor/lib.py", ["src", "tests"])).toBe(false)
  expect(ok("README.md", ["src"])).toBe(false) // root-level is scoped too
  expect(ok("README.md", ["src", "."])).toBe(true) // explicit "." allows root files
  expect(ok("packages/app/x.ts", ["packages/app"])).toBe(true) // multi-segment prefix
  expect(ok("/opt/pkg/x.py", ["/opt/pkg"])).toBe(true) // absolute external tree
  expect(ok("src/a.py", ["/opt/pkg"])).toBe(false) // only external -> no in-root
})

test("empty path is allowed", () => {
  expect(ok("")).toBe(true)
})

test("a project under the temp dir still respects write_roots", () => {
  const root = mkdtempSync(join(tmpdir(), "rh-proj-")) // /tmp/...
  const allow = (p: string) => isWithinWriteRoots(root, ["src"], ".research", p)
  expect(allow(join(root, "src", "x.py"))).toBe(true)
  expect(allow(join(root, "vendor", "x.py"))).toBe(false) // not swallowed by the temp rule
  expect(allow(join(tmpdir(), "elsewhere.txt"))).toBe(true)
})

test("canonicalises absolute paths and .. (no lexical escape)", () => {
  expect(isWithinWriteRoots("/proj", [], ".research", "/tmp/../etc/passwd")).toBe(false)
  expect(isWithinWriteRoots("/proj", [], ".research", "/proj/.research/../x")).toBe(true)
})

test("a symlink out of the project is not treated as inside", () => {
  const root = mkdtempSync(join(tmpdir(), "rh-sym-"))
  const outside = mkdtempSync(join(process.env.HOME ?? "/root", "rh-out-")) // not under /tmp
  symlinkSync(outside, join(root, "link"))
  expect(isWithinWriteRoots(root, [], ".research", join(root, "link", "x"))).toBe(false)
})

test("symlink/.. resolves like the OS, not lexically", () => {
  const root = mkdtempSync(join(tmpdir(), "rh-sym2-"))
  const outside = mkdtempSync(join(process.env.HOME ?? "/root", "rh-out2-"))
  mkdirSync(join(outside, "sub"))
  symlinkSync(join(outside, "sub"), join(root, "link"))
  // NB: don't use path.join here — it folds `..` lexically; pass the raw form.
  expect(isWithinWriteRoots(root, [], ".research", root + "/link/../evil.txt")).toBe(false)
})
