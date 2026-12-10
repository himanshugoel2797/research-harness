// Write-scope predicate: which paths may a restricted agent edit?
//
// General by default — no assumed directory layout. A restricted agent may edit
// anywhere inside the project root, plus the OS temp dir. When `write_roots` is
// non-empty it *restricts* in-root writes to those roots (a `.` entry means
// root-level files), and may add absolute external trees.

import { realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"

/** Canonical absolute path, resolving symlinks component by component so `..` is
 *  applied to the *real* preceding component (Bun's `realpathSync` folds `..`
 *  lexically against a symlink name; do not depend on that). */
function realpathLongest(abs: string): string {
  const realpath = (realpathSync as any).native ?? realpathSync
  const parts = abs.split(sep).filter((p) => p !== "")
  let cur = isAbsolute(abs) ? sep : "."
  for (const part of parts) {
    if (part === ".") continue
    if (part === "..") {
      cur = dirname(cur)
      continue
    }
    try {
      cur = realpath(join(cur, part))
    } catch {
      cur = join(cur, part)
    }
  }
  return cur
}

/** True when `child` is `parent` or lies under it (both canonical/absolute). */
function isUnder(parent: string, child: string): boolean {
  const r = relative(parent, child)
  return r === "" || (r !== ".." && !r.startsWith(".." + sep) && !isAbsolute(r))
}

const norm = (r: string) => {
  const s = r.replace(/^\.\//, "").replace(/\/+$/, "")
  return s === "" ? "." : s
}

/**
 * True when `p` is an acceptable edit target for a restricted agent:
 * - any path inside the project root (any depth) — restricted to `write_roots`
 *   when non-empty (relative entries are in-root prefixes; `.` allows root files);
 * - outside the project: the OS temp dir or an absolute `write_roots` entry.
 *
 * The harness state dir is **excluded** (harness-owned). An empty path is allowed.
 */
export function isWithinWriteRoots(
  root: string,
  writeRoots: string[],
  stateDir: string,
  p: string,
): boolean {
  if (!p) return true
  const R = realpathLongest(root)
  const abs = realpathLongest(isAbsolute(p) ? p : root + sep + p)

  const stateAbs = realpathLongest(isAbsolute(stateDir) ? stateDir : root + sep + stateDir)
  if (isUnder(stateAbs, abs)) return false // harness-owned

  const rel = relative(R, abs)
  const insideRoot = rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel))
  if (insideRoot) {
    if (writeRoots.length === 0) return true
    // Relative entries are in-root prefixes; absolute entries under the root are
    // folded to their relative form (external ones handled below).
    const relRoots = writeRoots
      .map((r) => {
        if (!isAbsolute(r)) return norm(r)
        const rr = relative(R, realpathLongest(r))
        return rr === ".." || rr.startsWith(".." + sep) ? null : norm(rr)
      })
      .filter((r): r is string => r !== null)
    if (rel === "") return true
    if (rel.split(sep).length === 1) return relRoots.includes(".") || relRoots.includes(rel) // root-level file, or the root itself
    if (relRoots.length === 0) return false // only external roots -> no in-root
    return relRoots.some((r) => {
      if (r === ".") return true // the whole root
      if (rel === r || rel.startsWith(r + sep)) return true
      // A single-segment root (e.g. "tests") matches that segment anywhere, so it
      // works for a subdir task like `topk-redo/tests/`.
      return !r.includes(sep) && rel.split(sep).includes(r)
    })
  }

  if (isUnder(realpathLongest(tmpdir()), abs)) return true
  for (const r of writeRoots) {
    if (isAbsolute(r) && isUnder(realpathLongest(r), abs)) return true
  }
  return false
}

/** Human-readable reason a path was rejected, for the deny message. */
export function writeScopeHint(writeRoots: string[]): string {
  const rel = writeRoots.filter((r) => !isAbsolute(r)).map(norm)
  const abs = writeRoots.filter(isAbsolute)
  const scoped = rel.length ? `paths under ${rel.join("/, ")}/` : writeRoots.length ? "no in-project path" : "any path under the project"
  const extra = abs.length ? `, or ${abs.join(", ")}` : ""
  return `allowed: ${scoped} (state dir excluded), or the temp dir${extra}`
}
