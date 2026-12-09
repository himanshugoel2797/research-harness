// Process execution with guaranteed full-log capture. argv only; never a pipe.

import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs"
import { join } from "node:path"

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
  opts: { cwd: string; env?: Record<string, string | undefined>; timeoutMs?: number; logDir: string; measure?: boolean },
): Promise<ExecResult> {
  mkdirSync(opts.logDir, { recursive: true })
  const logPath = join(opts.logDir, crypto.randomUUID().replace(/-/g, "").slice(0, 16) + ".log")
  const start = Date.now()
  const timeBin = "/usr/bin/time"
  const wrap = opts.measure === true && existsSync(timeBin)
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
  if (opts.head) text = headLines(text, opts.head)
  else if (opts.tail) text = tailLines(text, opts.tail)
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

/** Initialise a git repo (and a small, common .gitignore) if the project has none. */
export function ensureGitRepo(root: string, stateDir: string): void {
  if (git(root, ["rev-parse", "--git-dir"]).code !== 0) {
    git(root, ["init", "-q"])
    const ignore = join(root, ".gitignore")
    if (!existsSync(ignore)) {
      writeFileSync(
        ignore,
        [stateDir + "/", "__pycache__/", "*.py[cod]", ".pytest_cache/", ".env/", ".venv/", ""].join("\n"),
      )
    }
  }
  ensureIgnored(root, stateDir)
}

/** Make sure the harness state dir is git-ignored (else logs pollute the cache key). */
function ensureIgnored(root: string, stateDir: string): void {
  const ignore = join(root, ".gitignore")
  const line = stateDir.replace(/\/$/, "") + "/"
  let text = ""
  try {
    text = existsSync(ignore) ? readFileSync(ignore, "utf8") : ""
  } catch {}
  const present = text.split(/\r?\n/).some((l) => l.trim() === line || l.trim() === stateDir)
  if (present) return
  const sep = text && !text.endsWith("\n") ? "\n" : ""
  try {
    writeFileSync(ignore, text + sep + line + "\n")
  } catch {}
}

const GIT_ID = ["-c", "user.email=harness@local", "-c", "user.name=research-harness"]

/** Commit with a guaranteed identity (independent of ambient git config). */
export function gitCommit(root: string, message: string): { code: number; out: string } {
  git(root, ["add", "-A"])
  return git(root, [...GIT_ID, "commit", "-m", message])
}

/** Ensure a repo + identity exist, so agent commits and diffs work. */
export function ensureGitIdentity(root: string, stateDir: string): void {
  ensureGitRepo(root, stateDir)
  if (git(root, ["config", "user.email"]).out.trim()) return
  git(root, ["config", "user.email", "harness@local"])
  git(root, ["config", "user.name", "research-harness"])
}

export function treeHash(root: string, paths?: string[]): string {
  const h = createHash("sha256")
  h.update(git(root, ["rev-parse", "HEAD"]).out)
  // NUL-delimited so paths with spaces/quotes/unicode are exact.
  const statusArgs = ["status", "--porcelain", "--untracked-files=all", "-z"]
  const diffArgs = ["diff", "HEAD"]
  if (paths && paths.length) {
    statusArgs.push("--", ...paths)
    diffArgs.push("--", ...paths)
  }
  const status = git(root, statusArgs).out
  h.update(status)
  h.update(git(root, diffArgs).out)
  // `git diff HEAD` ignores untracked files; hash their contents too, so editing a
  // brand-new (untracked) source file invalidates the test cache.
  for (const rec of status.split("\0")) {
    if (!rec.startsWith("?? ")) continue
    const f = rec.slice(3)
    try {
      h.update(f)
      h.update(readFileSync(join(root, f)))
    } catch {}
  }
  return h.digest("hex")
}
