// Process execution with guaranteed full-log capture. argv only; never a pipe.

import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync, existsSync } from "node:fs"
import { join, dirname, resolve } from "node:path"

export function shq(s: string): string {
  if (s === "") return "''"
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : "'" + s.replace(/'/g, "'\\''") + "'"
}

export interface ExecResult {
  code: number
  timedOut: boolean
  logPath: string
  durationMs: number
  text: string
  peakRssKb?: number
}

export async function execCapture(
  argv: string[],
  opts: { cwd: string; env?: Record<string, string | undefined>; timeoutMs?: number; logDir: string; measure?: boolean; logPath?: string },
): Promise<ExecResult> {
  mkdirSync(opts.logDir, { recursive: true })
  const logPath = opts.logPath ?? join(opts.logDir, crypto.randomUUID().replace(/-/g, "").slice(0, 16) + ".log")
  mkdirSync(dirname(logPath), { recursive: true })
  const start = Date.now()
  const timeBin = "/usr/bin/time"
  const wrap = opts.measure === true && process.platform === "linux" && existsSync(timeBin)
  const spawnArgv = wrap ? [timeBin, "-v", ...argv] : argv
  let code = 0
  let timedOut = false
  let out = ""
  let err = ""
  try {
    const proc = Bun.spawn(spawnArgv, {
      cwd: opts.cwd,
      env: { ...process.env, ...(opts.env ?? {}) },
      stdout: "pipe",
      stderr: "pipe",
      detached: true, // own process group, so we can kill the whole tree
    })
    let timer: ReturnType<typeof setTimeout> | null = null
    if (opts.timeoutMs && opts.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true
        // Kill the process group (children may hold the pipes); fall back to the pid.
        try {
          process.kill(-proc.pid, "SIGKILL")
        } catch {
          try {
            proc.kill()
          } catch {}
        }
      }, opts.timeoutMs)
    }
    ;[out, err] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ])
    code = await proc.exited
    if (timer) clearTimeout(timer)
  } catch (e: any) {
    err = String(e?.message ?? e)
    code = 127
  }
  const text = "$ " + argv.map(shq).join(" ") + "\n" + out + (err ? "\n--- stderr ---\n" + err : "")
  writeFileSync(logPath, text)
  let peakRssKb: number | undefined
  if (wrap) {
    const m = /Maximum resident set size \(kbytes\):\s*(\d+)/.exec(err)
    if (m) peakRssKb = Number(m[1])
  }
  return { code: timedOut ? 124 : code, timedOut, logPath, durationMs: Date.now() - start, text, peakRssKb }
}

export function headLines(text: string, n: number): string {
  return text.split("\n").slice(0, Math.max(n, 1)).join("\n")
}

export function tailLines(text: string, n: number): string {
  const lines = text.split("\n")
  return lines.slice(Math.max(lines.length - n, 0)).join("\n")
}

export function readLog(
  path: string,
  opts: { grep?: string; tail?: number; head?: number },
): string {
  if (!existsSync(path)) return `(missing log: ${path})`
  let text = readFileSync(path, "utf8")
  if (opts.head != null) text = headLines(text, opts.head)
  else if (opts.tail != null) text = tailLines(text, opts.tail)
  if (opts.grep) {
    const hits = text.split("\n").filter((l) => l.includes(opts.grep as string))
    text = hits.length ? hits.join("\n") : `(no lines matching ${JSON.stringify(opts.grep)})`
  }
  return text
}

export function git(root: string, args: string[]): { code: number; out: string } {
  try {
    const p = Bun.spawnSync(["git", "-C", root, ...args], { stdout: "pipe", stderr: "pipe" })
    // exitCode is null when killed by a signal; do not treat that as success.
    return { code: p.exitCode ?? 127, out: (p.stdout ?? "").toString() }
  } catch {
    return { code: 127, out: "" }
  }
}

/** Append `stateDir/` to a file if not already present. */
function ensureLine(file: string, stateDir: string): void {
  const line = stateDir.replace(/\/$/, "") + "/"
  let text = ""
  try {
    text = existsSync(file) ? readFileSync(file, "utf8") : ""
  } catch {}
  if (text.split(/\r?\n/).some((l) => l.trim() === line || l.trim() === stateDir)) return
  const sep = text && !text.endsWith("\n") ? "\n" : ""
  try {
    writeFileSync(file, text + sep + line + "\n")
  } catch {}
}

/** True when `root` is inside a git work tree. Never creates one. */
export function isGitRepo(root: string): boolean {
  return git(root, ["rev-parse", "--is-inside-work-tree"]).code === 0
}

/** Keep the harness state dir out of git status, assuming `root` is in a repo.
 *  Uses `.git/info/exclude` so a tracked `.gitignore` is never dirtied; for a
 *  project nested in a parent repo, the parent's exclude is used (with the
 *  repo-relative prefix). No-op outside a repo — we never `git init` here. */
export function ensureGitIgnored(root: string, stateDir: string): void {
  if (!isGitRepo(root)) return
  const prefix = git(root, ["rev-parse", "--show-prefix"]).out.trim()
  if (prefix === "") {
    const exclude = git(root, ["rev-parse", "--git-path", "info/exclude"]).out.trim()
    ensureLine(exclude ? resolve(root, exclude) : join(root, ".git", "info", "exclude"), stateDir)
    return
  }
  // Nested in a parent repo: write the exclude line (with the subdir prefix) there.
  const common = git(root, ["rev-parse", "--git-common-dir"]).out.trim()
  const exclude = common ? join(resolve(root, common), "info", "exclude") : join(root, ".git", "info", "exclude")
  ensureLine(exclude, prefix.replace(/\/$/, "/") + stateDir)
}

/** Ensure the state dir is ignored and a commit identity exists — inside a repo
 *  only (no `git init`; the research agent checks and asks the user). */
export function ensureGitIdentity(root: string, stateDir: string): void {
  if (!isGitRepo(root)) return
  ensureGitIgnored(root, stateDir)
  if (git(root, ["config", "user.email"]).out.trim()) return
  git(root, ["config", "user.email", "harness@local"])
  git(root, ["config", "user.name", "research-harness"])
}

/** Prefix of `root` within its repo (e.g. "sub/" when nested), else "". */
function rootPrefix(root: string): string {
  return git(root, ["rev-parse", "--show-prefix"]).out.trim()
}

/** Paths changed (vs `base` if given, else vs HEAD incl. staged), root-relative. */
export function changedPaths(root: string, base?: string): string[] {
  const prefix = rootPrefix(root)
  const strip = (p: string) => (prefix && p.startsWith(prefix) ? p.slice(prefix.length) : p)
  const z = (args: string[]) => git(root, args).out.split("\0").filter(Boolean).map(strip)
  const tracked = base
    ? z(["diff", base, "--name-only", "-z"])
    : [...z(["diff", "--name-only", "-z"]), ...z(["diff", "--cached", "--name-only", "-z"])]
  const untracked = git(root, ["status", "--porcelain", "--untracked-files=all", "-z"]).out
    .split("\0")
    .filter((r) => r.startsWith("?? "))
    .map((r) => strip(r.slice(3)))
  return [...new Set([...tracked, ...untracked].filter(Boolean))]
}

// Always-skipped names (transient/build outputs). Bare names match any segment,
// so a `node_modules/` anywhere in the tree is skipped.
const TREE_SKIP = [
  ".git",
  "node_modules",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".cache",
  ".tox",
  ".nox",
  ".venv",
  ".env",
  "venv",
  "mambaenv",
  "conda-meta",
]

/** Translate a glob (`*` = within a segment, `**` = across `/`, `?` = one char). */
function globToRegExp(pat: string): RegExp {
  let re = ""
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i]
    if (c === "*") {
      if (pat[i + 1] === "*") {
        re += ".*"
        i++
        if (pat[i + 1] === "/") i++ // `**/` already swallows the slash
      } else re += "[^/]*"
    } else if (c === "?") re += "[^/]"
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&")
  }
  return new RegExp("^" + re + "$")
}

/** True if `rel` (root-relative, `/`-separated) is under a skipped path. A pattern
 *  with no `/` matches any single segment; a pattern with `/` matches the path or
 *  any ancestor prefix (so a directory pattern skips its whole subtree). */
function isSkipped(rel: string, patterns: string[]): boolean {
  if (!patterns.length) return false
  const segs = rel.split("/").filter(Boolean)
  for (const raw of patterns) {
    let p = raw.replace(/^\.\//, "").replace(/\/+$/, "")
    if (p.endsWith("/**")) p = p.slice(0, -3).replace(/\/+$/, "")
    if (!p) continue
    const re = globToRegExp(p)
    if (p.includes("/")) {
      for (let i = 1; i <= segs.length; i++) if (re.test(segs.slice(0, i).join("/"))) return true
    } else {
      for (const s of segs) if (re.test(s)) return true
    }
  }
  return false
}

/** Working-tree hash when `root` is not a repo: relative paths + sizes + mtimes.
 *  Symlinked directories are not followed (avoids loops and walking out of tree).
 *  `treeSkip` patterns keep transient outputs (e.g. a log dir a run writes) out of
 *  the hash, so a run does not invalidate the tree it just proved. */
function fsTreeHash(root: string, stateDir: string, treeSkip: string[]): string {
  const h = createHash("sha256")
  const patterns = [...TREE_SKIP, stateDir.replace(/\/$/, ""), ...treeSkip]
  const walk = (dir: string, rel: string): void => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const e of entries) {
      const child = rel ? rel + "/" + e.name : e.name
      if (isSkipped(child, patterns)) continue
      if (e.isDirectory()) walk(join(dir, e.name), child)
      else if (e.isFile()) {
        try {
          const st = statSync(join(dir, e.name))
          h.update(child + "\0" + st.size + ":" + st.mtimeMs + "\0")
        } catch {}
      }
    }
  }
  walk(root, "")
  return h.digest("hex")
}

export function treeHash(root: string, opts: { paths?: string[]; stateDir?: string; treeSkip?: string[] } = {}): string {
  // No repo (we never `git init`): fall back to a filesystem walk, else the hash
  // would be constant and the test cache would serve stale passes forever.
  const treeSkip = opts.treeSkip ?? []
  if (!isGitRepo(root)) return fsTreeHash(root, opts.stateDir ?? ".research", treeSkip)
  const h = createHash("sha256")
  h.update(git(root, ["rev-parse", "HEAD"]).out)
  const scope = opts.paths && opts.paths.length ? ["--", ...opts.paths] : []
  const patterns = [...TREE_SKIP, opts.stateDir ?? ".research", ...treeSkip]
  const prefix = rootPrefix(root)
  const rel = (p: string) => (prefix && p.startsWith(prefix) ? p.slice(prefix.length) : p)
  // NUL-delimited so paths with spaces/quotes/unicode are exact. Drop records
  // whose path is skipped, so transient untracked outputs do not drift the hash.
  const status = git(root, ["status", "--porcelain", "--untracked-files=all", "-z", ...scope]).out
    .split("\0")
    .filter(Boolean)
    .filter((rec) => !isSkipped(rel(rec.slice(3)), patterns))
    .join("\0")
  h.update(status)
  h.update(git(root, ["diff", ...scope]).out) // unstaged (works even with an unborn HEAD)
  h.update(git(root, ["diff", "--cached", ...scope]).out) // staged
  // `git diff` ignores untracked files; hash their contents too, so editing a
  // brand-new (untracked) source file invalidates the test cache. A *directory* entry —
  // notably an in-project `git clone` (the task's own repo), whether untracked (`?? srw/`)
  // or a tracked gitlink (` M srw`) — is a single opaque record to git, so recurse into it
  // with `fsTreeHash`: otherwise edits inside the clone leave the hash unchanged and the
  // staleness / cache checks go blind.
  const seen = new Set<string>()
  for (const rec of status.split("\0")) {
    if (rec.length < 4) continue
    const f = rel(rec.slice(3)).replace(/\/$/, "")
    if (!f || seen.has(f)) continue
    seen.add(f)
    try {
      const full = join(root, f)
      const st = statSync(full)
      if (st.isDirectory()) {
        if (existsSync(join(full, ".git")) || rec.startsWith("?? ")) {
          h.update((rec.startsWith("?? ") ? "untracked:" : "nested:") + f)
          h.update(fsTreeHash(full, opts.stateDir ?? ".research", treeSkip))
        }
      } else if (rec.startsWith("?? ")) {
        h.update(f)
        if (st.size > 1_000_000) h.update(`${st.size}:${st.mtimeMs}`)
        else h.update(readFileSync(full))
      }
    } catch {}
  }
  return h.digest("hex")
}

/** Per-file digest map (path -> "size:mtime") of the working tree, respecting the
 *  same skips as `treeHash`. This is the basis for *containment* staleness: a run
 *  stays valid while none of the files it recorded have changed or vanished, so
 *  merely ADDING a file (e.g. a new test script) does not invalidate it. */
export function treeManifest(root: string, opts: { stateDir?: string; treeSkip?: string[] } = {}): Record<string, string> {
  const treeSkip = opts.treeSkip ?? []
  const patterns = [...TREE_SKIP, opts.stateDir ?? ".research", ...treeSkip]
  const out: Record<string, string> = {}
  // A *recursion-stack* realpath guard (descend/leave), not a global set: a directory
  // reachable by two paths (e.g. a real dir and a symlink to it) must emit keys under
  // BOTH prefixes — otherwise adding a symlink moves the keys and reads as stale — while
  // an ancestor cycle (a symlink to a parent) is still cut. That means a dir reachable by
  // K simple paths is walked K times, so its *listing* is memoized by realpath (else a
  // densely cross-linked tree re-spawns `git ls-files` per path and blows up).
  const stack = new Set<string>()
  const listCache = new Map<string, { name: string; dir: boolean; digest?: string }[]>()
  const real = (dir: string) => {
    try {
      return realpathSync(dir)
    } catch {
      return dir
    }
  }
  // Content hash for small files (so a same-size/same-mtime edit is caught); a
  // size:mtime stamp for large ones (cheap, and mtime is fine at that scale).
  const dig = (full: string) => {
    const st = statSync(full)
    if (st.size <= 65536) {
      try {
        return "c:" + createHash("sha1").update(readFileSync(full)).digest("hex").slice(0, 16)
      } catch {}
    }
    return `m:${st.size}:${st.mtimeMs}`
  }
  // List a directory's immediate entries (files with a digest, dirs as `dir`). In a repo
  // git lists tracked + untracked-but-not-ignored entries (so a gitignored env/ or
  // run-output dir stays out) and shows a nested repo/symlinked dir as one entry.
  const list = (dir: string): { name: string; dir: boolean; digest?: string }[] => {
    const rp = real(dir)
    const cached = listCache.get(rp)
    if (cached) return cached
    const entries: { name: string; dir: boolean; digest?: string }[] = []
    if (isGitRepo(dir)) {
      for (const raw of git(dir, ["ls-files", "-co", "--exclude-standard", "-z"]).out.split("\0").filter(Boolean)) {
        const name = raw.replace(/\/+$/, "") // git lists untracked dirs with a trailing "/"
        const full = join(dir, name)
        let st
        try {
          st = statSync(full)
        } catch {
          continue
        }
        if (st.isDirectory()) entries.push({ name, dir: true })
        else if (st.isFile()) entries.push({ name, dir: false, digest: dig(full) })
      }
    } else {
      let es
      try {
        es = readdirSync(dir, { withFileTypes: true })
      } catch {
        es = []
      }
      es.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      for (const e of es) {
        const full = join(dir, e.name)
        if (e.isDirectory()) entries.push({ name: e.name, dir: true })
        else if (e.isFile()) entries.push({ name: e.name, dir: false, digest: dig(full) })
      }
    }
    listCache.set(rp, entries)
    return entries
  }
  const walk = (dir: string, base: string) => {
    const rp = real(dir)
    if (stack.has(rp)) return
    stack.add(rp)
    for (const e of list(dir)) {
      const child = base ? base + "/" + e.name : e.name
      if (isSkipped(child, patterns)) continue
      if (e.dir) walk(join(dir, e.name), child)
      else out[child] = e.digest!
    }
    stack.delete(rp)
  }
  walk(root, "")
  return out
}

/** Is `rec` stale against the current tree? Containment: true when any file the
 *  record's `tree_files` manifest lists has changed or been removed. Additions are
 *  free. A record with no manifest falls back to the whole-tree hash (never fail-open). */
export function treeStale(rec: any, root: string, opts: { stateDir?: string; treeSkip?: string[] } = {}, cur?: Record<string, string>): boolean {
  const recorded = rec?.tree_files
  if (recorded && typeof recorded === "object") {
    const m = cur ?? treeManifest(root, opts)
    for (const k of Object.keys(recorded)) if (m[k] !== recorded[k]) return true
    return false
  }
  if (rec?.tree_hash) return rec.tree_hash !== treeHash(root, opts)
  return false
}
