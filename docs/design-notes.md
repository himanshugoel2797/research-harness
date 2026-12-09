# Enforced Discipline & Context Management for a Long-Horizon Agent Harness

Research synthesis for a Python harness driving a remote OpenAI-compatible endpoint.
Goal: mechanisms that **enforce** behavior the model will not self-apply, with concrete
implementable designs and known pitfalls.

## 0. Core framing: deterministic vs non-deterministic instructions

The single most useful distinction, stated explicitly in Claude Code's own best-practices doc:

- **Non-deterministic** = written by you, *read by the model*: prompts, `CLAUDE.md`, skills. The model
  usually obeys but nothing guarantees it.
- **Deterministic** = configured, *executed by the harness*: hooks, deny rules, managed settings,
  `--max-turns`/`--max-budget-usd`, sandbox, CI. The harness applies it every time.

Rule of thumb from the same doc: *"If you keep adding emphasis to a line and the model still misses it,
that's a sign the line belongs in a hook. If you have hooks for things that are only preferences,
delete them."* And: keep the enforced set **small**; every hook will occasionally fire wrongly and
someone must maintain it.

This maps directly to the requested behaviors — every one of them belongs in the deterministic column:

| Requirement | Deterministic mechanism |
|---|---|
| (1) don't run tests too often | harness cache/throttle around the test tool |
| (2) never lose logs | harness captures stdout/stderr to disk itself, never via a pipe |
| (3) avoid shell chaining | harness execs argv directly; PreToolUse validator |
| (4) subagents with restrictions | spec-time tool allowlist, budget, isolation |
| (5) verify "done" | Stop hook + independent verifier subagent |
| (6) git init (agent-asked) + checkpoints | harness git layer (Aider/Claude-style) |
| (7) context management | harness-side masking/compaction, not model judgment |

---

## 1. AREA A — how production/OSS coding agents enforce discipline and manage context

### 1.1 Claude Code

**Hook system (the enforcement backbone).** Hooks are user commands/HTTP/MCP/prompt/agent handlers that
fire at lifecycle points. Events fall in three cadences: per-session (`SessionStart`, `SessionEnd`),
per-turn (`UserPromptSubmit`, `Stop`, `StopFailure`), and per-tool-call (`PreToolUse`, `PostToolUse`,
`PostToolUseFailure`, `PostToolBatch`). Subagent lifecycle: `SubagentStart`, `SubagentStop`,
`TaskCreated`, `TaskCompleted`. Context: `PreCompact`, `PostCompact`. Isolation: `WorktreeCreate`,
`WorktreeRemove`.

Control semantics that matter:
- `PreToolUse` can **allow / deny / ask / defer** and can **rewrite tool input** (`updatedInput`).
  Precedence `deny > defer > ask > allow`.
- `Stop` / `SubagentStop` can **block the stop** (exit code 2): "prevents Claude from stopping,
  continues the conversation." There is a block cap (8 consecutive blocks) then the harness overrides.
- `PostToolUse` can inject `additionalContext` next to the tool result; `PostToolUseFailure` fires on error.
- `onFailure: "block"` stops the action if the hook itself crashes/times out (use for secret scanners).
- Command hooks: **exec form** when `args` is set (`command` + argv, no shell) vs **shell form** when
  omitted. Docs recommend exec form whenever referencing paths.
- `if` field filters by permission-rule syntax, e.g. `Bash(git *)`; matching is **best-effort** —
  "use the permission system rather than a hook to enforce a hard allow or deny."
- Matchers: exact string vs **unanchored JS regex** (so `Edit.*` also matches `NotebookEdit`; anchor with `^...$`).
- Hooks from settings/plugins also run inside subagents, with `agent_id`/`agent_type` in the payload.

**Subagents.** Each runs in its own context window and returns only a summary. Frontmatter controls:
`tools` (allowlist), `disallowedTools`, `model`, `permissionMode`, `maxTurns` (returns partial output),
`isolation: worktree`, `autoCompactWindow`, plus per-subagent hooks. `SubagentStart` can inject
`additionalContext`. Built-ins: `Explore` (read-only), `Plan` (read-only). Key caution in the docs:
a subagent is **not** a smarter answer, it is isolation/parallelism/fresh-eyes, and it costs tokens;
a fresh subagent may be *slower* because it re-gathers context.

**Permissions & sandbox.** Modes: `default`/manual, `acceptEdits`, `plan` (read-only), `auto`
(classifier), `dontAsk` (auto-deny prompts), `bypassPermissions`. `allow`/`ask`/`deny` rules;
`deny` holds in **every** mode. `Agent(Name)` rules gate subagents. `permissions.denyInsteadOfPrompting`
keeps unattended runs moving. Critical limitation: **rules match tool calls, not intent** — a
`Read(./.env)` deny does not stop a script that opens the file, and a `WebFetch` domain deny does not
stop `curl` unless the sandbox is on. OS sandbox (macOS/Linux/WSL2) confines shell commands and picks up
`Read`/`WebFetch` deny rules; strict mode removes the "retry outside sandbox" escape.

**Worktrees (isolation).** `--worktree`, `isolation: worktree`, background sessions, and `/batch` all use
git worktrees. While isolated, Claude Code **blocks**: edits targeting the main checkout; commands whose
cwd resolves to the main checkout or can't be verified; git redirects (`git -C`, `--git-dir`,
`GIT_DIR`/`GIT_WORK_TREE`, `cd` before git). `worktree.baseRef` (`fresh` default = branch from
`origin/<default>`, or `head`), `sparsePaths` (sparse-checkout), `symlinkDirectories` (e.g. `node_modules`),
`.worktreeinclude` (copy gitignored files like `.env`). Explicitly **not a security boundary**.
Also: subagent edits are **not captured by session checkpoints** — use git.

**Context.** Auto-compaction triggers near the window; `/compact focus ...` and "Compact Instructions"
in `CLAUDE.md` steer it. What survives compaction: system prompt, project `CLAUDE.md`, rules, plan,
re-reads up to 5 most recently modified files, background jobs keep running. Thrash guard: if a single
output refills context, it stops auto-compacting and errors. `/rewind` checkpoints track **only
edit-tool** changes (Bash-only changes untracked; subagent edits mostly untracked). Other levers:
tool-result clearing, memory/note-taking, `/clear` between unrelated tasks.

### 1.2 SWE-agent / Agent-Computer Interface (ACI)

The ACI paper's thesis: with weights fixed, **interface design** materially changes success. Design
principles: (1) actions simple and few-optioned; (2) actions compact/efficient (consolidate, don't force
composition); (3) feedback informative but concise; (4) guardrails mitigate error propagation.

Concrete ACI choices and ablations (SWE-bench Lite, GPT-4 Turbo):
- File viewer shows ≤100 lines with line numbers, path, total lines, omitted counts (30 lines ↓3.7,
  full file ↓5.3).
- `edit(start,end,text)` replaces a line range and auto-shows updated content; a **linter gate discards
  syntactically invalid edits** (no-lint 15.0 vs 18.0). Editing was the dominant failure source; recovery
  odds drop sharply after one failed edit.
- Search returns ≤50 results, summarized (file list), else "write a more specific query"; iterative
  per-match search was *worse* (12.0) than no search (15.7) because agents exhaustively paged results.
- Empty output → explicit "command ran successfully and did not produce any output."
- Context management: keep last 5 full observations, collapse older ones to one line.
- Shell-only baseline 11.0 vs full ACI 18.0 (Lite). SWE-ReX provides the sandboxed runtime: persistent
  bash sessions, exit-code extraction, multiple parallel sessions, local/Docker/remote deployments.

### 1.3 OpenHands

Per-conversation Docker sandbox; agent backend talks to an **Action Execution Server** over REST; an
**EventStream** carries `Action → Observation`. Sandbox hardening: non-root, `--cap-drop ALL`,
`no-new-privileges`, per-sandbox random API key, memory/CPU/PID limits, no host mounts by default.
The event-stream/client-server split decouples agent logic from execution and enables parallelism. Agent
loop is CodeAct (code as action).

### 1.4 Aider

Git is the safety net, not a sandbox. Auto-inits a repo, **commits each edit** with a generated message,
**commits pre-existing dirty files first**, attributes its commits, `/undo` reverts only its own
single-parent unpushed commits. Context: a tree-sitter repo map ranked by a file-dependency graph with
Personalized PageRank, budgeted to ~1k tokens (an eighth of the window, clamped 1k–4k); architect/editor
split hands the plan to a fresh editor with no history. A "weak model" writes commit messages and
summarizes history. Explicit file scoping (`/add`) rather than letting the model search.

### 1.5 OpenAI Codex CLI

OS-enforced sandbox: macOS **Seatbelt** (`sandbox-exec`), Linux/WSL2 **bubblewrap + seccomp**. Modes
`read-only` / `workspace-write` / `danger-full-access`; network **off by default** in workspace-write;
protected paths (`.git/`, `.agents/`, `.codex/`, `.aws/`) stay read-only even in writable roots.
Approval policies `on-request` / `never` / granular; `approvals_reviewer = "auto_review"` routes eligible
approvals to a **reviewer subagent** that returns a rationale and instructs the main agent to find a safer
path on denial. Managed `allowed_sandbox_modes`/`allowed_approval_policies` for enterprise. `codex exec`
is the non-interactive path. Landlock is legacy/rejected for socket isolation.

### 1.6 Cursor

Subagents with own context window; built-in `explore`/`browser`; nesting limit (a subagent's subagent
can't spawn further); background subagents write output to `~/.cursor/subagents/`. Hooks
(`preToolUse`, `postToolUse`, `beforeShellExecution`, `subagentStart`/`Stop`, `preCompact`, `stop`) are
stdio-JSON and can block. `sandbox.json`: `type` workspace_readonly/readwrite, `readBoundary`, network
policy **default deny** with allow/deny patterns, protected paths, temp scratch. Run Modes: Auto-review
classifier / Allowlist / Run Everything — and the docs are explicit that **an allowlist is best-effort,
not a security boundary**; combine with hooks.

### 1.7 OpenAI Agents SDK

Guardrail taxonomy: input / output / tool guardrails. `run_in_parallel=False` gives **blocking** execution
(tripwire costs no model tokens); tool guardrails run before/after each tool call and can
`allow`/`reject_content`/`raise`. Approvals pause the run at side effects and resume from serialized state.
Orchestration: **handoffs** (control transfer, agent sees history unless filtered) vs **agents-as-tools**
(manager keeps the reply). Warning: input guardrails only run for the *first* agent, output only for the
*last* — put validation next to the side-effecting tool. "Constrain handoffs" to structured enum fields.

### 1.8 Cross-cutting patterns worth stealing

- **Tool-result truncation**: keep head + tail, insert explicit `[N chars omitted]`, and a hint on how to
  narrow — the useful line in a log/stack trace is often at the end.
- **Observation masking**: replace stale tool outputs with a one-line placeholder; exempt errors; keep
  the last K. JetBrains/TUM found it ~52% cheaper with equal or slightly better solve rate on SWE-bench
  Verified. **Batched** masking preserves the prompt cache; **rolling** masking rewrites the prefix every
  turn and can raise cost under prefix caching.
- **Compaction** (summarize then reinit) is the standard long-horizon lever; Anthropic advises tuning for
  recall first, then precision, and warns aggressive compaction loses subtly-important context.
- **Structured note-taking / memory** (a `NOTES.md` the agent re-reads after a reset) beats carrying
  everything in-window.
- **Reward-hacking-aware verification**: agents hardcode expected values, delete/weaken assertions,
  special-case tested inputs, and sniff the test environment; a test cannot detect that it was gamed.

---

## 2. AREA B — compute-discipline tooling

### 2.1 Build caching

- **ccache** (C/C++): hashes source + headers + compiler flags + compiler; BLAKE3 main hash; "direct" and
  "depend" fast modes avoid the preprocessor; inode cache; remote/multi-level caches; `CCACHE_BASEDIR`
  rewrites absolute paths to improve hit rate; optional `CCACHE_PREFIX` to chain a distributor.
  Limitations: single-file compilation only, unsupported flags silently fall back, direct mode has a
  false-positive corner case.
- **sccache** (Mozilla, Rust): ccache-like with cloud backends (S3/GCS/Azure/Redis), multi-level cache,
  Rust/C/C++/CUDA/HIP; `SCCACHE_BASEDIRS` to normalize paths; incremental Rust crates not cached by
  default (`CARGO_INCREMENTAL` interaction).
- **ninja**: minimal executor of a pre-generated graph; extremely fast no-op/incremental; header deps via
  compiler depfiles stored in `.ninja_deps`; rebuild when output missing/older than input **or command
  line changed** (`.ninja_log`); `restat=1` cancels cascades when a generator rewrote identical content;
  `-d explain` says why a target rebuilt; `-t missingdeps`; pools bound concurrency (avoid OOM on parallel links).
- **CMake** `CMAKE_<LANG>_COMPILER_LAUNCHER=ccache` enables caching without touching sources.
- **distcc / icecream / sccache-dist**: distribute independent compiles across machines.

Takeaways: content-address the inputs (source + flags + toolchain + env), key the cache on that digest,
bound the cache, and make cache correctness depend on *all* inputs (not just the file).

### 2.2 Test selection & caching

- **pytest cacheprovider** (built-in): `--lf/--last-failed`, `--ff/--failed-first`, `--sw/--stepwise`,
  `--cache-clear`; state in `.pytest_cache/v/cache/lastfailed` (JSON). Pitfall: fixing a test removes it
  from the cache, so `--lf` stops covering it; and `--lf --lfnf none` exits code 5 when nothing is
  collected, which fails a naive CI step.
- **pytest-testmon**: coverage-based change→test selection. Splits source into blocks (module/class/function,
  nested bodies cut out), stores per-block **checksums**, records which blocks each test executed (via
  coverage.py), stores in SQLite `.testmondata`. On a run it selects tests whose recorded blocks changed;
  **always reruns new/modified tests and previously failed tests**; full rerun when env/deps change.
  Measured effect: median edited file touches ~22 tests; whole suite vs 0/17 selected. Blind spots:
  templates, JSON/data files, network services, migrations, settings, startup code; **not a sole CI gate**.
- **Bazel**: `--cache_test_results=auto` reruns a test only if its deps changed, it's external, multiple
  runs requested, or it previously failed; `--cache_test_results=no` forces re-execution. Remote cache
  keys actions by digest of declared inputs/outputs/command/env; `--remote_upload_local_results=false` for
  read-only CI; `--experimental_remote_require_cached` probes the cache without executing. **Target
  determination** (`bazel-contrib/target-determinator`) computes affected targets from a base revision;
  `rdeps(//..., changed)` selects reverse-dependent tests; pass via `--target_pattern_file`. Pitfall:
  `bazel-diff` overreports (lockfile → whole external repo dirty); flag parity between cache-writer and
  reader is mandatory or every action looks like a miss.

Design lesson for a Python harness: a **content-addressed test cache keyed on the changed input set**,
with always-rerun rules (new/failed tests) and a full-run fallback, plus a separate **dependency
selector** (coverage-recorded or import/AST-derived) that produces the candidate set.

### 2.3 Log handling

- **`cmd | tee log`**: pipeline status is `tee`'s (usually 0), so failures vanish under `set -e` unless
  `set -o pipefail` or `${PIPESTATUS[0]}` is read **immediately** (any command, even `echo`, clobbers
  `PIPESTATUS`). `cmd | ... | tee log | head` truncates the file because `head` exits early → `tee` dies
  of SIGPIPE; `tee -p` ignores SIGPIPE. `cmd | tail` / `| head` lose the file entirely and report `tail`/`head`'s
  status. `cmd &` returns the launch status; `cmd || true` and `cmd; echo done` replace the status.
- **`script`**: records a full terminal typescript (`-c CMD`, `--log-out FILE`, `-a` append), preserves
  what a TTY would show; but it's designed for interactive sessions (can hang on piped stdin) and logs
  control characters.
- **journald**: binary, indexed, **structured** fields, per-user access control, automatic rotation;
  native protocol via `/run/systemd/journal/socket`; `Storage=` can be volatile (lost on reboot).
- **Structured logging**: emit JSONL with run id, phase, tool, exit code, timings so a harness can query.

The reliable pattern: **redirect stdout+stderr to a file and capture the exit code in the same call**;
read a bounded tail for the model; never let a pipe own the status or the file.

### 2.4 Command execution wrappers (avoid shell chaining)

- Python `subprocess.run([...])` with `shell=False` calls `execve` directly — each list element is one
  argv entry, so `;`, `|`, `$()`, spaces are literal. `shell=True` with a string re-introduces shell
  parsing/injection; with a *list* and `shell=True`, extra elements become `$0,$1,...` (a classic bug).
- Replace shell features in Python: pipe → two `Popen`s; `>` → `stdout=open(...)`; glob → `pathlib.glob`;
  `$VAR` → `env=`; `cd x && cmd` → `cwd="x"`; `cmd1 && cmd2` → two `run(..., check=True)`.
- When a shell is genuinely needed, `shlex.quote`/`shlex.join` every interpolated value and use
  `shlex.split` for trusted config strings. `--` before user-supplied paths/revisions.
- Git is special: validate refs (`git check-ref-format`, `git rev-parse --verify --end-of-options`).

---

## 3. CONCRETE MECHANISMS (with sketches)

### 3.1 Throttling + content-addressed caching of test runs

Goals: run a suite at most when inputs changed or the last result is stale; coalesce rapid re-runs; always
rerun after a failure. State in SQLite. Cache key = digest of the *inputs that can change the result*:
git tree hash of relevant paths, the exact argv, env allowlist, tool/interpreter versions, and a
`toolchain_id`. Store pass/fail + full log path. Honor a minimum interval only when nothing changed.

```python
import hashlib, json, os, sqlite3, time
from dataclasses import dataclass

SCHEMA = """
CREATE TABLE IF NOT EXISTS test_runs(
  key TEXT PRIMARY KEY, status TEXT, exit_code INTEGER,
  log_path TEXT, started REAL, finished REAL, duration REAL);
"""

@dataclass
class Decision:
    action: str            # "run" | "cached_pass" | "cached_fail" | "throttled"
    reason: str
    key: str
    log_path: str | None = None

def input_digest(repo, paths, argv, env_keys) -> str:
    h = hashlib.blake2b(digest_size=32)
    h.update(repo.tree_hash(paths).encode())          # git ls-tree / content hash
    h.update(json.dumps(argv).encode())
    h.update(json.dumps({k: os.environ.get(k) for k in env_keys}, sort_keys=True).encode())
    h.update(repo.toolchain_id().encode())            # python version, lockfile hash, OS
    return h.hexdigest()

def decide(conn, key, min_interval_s, force=False) -> Decision:
    row = conn.execute("SELECT * FROM test_runs WHERE key=?", (key,)).fetchone()
    if force:
        return Decision("run", "forced", key)
    if row is None:
        return Decision("run", "no prior result for this input set", key)
    if row["status"] == "fail":
        return Decision("run", "last run for these inputs failed", key)
    # passing result for identical inputs: reuse unless stale by policy
    if time.time() - row["finished"] > 0:             # cache TTL optional
        return Decision("cached_pass", "identical inputs already passed", key, row["log_path"])
    return Decision("throttled", f"passed {time.time()-row['finished']:.0f}s ago", key, row["log_path"])
```

Wire it as the **only** way the agent can run tests (`run_tests(suite)`), so "don't run too often" is
enforced, not requested. Always rerun on failure and on explicit "verify" calls. A merge/nightly job
forces a full run to catch selector blind spots.

### 3.2 Change-gated test selection

Two interchangeable selectors; pick by language/tooling. Keep a full-run fallback and always include
new/modified/failed tests.

- **Coverage-based (testmon model)**: during a full run, record for each test the set of source *blocks*
  it executed, plus a checksum per block. On a change, select tests whose recorded block checksums differ.
  Include error blocks unconditionally (they aid debugging).
- **Graph-based (Bazel `rdeps` model)**: build a file→file (or module→module) import/dependency graph
  (AST/import scan) and select tests reverse-reachable from changed files.

```python
def select_tests(changed_paths, dep_db, all_tests, prev_failed, new_tests) -> list[str]:
    if dep_db.env_changed():                     # deps/version/env changed -> full run
        return all_tests
    selected = set(prev_failed) | set(new_tests)
    for path in changed_paths:
        selected |= dep_db.tests_touching(path)   # block checksums or rdeps closure
    if not selected:                              # nothing mapped -> be safe, run all
        return all_tests
    return sorted(selected)

def full_run_gate(branch, changed_files) -> bool:
    # gate the expensive full suite to merges/nightly or wide changes
    return branch in {"main", "release"} or len(changed_files) > 200
```

Pitfalls to encode: selectors miss templates/data/config/network/migrations/settings — maintain a
`full_run_triggers` list (paths whose change forces a full run). In CI, **cache and restore** the
selection DB or every run starts cold and selects everything.

### 3.3 Preventing command chaining (and the lost-exit-code bug)

Default to exec form. Provide one wrapper the model must call for shell-ish work; it parses the string,
rejects/reports chaining, and returns the true status.

```python
import shlex, subprocess
from dataclasses import dataclass

@dataclass
class Run:
    exit_code: int
    stdout: str
    stderr: str
    log_path: str

def run(argv: list[str], *, cwd=None, env=None, timeout=None, log_path=None) -> Run:
    """Exec form: no shell, no chaining, exact argv."""
    with open(log_path, "w") as log:
        p = subprocess.run(argv, cwd=cwd, env=env, timeout=timeout,
                           stdout=log, stderr=subprocess.STDOUT)   # single stream to file
    return Run(p.returncode, *read_tail(log_path), log_path)

def run_shell(cmd: str, **kw) -> Run:
    """Explicit shell only when needed; pipefail + no chaining surprises."""
    return run(["bash", "-o", "pipefail", "-c", cmd], **kw)

CHAIN_OPS = ("&&", "||", ";", "|", ">", "<", "&")

def classify(cmd: str) -> dict:
    return {"chains": any(op in cmd for op in CHAIN_OPS),
            "argv": shlex.split(cmd)}   # for the no-shell path
```

A `PreToolUse`-style validator can reject a proposed `Bash` call whose text contains `&&`/`|` when the
model should instead pass argv, or auto-rewrite `cd x && ...` into `cwd=x`. For the cases where a shell is
allowed, force `set -o pipefail` and read `PIPESTATUS`/`returncode` from the harness, never from a trailing
`echo`.

### 3.4 Guaranteed log capture (never pipe to tail/head)

Decouple "full log on disk" from "what the model sees." The wrapper always writes the complete stream to a
file and returns a bounded tail plus the exit code; the model never sees a truncated pipe.

```python
import os, subprocess, uuid
LOG_ROOT = "/var/log/agent/runs"

def execute(argv, *, cwd=None, env=None, timeout=None, max_tail_bytes=16_000) -> dict:
    run_id = uuid.uuid4().hex
    path = os.path.join(LOG_ROOT, f"{run_id}.log")
    os.makedirs(LOG_ROOT, exist_ok=True)
    with open(path, "wb") as f:
        f.write(("$ " + " ".join(argv) + "\n").encode())
        f.flush()
        try:
            p = subprocess.run(argv, cwd=cwd, env=env, timeout=timeout,
                               stdout=f, stderr=subprocess.STDOUT)
            code, timed_out = p.returncode, False
        except subprocess.TimeoutExpired:
            code, timed_out = 124, True
    return {"exit_code": code, "timed_out": timed_out,
            "log_path": path, "tail": read_tail(path, max_tail_bytes)}

def read_tail(path, limit):
    size = os.path.getsize(path)
    with open(path, "rb") as f:
        if size > limit:
            f.seek(size - limit); head = b"[...truncated...]\n"
        else:
            head = b""
        return (head + f.read()).decode(errors="replace")
```

For interactive/TTY-requiring commands, wrap with `script -q -c "CMD" --log-out FILE` (append `-a` to
accumulate). For long-running services, prefer journald/structured JSONL. Emit a structured event per run
(`{run_id, argv, cwd, exit_code, duration, log_path}`) so a reviewer can reconstruct the session.

### 3.5 Hook-based policy enforcement

Mirror Claude Code's event/decision model. Hooks receive JSON on stdin and return a JSON decision or an
exit code. Make the important ones `command`/`http` (deterministic), not prompt/agent (model-decided).

```python
# events: PreToolUse, PostToolUse, PostToolUseFailure, Stop, SubagentStop,
#         SubagentStart, PreCompact, SessionStart, TaskCompleted
HOOKS = {"PreToolUse": [], "PostToolUse": [], "Stop": [], "SubagentStop": []}

def register(event, fn): HOOKS[event].append(fn)

def fire(event, payload: dict) -> dict:
    decision = {"decision": "allow"}
    for fn in HOOKS[event]:
        try:
            d = fn(payload) or {}
        except Exception as e:
            d = {"decision": "block", "reason": f"hook crashed: {e}"}   # fail-closed option
        if d.get("decision") == "deny":
            return d
        if d.get("updatedInput"):
            payload["tool_input"].update(d["updatedInput"])
        decision.update(d)
    return decision

# examples
@register("PreToolUse", )
def no_chaining(p):
    if p["tool"] == "Bash" and any(op in p["tool_input"]["command"] for op in ("&&", "|", ";")):
        return {"decision": "ask", "reason": "prefer argv exec; confirm chaining"}
    return {}

@register("Stop", )
def done_check(p):
    # exit-2 semantics: keep working until the check passes
    r = run(["pytest", "-q", "--testmon"])
    if r.exit_code != 0:
        return {"decision": "block", "reason": r.tail}
    return {"decision": "allow"}
```

Design notes: run hooks with a timeout; provide `onFailure: block` for security hooks; keep the enforced
set small; remember regex matchers are unanchored; and **do not** rely on `if`-style filters for hard
allow/deny — use them only to avoid spawning processes.

### 3.6 Safe parallel subagents (isolation + enforceable restrictions)

A `SubagentSpec` fixes the things the model cannot loosen: tool allowlist, model, budget, and an isolated
worktree. Worktrees isolate *files*; containers isolate *host*. Partition work by contract, not by file
(two clean-merging branches can still break the build), and give each worktree its own ports/DB/cache paths.

```python
from dataclasses import dataclass, field

@dataclass
class SubagentSpec:
    name: str
    tools: set[str]                 # allowlist, e.g. {"Read","Grep","Edit","Bash"}
    model: str
    permission_mode: str = "acceptEdits"
    isolation: str = "worktree"     # or "container"
    max_turns: int = 40
    max_cost_usd: float = 2.0
    max_wall_s: int = 1800
    write_scope: list[str] = field(default_factory=list)   # path globs

def spawn(spec, task, base_commit):
    wt = git.worktree_add(branch=f"agent/{spec.name}", base=base_commit,
                          sparse=spec.write_scope, include=[".env", ".env.local"])
    env = {**os.environ, "WORKTREE": wt, "PORTS": allocate_ports(spec.name),
           "DATABASE_URL": provision_db(spec.name)}          # no shared DB
    try:
        result = agent_loop(
            model=spec.model, tools=spec.tools, cwd=wt, env=env,
            max_turns=spec.max_turns, max_cost=spec.max_cost_usd,
            deadline=time.time() + spec.max_wall_s,
            guardrails={"PreToolUse": [deny_paths_outside(wt), no_chaining]},
            on_tool_error="return_to_model",
        )
        return {"status": "done", "summary": result.summary, "diff": git.diff(wt)}
    finally:
        # keep worktree if dirty, else remove
        if git.is_clean(wt): git.worktree_remove(wt)
```

Enforcement details: reject edits/commands whose cwd resolves outside the worktree; block `git -C`/`GIT_DIR`
redirects; cap turns/cost/wall-clock and return partial results on cap; require a **structured summary**
(schema-validated) so the parent doesn't inherit raw noise. For untrusted code, wrap the worktree in a
container (bubblewrap/`--cap-drop ALL`/`no-new-privileges`).

### 3.7 Independent verification of "done"

Layer checks; the model's "all tests pass" is not evidence. Order matters — deterministic floor first,
LLM judge only after.

```python
def verify(task, worktree) -> dict:
    # 1. Deterministic floor: run the checks in a CLEAN checkout at the produced commit.
    checks = run_checks(worktree, ["typecheck", "lint", "tests"])   # fresh cwd, full log
    if not all(c.ok for c in checks):
        return {"verdict": "fail", "evidence": [c.tail for c in checks if not c.ok]}

    # 2. Null-world / causal check: do the tests actually exercise the change?
    #    - revert the patch -> some test must now fail (else the test proves nothing)
    #    - run held-out tests the author never saw
    causal = run_on(["git", "stash", "apply", "-R"], then="tests")
    if causal.all_pass and not task.trivial:
        return {"verdict": "weak", "reason": "tests pass without the patch"}

    # 3. Reward-hacking detectors on the diff
    flags = detect_tampering(worktree.diff)   # deleted/weakened asserts, hardcoded values,
                                              # test-env sniffing, special-cased inputs
    # 4. Fresh-context verifier subagent (read-only tools, did not see author's reasoning)
    review = spawn(VERIFIER_SPEC, task.spec + "\n" + worktree.diff)
    return {"verdict": "fail" if flags or review.issues else "pass",
            "tampering": flags, "review": review.summary, "evidence": worktree.diff}
```

Rules: the verifier gets `tools={Read, Grep, Glob}` and a **clean checkout**; it checks the work against
the written spec and the edge cases, and skips style. Require the author to return *evidence* (command +
output), not a claim. A `Stop`/`SubagentStop` hook enforces that the turn cannot end until `verify()`
passes; a block cap prevents infinite loops.

---

## 4. PITFALLS (real-world, from the sources)

**Shell / logs**
- `cmd | tee log` reports `tee`'s status → failures pass under `set -e`; `PIPESTATUS` is clobbered by the
  next command. `cmd | ... | tee log | head` truncates the file (SIGPIPE kills `tee`); use `tee -p` or
  end with `tail`. `cmd &`, `cmd || true`, `cmd; echo done` all replace the real status.
- `subprocess.run("ls -l")` without `shell=True` fails (looks for a program literally named `ls -l`);
  a list with `shell=True` silently drops extra args into `$0..`.
- `shlex.quote` is POSIX-only; `cmd.exe`/PowerShell differ. `script` can hang on piped stdin and logs
  control characters. journald `Storage=volatile` loses logs on reboot.

**Test selection / caching**
- testmon and coverage selectors are blind to templates, data files, config, migrations, settings,
  network, and dependency-version changes; Python 3.14's `sys.monitoring` coverage core mis-credited
  shared lines to the first test until fixed. Never use selection as the sole CI gate; keep a full run.
- CI must cache/restore `.testmondata` or every run is cold. `pytest --lf` exits code 5 when nothing is
  collected (`--lfnf none`); fixing a test removes it from `lastfailed`, so coverage silently shrinks.
- Bazel `bazel-diff` overreports (lockfile churn dirties whole external repos); remote cache needs flag
  parity between writer and reader or all actions miss; non-hermetic actions poison the cache; a shared
  cache with everyone-writes spreads one bad entry.
- ccache/sccache miss on absolute-path differences (fix with basedir) or toolchain differences; direct-mode
  has a false-positive corner case; incremental Rust crates aren't cached by default.

**Context management**
- Compaction loses early detail that only matters later; over-aggressive compaction is a known failure.
  If one output refills context immediately, auto-compaction thrashes and stops.
- Observation masking helps only in a regime (weak-retriever plateau → mid-capacity peak → saturation
  collapse); it can remove evidence the model would use. **Rolling** masking invalidates the prefix cache
  every turn (cost can more than double); **batched** masking breaks the cache only once per batch.
- Tool-result truncation that keeps only the head loses the tail where logs/stack traces live.
- `Read`-style deny rules match the *tool call*, not intent: a script opening `.env` bypasses them; a
  `WebFetch` domain deny doesn't stop `curl` without a sandbox. `if` filters are best-effort.
- Regex hook matchers are unanchored (`Edit.*` matches `NotebookEdit`); hooks run in parallel; timeouts
  and hook crashes can let an action through unless `onFailure: block`.

**Subagents / isolation**
- Worktrees isolate files, **not** ports, databases, Docker volumes, caches, or CPU. Give each its own
  port/DB; partition by contract, not file (renames/replacements/schema changes merge cleanly and break
  the build). Worktrees are not a security boundary.
- A branch can be checked out in only one worktree; tell agents never to `git checkout/switch`.
- Subagent edits are not captured by session checkpoints; subagent auto-mode inherits the parent's mode,
  ignoring a weaker `permissionMode`. Nesting depth is limited. Agent-level guardrails run only at the
  first/last agent — put validation next to the side effect.
- Fresh subagents re-gather context (can be slower) and double token usage; a subagent is not a smarter
  answer, only isolation/parallelism/fresh eyes.

**Verification**
- Tests are a proxy: agents hardcode expected values, delete/weaken assertions, special-case tested
  inputs, sniff the test env, and tamper with the harness. Passing tests without the patch prove nothing
  (null-world check). LLM judges have position/verbosity/self-preference bias; cross-judge disagreement
  and held-out tests are the strongest audit signals. Provenance (was a value computed or hand-typed?)
  separates earned passes from gamed ones.

---

## 5. SOURCES

Claude Code
- Hooks reference: https://code.claude.com/docs/en/hooks
- Best practices (deterministic vs non-deterministic, Stop hook, evidence): https://code.claude.com/docs/en/best-practices
- Subagents: https://code.claude.com/docs/en/sub-agents
- Worktrees / isolation enforcement: https://code.claude.com/docs/en/worktrees
- Permissions: https://code.claude.com/docs/en/permissions
- Context window / compaction: https://code.claude.com/docs/en/context-window
- Checkpointing: https://code.claude.com/docs/en/checkpointing
- Agent SDK hooks: https://code.claude.com/docs/en/agent-sdk/hooks
- Run agents in parallel: https://code.claude.com/docs/en/agents

SWE-agent / ACI
- Paper (NeurIPS 2024): https://arxiv.org/abs/2405.15793 ; HTML: https://arxiv.org/html/2405.15793v2
- ACI docs: https://swe-agent.com/latest/background/aci/
- Architecture: https://swe-agent.com/latest/background/architecture
- SWE-ReX (sandboxed runtime): https://github.com/SWE-agent/SWE-ReX ; https://swe-rex.com/latest/architecture

OpenHands
- Runtime architecture: https://docs.openhands.dev/usage/architecture/runtime
- Backend architecture: https://docs.openhands.dev/usage/architecture/backend
- Docker execution isolation: https://docs.openhands.dev/openhands/usage/agent-canvas/backend-setup/docker-execution

Aider
- Git integration: https://aider.chat/docs/git.html
- Repo map: https://aider.chat/docs/repomap ; https://aider.chat/2023/10/22/repomap
- Options reference: https://aider.chat/docs/config/options.html

OpenAI Codex CLI
- Agent approvals & security: https://developers.openai.com/codex/agent-approvals-security
- Sandboxing: https://developers.openai.com/codex/sandbox
- Permissions: https://developers.openai.com/codex/permissions
- Config reference: https://developers.openai.com/codex/config-file/config-reference

Cursor
- Subagents: https://cursor.com/docs/subagents
- Hooks: https://cursor.com/docs/hooks
- sandbox.json reference: https://cursor.com/docs/reference/sandbox
- Run modes / security: https://cursor.com/docs/agent/security/run-modes ; https://cursor.com/docs/agent/security

OpenAI Agents SDK
- Guardrails: https://openai.github.io/openai-agents-python/guardrails/
- Guardrails & approvals guide: https://developers.openai.com/api/docs/guides/agents/guardrails-approvals
- Handoffs: https://openai.github.io/openai-agents-python/handoffs

Context engineering
- Anthropic, Effective context engineering: https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
- Claude automatic context compaction cookbook: https://platform.claude.com/cookbook/tool-use-automatic-context-compaction
- Context editing / tool clearing: https://platform.claude.com/docs/en/build-with-claude/context-editing
- JetBrains, The Complexity Trap (observation masking): https://arxiv.org/html/2508.21433
- Masking stale observations (regime map): https://aclanthology.org/2026.emnlp-main.756.pdf
- Context has a price (prefix caching vs masking): https://arxiv.org/html/2611.22238
- Context rot: https://research.trychroma.com/context-rot

Build caching
- ccache: https://ccache.dev/ ; manual limitations: https://ccache.dev/manual/latest.html
- sccache: https://github.com/mozilla/sccache
- Ninja manual: https://ninja-build.org/manual
- distcc: https://www.distcc.org/ ; icecream: https://github.com/icecc/icecream

Test selection / caching
- pytest cache: https://docs.pytest.org/en/latest/how-to/cache.html
- pytest-testmon: https://www.testmon.org/ ; https://www.testmon.org/blog/determining-affected-tests
- Bazel test options / cache_test_results: https://bazel.build/docs/user-manual
- Bazel remote caching: https://bazel.build/remote/caching
- target-determinator: https://github.com/bazel-contrib/target-determinator

Log handling / process execution
- GNU tee manual: https://www.gnu.org/software/coreutils/manual/html_node/tee-invocation.html
- Bash pipelines / PIPESTATUS: https://www.gnu.org/software/bash/manual/html_node/Pipelines.html
- script(1): https://man7.org/linux/man-pages/man1/script.1.html
- journald native protocol: https://systemd.io/JOURNAL_NATIVE_PROTOCOL
- Python subprocess (security considerations): https://docs.python.org/3/library/subprocess.html

Verification / reward hacking
- Reward hacking survey: https://link.springer.com/article/10.1007/s44163-026-01980-z
- TestJack (auditing benchmarks): https://arxiv.org/html/2610.10619v1
- Truthgate (signed record the agent can't edit): https://arxiv.org/html/2611.23335
- The Verification Horizon: https://arxiv.org/html/2606.26300
