import { afterAll, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { ensureGitIgnored, changedPaths, execCapture, git, readLog, treeHash, treeManifest, treeStale } from "./exec"

const dirs: string[] = []
const mkd = (p: string) => {
  const d = mkdtempSync(p)
  dirs.push(d)
  return d
}
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))

test("ensureGitIgnored is a no-op outside a repo and excludes the state dir inside one (idempotent)", () => {
  const root = mkd(join(tmpdir(), "rh-ign-"))
  // No repo yet: must NOT create one.
  ensureGitIgnored(root, ".research")
  expect(existsSync(join(root, ".git"))).toBe(false)

  git(root, ["init", "-q"])
  ensureGitIgnored(root, ".research")
  const exclude = readFileSync(join(root, ".git", "info", "exclude"), "utf8")
  expect(exclude).toContain(".research/")
  ensureGitIgnored(root, ".research")
  const count = readFileSync(join(root, ".git", "info", "exclude"), "utf8").split(/\r?\n/).filter((l) => l.trim() === ".research/").length
  expect(count).toBe(1)
})

test("treeHash works without a repo (fs fallback), skips the state dir, tracks edits", () => {
  const root = mkd(join(tmpdir(), "rh-norepo-"))
  writeFileSync(join(root, "a.py"), "x=1")
  const h0 = treeHash(root)
  writeFileSync(join(root, "a.py"), "x=12") // different size => different hash regardless of mtime
  expect(treeHash(root)).not.toBe(h0)

  mkdirSync(join(root, ".research"))
  writeFileSync(join(root, ".research", "cache.json"), "1")
  const h1 = treeHash(root)
  writeFileSync(join(root, ".research", "cache.json"), "2") // state dir changes ignored
  expect(treeHash(root)).toBe(h1)
})

test("treeHash ignores a tree_skip pattern so a run's outputs don't drift it", () => {
  const root = mkd(join(tmpdir(), "rh-skip-"))
  writeFileSync(join(root, "src.py"), "x=1")
  const h0 = treeHash(root, { treeSkip: ["**/__logs__"] })
  mkdirSync(join(root, "pkg", "__logs__"), { recursive: true })
  writeFileSync(join(root, "pkg", "__logs__", "run.log"), "noise")
  expect(treeHash(root, { treeSkip: ["**/__logs__"] })).toBe(h0) // skipped: no drift
  expect(treeHash(root)).not.toBe(h0) // without the skip it drifts
  writeFileSync(join(root, "src.py"), "x=2") // a real edit still shows
  expect(treeHash(root, { treeSkip: ["**/__logs__"] })).not.toBe(h0)
})

test("treeHash sees edits inside an untracked nested repo (a clone)", () => {
  const root = mkd(join(tmpdir(), "rh-nested-"))
  git(root, ["init", "-q"])
  git(root, ["config", "user.email", "a@b"])
  git(root, ["config", "user.name", "t"])
  writeFileSync(join(root, "a.txt"), "1")
  git(root, ["add", "-A"])
  git(root, ["commit", "-qm", "x"])
  // a nested repo the parent sees only as `?? srw/` — like `git clone <url> ./srw`
  const nested = join(root, "srw")
  mkdirSync(nested, { recursive: true })
  git(nested, ["init", "-q"])
  git(nested, ["config", "user.email", "a@b"])
  git(nested, ["config", "user.name", "t"])
  writeFileSync(join(nested, "f.py"), "1")
  git(nested, ["add", "-A"])
  git(nested, ["commit", "-qm", "init"])
  const h0 = treeHash(root)
  writeFileSync(join(nested, "f.py"), "2222") // edit inside the untracked clone
  expect(treeHash(root)).not.toBe(h0)
  // and when the clone is committed as a gitlink (tracked), not only untracked
  git(root, ["add", "srw"])
  git(root, ["commit", "-qm", "add clone"])
  const h1 = treeHash(root)
  writeFileSync(join(nested, "f.py"), "333333") // edit inside the committed clone
  expect(treeHash(root)).not.toBe(h1)
})

test("treeHash applies tree_skip in a repo too (untracked output dir)", () => {
  const root = mkd(join(tmpdir(), "rh-skipgit-"))
  const g = (a: string) => Bun.spawnSync(["git", "-C", root, ...a.split(" ")])
  g("init -q")
  g("config user.email a@b")
  g("config user.name t")
  writeFileSync(join(root, "a.txt"), "1")
  g("add -A")
  g("commit -qm x")
  const h0 = treeHash(root, { treeSkip: ["out"] })
  mkdirSync(join(root, "out"))
  writeFileSync(join(root, "out", "log.txt"), "noise") // untracked, skipped
  expect(treeHash(root, { treeSkip: ["out"] })).toBe(h0)
  writeFileSync(join(root, "other.txt"), "1") // untracked, not skipped
  expect(treeHash(root, { treeSkip: ["out"] })).not.toBe(h0)
})

test("treeHash changes when an untracked file's content changes", () => {
  const root = mkd(join(tmpdir(), "rh-hash-"))
  const g = (a: string) => Bun.spawnSync(["git", "-C", root, ...a.split(" ")])
  g("init -q")
  g("config user.email a@b")
  g("config user.name t")
  writeFileSync(join(root, "a.txt"), "1")
  g("add -A")
  g("commit -qm x")

  const h0 = treeHash(root)
  writeFileSync(join(root, "new.py"), "x=1") // untracked
  const h1 = treeHash(root)
  expect(h1).not.toBe(h0)

  writeFileSync(join(root, "new.py"), "x=2") // change untracked content
  const h2 = treeHash(root)
  expect(h2).not.toBe(h1) // the bug: `git diff HEAD` ignored untracked contents
})

test("treeHash handles an untracked file with a space in its name", () => {
  const root = mkd(join(tmpdir(), "rh-hash2-"))
  const g = (a: string) => Bun.spawnSync(["git", "-C", root, ...a.split(" ")])
  g("init -q")
  g("config user.email a@b")
  g("config user.name t")
  writeFileSync(join(root, "a.txt"), "1")
  g("add -A")
  g("commit -qm x")

  writeFileSync(join(root, "my file.txt"), "1")
  const h1 = treeHash(root)
  writeFileSync(join(root, "my file.txt"), "2")
  expect(treeHash(root)).not.toBe(h1) // porcelain quotes it; must read the real name
})

test("changedPaths is root-relative, handles spaces, strips a nested prefix", () => {
  const parent = mkd(join(tmpdir(), "rh-cp-"))
  const g = (dir: string, a: string) => Bun.spawnSync(["git", "-C", dir, ...a.split(" ")])
  g(parent, "init -q")
  g(parent, "config user.email a@b")
  g(parent, "config user.name t")
  writeFileSync(join(parent, "a.txt"), "1")
  g(parent, "add -A")
  g(parent, "commit -qm x")
  writeFileSync(join(parent, "a.txt"), "2") // tracked change
  writeFileSync(join(parent, "my file.txt"), "1") // untracked with a space
  expect(changedPaths(parent)).toContain("a.txt")
  expect(changedPaths(parent)).toContain("my file.txt")

  // nested project: paths must be relative to the project root, not the repo root
  const sub = join(parent, "sub")
  mkdirSync(sub)
  writeFileSync(join(sub, "x.py"), "1")
  expect(changedPaths(sub)).toContain("x.py")
})

test("treeStale: adding a file is free; editing/removing a recorded file is stale (content-aware)", () => {
  const root = mkd(join(tmpdir(), "rh-stale-"))
  const g = (a: string) => Bun.spawnSync(["git", "-C", root, ...a.split(" ")])
  g("init -q")
  g("config user.email a@b")
  g("config user.name t")
  writeFileSync(join(root, "a.txt"), "1")
  g("add -A")
  g("commit -qm x")
  const rec = { tree_files: treeManifest(root) }
  expect(treeStale(rec, root)).toBe(false)
  writeFileSync(join(root, "new.py"), "x") // ADD
  expect(treeStale(rec, root)).toBe(false) // additions are free
  writeFileSync(join(root, "a.txt"), "1") // same content
  expect(treeStale(rec, root)).toBe(false)
  // a same-size, same-mtime edit is still caught (content hash)
  const rec2 = { tree_files: treeManifest(root) }
  const st = statSync(join(root, "a.txt"))
  writeFileSync(join(root, "a.txt"), "2")
  utimesSync(join(root, "a.txt"), st.atime, st.mtime)
  expect(treeStale(rec2, root)).toBe(true)
})

test("treeStale falls back to the whole-tree hash when a record has no manifest", () => {
  const root = mkd(join(tmpdir(), "rh-stalefb-"))
  const g = (a: string) => Bun.spawnSync(["git", "-C", root, ...a.split(" ")])
  g("init -q")
  g("config user.email a@b")
  g("config user.name t")
  writeFileSync(join(root, "a.txt"), "1")
  g("add -A")
  g("commit -qm x")
  const rec = { tree_hash: treeHash(root) } // no tree_files
  expect(treeStale(rec, root)).toBe(false)
  writeFileSync(join(root, "a.txt"), "2")
  expect(treeStale(rec, root)).toBe(true)
})

test("treeManifest keeps a symlinked subtree and does not loop on a self-reference", () => {
  const root = mkd(join(tmpdir(), "rh-sym-"))
  const g = (a: string) => Bun.spawnSync(["git", "-C", root, ...a.split(" ")])
  g("init -q")
  g("config user.email a@b")
  g("config user.name t")
  writeFileSync(join(root, "a.txt"), "1")
  g("add -A")
  g("commit -qm x")
  mkdirSync(join(root, "sub"))
  writeFileSync(join(root, "sub", "f.txt"), "1")
  symlinkSync(join(root, "sub"), join(root, "sl")) // symlink to a dir
  const m = treeManifest(root)
  expect(Object.keys(m)).toContain("sub/f.txt")
  expect(Object.keys(m)).toContain("sl/f.txt")
})

test("treeStale: adding a symlink to an existing nested repo is not stale (no key move)", () => {
  const root = mkd(join(tmpdir(), "rh-symstale-"))
  const g = (d: string, a: string) => Bun.spawnSync(["git", "-C", d, ...a.split(" ")])
  g(root, "init -q")
  g(root, "config user.email a@b")
  g(root, "config user.name t")
  writeFileSync(join(root, "a.txt"), "1")
  g(root, "add -A")
  g(root, "commit -qm x")
  // `sub` is a NESTED REPO, so `git ls-files -o` lists it as a directory entry — the
  // case the global-`seen` guard mishandled (a plain dir is listed file-by-file and
  // never exercises the guard).
  const sub = join(root, "sub")
  mkdirSync(sub)
  g(sub, "init -q")
  g(sub, "config user.email a@b")
  g(sub, "config user.name t")
  writeFileSync(join(sub, "f.txt"), "1")
  g(sub, "add -A")
  g(sub, "commit -qm init")
  const rec = { tree_files: treeManifest(root) }
  expect(Object.keys(rec.tree_files)).toContain("sub/f.txt")
  symlinkSync(sub, join(root, "sl")) // a NEW symlink to the existing nested repo
  expect(treeStale(rec, root)).toBe(false) // keys must not move
})

test("treeManifest handles a densely cross-linked tree (listing memoized per realpath)", () => {
  const root = mkd(join(tmpdir(), "rh-dense-"))
  const g = (a: string) => Bun.spawnSync(["git", "-C", root, ...a.split(" ")])
  g("init -q")
  g("config user.email a@b")
  g("config user.name t")
  const N = 4
  for (let i = 0; i < N; i++) {
    mkdirSync(join(root, "D" + i))
    writeFileSync(join(root, "D" + i, "f" + i), "1")
  }
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) if (i !== j) symlinkSync(join(root, "D" + j), join(root, "D" + i, "toD" + j))
  const t0 = Date.now()
  const m = treeManifest(root)
  expect(Object.keys(m).length).toBeGreaterThan(0)
  // without per-realpath memoization this is factorial in walks and takes seconds
  expect(Date.now() - t0).toBeLessThan(4000)
})

test("execCapture timeout kills the process group (grandchild holding pipes)", async () => {
  const dir = mkd(join(tmpdir(), "rh-to-"))
  const t = Date.now()
  const res = await execCapture(["bash", "-c", "sleep 10 & wait"], {
    cwd: dir,
    logDir: dir,
    timeoutMs: 400,
  })
  expect(res.timedOut).toBe(true)
  expect(res.code).toBe(124)
  expect(Date.now() - t).toBeLessThan(3000) // not the full 10s
})

test("git() treats a signal-killed child as failure, not success", () => {
  const bin = mkd(join(tmpdir(), "rh-bin-"))
  const shim = join(bin, "git")
  writeFileSync(shim, "#!/bin/sh\nkill -TERM $$\n")
  chmodSync(shim, 0o755)
  const old = process.env.PATH
  process.env.PATH = bin + ":" + old
  try {
    expect(git(tmpdir(), ["rev-parse"]).code).not.toBe(0) // exitCode null -> not 0
  } finally {
    process.env.PATH = old
  }
})

test("readLog handles missing files, head/tail, and grep", () => {
  const root = mkd(join(tmpdir(), "rh-readlog-"))
  const lp = join(root, "x.log")
  expect(readLog(lp, {})).toContain("missing log")
  writeFileSync(lp, "l1\nl2\nl3\nl4\nl5")
  expect(readLog(lp, { head: 2 })).toBe("l1\nl2")
  expect(readLog(lp, { tail: 2 })).toBe("l4\nl5")
  expect(readLog(lp, { grep: "l3" })).toBe("l3")
  expect(readLog(lp, { grep: "zzz" })).toContain("no lines matching")
  expect(readLog(lp, { head: 3, grep: "l2" })).toBe("l2") // head then grep
})

test("execCapture records a timeout and its duration", async () => {
  const root = mkd(join(tmpdir(), "rh-exec-"))
  const logDir = join(root, "logs")
  const res = await execCapture(["sh", "-c", "sleep 5"], { cwd: root, logDir, timeoutMs: 300 })
  expect(res.timedOut).toBe(true)
  expect(res.durationMs).toBeGreaterThan(0)
  expect(existsSync(res.logPath)).toBe(true)
})
