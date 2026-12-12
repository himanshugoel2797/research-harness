# Research Harness

> A plugin for OpenCode — a terminal AI coding agent — that makes it show its work:
> instead of trusting the model's word, it drives the agent through a **spec** (a
> written plan), an independent automated check (an **oracle**), and a separate
> non-editing **verifier** that signs off — with **hooks** (callbacks) that keep the
> order. Installs once, globally. The core is general; the examples and the optional
> SRW pack are physics-flavored.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
![OpenCode v2.3+](https://img.shields.io/badge/opencode-v2.3-blue)
[![ci](https://github.com/himanshugoel2797/research-harness/actions/workflows/ci.yml/badge.svg)](.github/workflows/ci.yml)

## Concepts

**OpenCode** ([opencode.ai](https://opencode.ai)) is an AI coding agent (a terminal
CLI and TUI) — install it separately. A **plugin** is a module it loads to add
agents, tools, and hooks. You pick a **primary agent** per session (a conversation);
it can spawn **subagents** (child agents), load **skills** (process docs), and call
**tools** (`shell`, `edit`, `write`). `build`/`plan` are OpenCode's built-in primary
agents. OpenCode asks permission before some actions (`ask` = prompt, or
`allow`/`deny`); this plugin registers **hooks** (runtime callbacks).

**This plugin** adds a `research` agent, the subagents (see Agents), skills, and the
`run` tool + gates; it injects `pipefail` into shells (so `a | b` fails if `a` does).

Terms used below: **the harness** = the plugin at runtime (its tools, hooks, gates,
state); **gate** = a hook that blocks or nudges an action (e.g. no code before a
spec); **falsify** = attack a result to try to break it; **frame** = the front half
of research — literature, gap, hypothesis + falsification criterion, reproduced
baseline, decomposition — recorded before any spec; **spec** = a written contract (goal, interfaces,
definition of done); **fixture** = the concrete inputs a check runs on;
**reference** = the trusted computation the check compares against; **oracle** = the machine-checkable check (testing sense: the reference comparison
**plus property checks** — a bound, an invariance, an error that tracks truth);
**negative control** = a run that must fail (proving the oracle is discriminating);
**cross-check** = a second, independent method confirming a result; **verdict** =
the verifier's structured PASS/FAIL; **provenance** = the append-only run log;
**SRW** = Synchrotron Radiation Workshop, a physics library; **pack** = an optional
bundle of skills (the SRW one); **style anchor** = an existing file to mirror for
style; **withheld reference** = a reference the agent is *asked* not to open until it
passes, so it derives independently (a request, not enforced).

**Roles** (subagents the agent delegates to): `architect` (writes the spec),
`checker` (builds the oracle), `implementer` (writes the code), `critic` (attacks
it), `verifier` (judges), `scout` (literature), `recon` (maps the problem and the
reproduction command), `drafter` (write-up).

**Read this to use the plugin**; the design lives in `ARCHITECTURE.md`, and the
Repository layout / Extending sections are for maintainers.

## Why

LLM agents ignore discipline that is only written in a prompt. This plugin moves
that discipline into the harness — hooks, tools, and gates you cannot rely on the
model to apply (config keys are under Configuration). It's a strong default, not a
sandbox (see Honest scope):

- **Test runs are throttled and cached** by input hash — no wasteful re-runs.
- **Logs are never lost** — full stdout/stderr to disk; the model sees a trimmed tail.
- **`run` takes one program + args** (no shell string) — real exit codes.
- **A compound `shell` command** (`a && b`, `a | b`) is checked by `compound_shell`
  (default `ask`); but `auto_approve` answers the prompt by default, so it runs —
  set `auto_approve: false` to be prompted.
- **Subagents are allowlisted and budgeted** (the per-role write split is opt-in —
  see Agents), and a **verifier that cannot edit** decides "done".
- **Git is opt-in** (the `research` agent only): the harness never `git init`s on
  its own — the agent checks and asks you first (so running from `$HOME` doesn't
  repo-ify your whole home dir). In an existing repo it adds a local identity
  (`research-harness <harness@local>`) and git-excludes the state dir — so runs are
  attributable and diffable.
- **Provenance records** for every `run`/`run_tests` (command, cwd, exit code,
  duration, log path, a hash of the tracked tree; `shell` records command + agent).
  So runs are attributable, diffable, and reproducible.

## How it works

The plugin is **global** — one install in your user config serves every project — and adds a **`research` agent**
(selectable like `build`/`plan`), restricted subagents, skills, and enforcement
tools/hooks. The harness tools are research-only and `build`/`plan` are otherwise
untouched.

The agent runs one loop: **refine** (restate the task → ask you → literature → gap →
map the problem (`recon`) → predict the baseline → reproduce it → decompose → critique
the framing → confirm the
target) → spec + oracle → **check in** → implement → falsify → verify → write up. There
are **no slash-commands** to learn (OpenCode's `/` commands): you switch to the agent
and describe the task; it delegates to subagents.

**The front half is gated.** No `frame` until the agent has restated the task in a
`brief` and **every question it asked you has an answer** (an open question blocks the
frame); no spec until a `critic` has attacked the framing and **you confirm the target**.
Then no spec or code until the agent has read the literature
(`scout`, which records a `lit` note), mapped the problem (`recon`, which names the
reproduction command), found the gap, **predicted and then reproduced the baseline**,
stated a falsifiable hypothesis, and decomposed the task into milestones —
`record`ed as a `frame` that must carry those fields, with a `lit` note (with
`sources`), a `recon` map whose `repro_cmd` is `baseline.cmd`, a **pre-run
`expectation`** predicting `baseline.result`, a **successful** captured `run` whose argv matches `baseline.cmd` and whose
log reports that number (numeric `baseline.result`), and a replicated **`baseline`
record** (≥2 seeds) whose mean equals it — all predating the frame. And no
implementation until you confirm the plan. A **refuted** (sound) verdict spends the
frame (the agent re-frames with a new hypothesis); an **undetermined** one means
replicate (more seeds) on the same hypothesis, up to a budget; and a PASS needs a
fresh oracle with **≥`min_seeds` distinct seeds (default 3),
a numeric result and a distinct produced run log per seed**, with the effect beating
the **combined** candidate+baseline spread in the stated direction (or reproducing
within tolerance). The verdict is **claim-aware and evidence-bound**: a
PASS needs a fresh oracle on the *current tree*, its own log, and a negative control
that actually failed; `supported`/`refuted`/`reproduced`/`undetermined` are forced
from the evidence against the noise. That is what stops the agent from reading the
code, guessing an interpretation, and building on it.

**The one thing to get right: the oracle** — and the `implementer` must not have
written it. It compares against an external reference (an existing implementation,
a real tool, an analytic limit) and adds property checks; without one you're just
grading the agent's homework. And it must be *discriminating*: a PASS cites an
oracle log **and** a **negative control** — a run where it fails on a wrong or
unchanged solution (a PASS without both is rejected).

The oracle has two parts — a reference comparison and property checks:

- **correctness** — reproduce the trusted reference within tolerance.
- **the changed property** — the resource the work was meant to cut (memory, cost)
  is never materialized, or the intended improvement is otherwise measured.
- **error bars** — any reported error tracks the true error (the bar is honest).
- **bias** — a randomized method must converge to truth under repetition and buy
  accuracy at equal cost.

`architect` writes the spec; `implementer` derives the method from it; `checker`
builds the oracle; `critic` falsifies and demands an independent cross-check;
`verifier` judges. (Roles are a convention, not enforced — see Agents.)

### Side effects

One thing reaches outside `research`: it adds `pipefail` to every shell — including
`build`/`plan`. Git is opt-in (the agent asks before `git init`; in an existing repo
it only adds a local identity and a state-dir exclude).

## Requirements

- **OpenCode v2** (v2.3 or newer — the plugin API it targets).
- **Bun** (the JS runtime OpenCode runs on) — only to run the harness's *own* tests
  (`bun test plugin`); not needed to use the plugin.
- A project-local interpreter is auto-detected (`.env/bin/python`, `.venv/bin/python`,
  `venv/bin/python`, and `Scripts/` variants); otherwise `python3`. The test
  command is auto-detected per ecosystem (pytest / `npm test` / `cargo test` /
  `go test`). For SRW work, a Python environment with the `srwpy` package and `pytest`.

## Install

Clone `https://github.com/himanshugoel2797/research-harness` anywhere (e.g.
`~/src/research-harness`), then add its `plugin/` directory to the `plugins` list
in your OpenCode config — `~/.config/opencode/opencode.jsonc` (Linux/macOS;
`%APPDATA%\opencode\opencode.jsonc` on Windows):

```jsonc
{ "plugins": [ { "package": "/path/to/research-harness/plugin" } ] }
```

Here `plugins` is OpenCode's plugin list and `package` is the entry's path field (a
bare path string works instead of the object; use the object to pass options). The
`opencode plugin add` CLI installs npm/Git *packages* — it doesn't take a local
path. Restart, and the **`research`** agent appears in the agent picker; select it —
or run headless with `opencode run --agent research`.

## How to use it

Switch to the **`research` agent**, then describe the task. It reconnoitres first —
scoped to the project: it reads the code and examples *inside it*, and only reads
outside deliberately (a sibling folder with a prior attempt at the same task leaks
the method). For an open-ended task ("improve X") it asks a
few scope questions — answer them. (In non-interactive mode — `opencode run` — the
questions are auto-cancelled and it states its assumptions instead.) Then it runs
the loop and delegates to subagents.

Subagents run as **visible child sessions** (nested agent runs) and report back. The
`verifier` cannot edit files (no `edit` tool) but *can* `run`/`run_tests`: it
re-runs the oracle itself, records a `verdict`, and ends with `VERDICT: PASS/FAIL`.
Only a recorded PASS — or a *sound* refutation (a `refuted` verdict with `pass: true`) — is
the completion signal (a gate nudges a session that goes
idle without one).

*(The "small task" prompt below runs against the real sample in `examples/quad` —
`cd` there and run the agent. The SRW prompt is a second, illustrative task.)*

### Example — a small task

```
> Add roots(a,b,c) in scripts/quad.py returning the two real roots.
  Follow the pattern in scripts/fib.py.
```

Same loop, inside `examples/quad/`: a spec with a style anchor (`scripts/fib.py`);
`checker` writes the oracle (`pytest tests/test_quad.py`); `implementer` implements;
`verifier` ends `VERDICT: PASS`. *(The sample is three files: `scripts/fib.py` the
anchor, `scripts/quad.py` the target, `tests/test_quad.py` the oracle.)*

### Example — an open-ended research task

*(An optimization task: cut X's memory or cost without changing its output, checked
against X's own output. Here X is an SRW (physics library) function — `srwl_wfr_cmd`
and `srwl_bl` are just SRW functions; `CSD` = cross-spectral density.)*

```
> Make SRW's coherent mode decomposition (CMD) work on much larger meshes. Today
  srwl_wfr_cmd is handed a dense N×N CSD, so memory is O(N²); cut that down hard,
  without changing its behaviour or public interface. Ground the fixture with
  SRW's own machinery (the CMD example, srwl_bl) — don't hand-roll it.
  Reference = SRW's dense CMD on the same CSD. Validate numerically.
  Stay in this directory — don't read prior work elsewhere. Don't open the
  reference module until it passes.
```

*(Those last lines are advice to the agent — reads aren't confined, so they're
advisory. "Stay in this directory" matters when a sibling folder holds an earlier
attempt at the same task: reading it leaks the method.)*

### Example — use one subagent

```
> Use the scout subagent to survey the prior art and cite sources.
> Use the critic subagent to attack this claim: "<claim>".
> Use the drafter subagent to write docs/writeup.md from the recorded runs.
```

### Steering

- Watch each child session; reply to steer, or interrupt it.
- Say *"stop until the verifier returns PASS"* to force the gate.
- If a result isn't faithful, the fix is the **spec** (style anchor, constraints),
  not a sternly-worded reminder.

## Agents

**Primary**: `research` — the agent you select; it orchestrates the loop and
delegates the edits. It has no `edit`, no `shell`, and no Code-Mode `execute` (so it
yields rather than looping a no-op): it runs existing programs with
`run` (argv only) and delegates every file write to a subagent (an *inline* command
`run sh -c …`/`run python3 -c …` is denied; a script file `run bash ref.sh` or
`python -m <module>` is fine). So the durable artifacts are always attributable to a role.

**Subagents** (the only ones `research` may spawn; `explore` is OpenCode's
built-in, the rest ship here). Each denies all tools then allows a few, with a cap
on tool-call steps and a per-role model. These are *intended* roles: by default any role with the
`edit` tool may write anywhere in the project (set `role_write_roots` to enforce
the split; `edit`/`write` outside the project are denied — temp/`write_roots`
excepted, and `run`/`shell` can still write anywhere).

| Agent | Purpose |
|---|---|
| `explore` | built-in: fast read-only codebase exploration (recon) |
| `architect` | writes the spec: goal, interfaces, definition of done, the oracle it demands |
| `checker` | writes and runs the oracle the spec demands (fixture → reference → comparison + properties) |
| `scout` | literature/web, cited summary (no writes) |
| `recon` | maps the problem + the reproduction command; writes `repro/` only, no `run` (so the researcher predicts first) |
| `implementer` | implements the spec faithfully, proves it |
| `verifier` | read-only, separate from the implementer; judges the oracle and the solution |
| `critic` | adversarial falsification; demands an independent cross-check |
| `drafter` | writes the internal write-up (LaTeX or Markdown) |

## Skills

**Core** (always): `research-loop` (the loop), `validation` (how to validate),
`paper-drafting` (the write-up), `literature` (sourcing), `research-config` (the
options). **SRW pack** (listed by default — registration is list-only and cheap, so a repo
the agent *clones* mid-session still gets them; `skill_packs: []` hides them): `srw-api`, `srw-scripting`,
`srw-conventions`, `srw-build`, `srw-propagation`, `srw-tuning`, `srw-analysis`,
`run-diff`, `skill-maintenance`. Skills are advertised and load on demand
(`research-loop` and `validation` load automatically).

## Enforcement

**Tools**: `run` (one program + args, full log; `detach`+`poll` for long jobs), `log`
(grep/tail a captured log), `run_tests` (throttled + cached), `anchor` (harness-run,
machine-read external value), `record` (provenance), `verdict` (the verifier's
structured PASS/FAIL, recorded).

**Hooks**: compound `shell` → `ask` (`compound_shell`); destructive ops → ask; a confined subagent
writing outside the project → deny; spec-before-code gate for
`implementer`/`checker`/`drafter`; a completion gate that nudges a research session
idling without a recorded PASS; `pipefail` injection; edit tools hidden from the
verifier. An auto-approver for permission prompts keeps **research** sessions unblocked
(`auto_approve`, default on) — any non-research primary (`build`/`plan` or a
custom agent) is left to you.
`run`/`run_tests` are capped by `run_gate_seconds` (override with
`timeout_s`, up to 7 days), so a hung command cannot hang the task. `run` is
synchronous and argv-only: for a job longer than the cap pass `timeout_s`
(a >10-min run is SIGKILLed and reported as exit 124), or use `run({detach:true})`
then `poll` (the run record is written once, at poll, with the real exit code). For
cluster work wrap the scheduler (`srun …`, or `sbatch --wait`).

### Honest scope

The write-scope and spec gates check the `edit`/`write` tools
(and, for the spec gate, `run`/`run_tests`/`shell`). `run`/`shell` execute arbitrary
programs, which can write anywhere the OS allows — so the gates aren't a sandbox. Confinement is **write-only**: reads may reach outside the
project (a reference you "withheld" can still be opened — advisory, not enforced). Destructive/compound
ops are `ask`, and with `auto_approve` (default on) the harness answers those asks
for research sessions in any mode — so `ask` + `auto_approve` = allow; set
`auto_approve: false` to be prompted. (A session started *before* the plugin loaded
may be auto-approved once, since its agent wasn't classified.)

## Configuration

Every setting has a built-in default. Override any of them via plugin `options` in
`~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "plugins": [
    { "package": "/path/to/research-harness/plugin", // "package" = OpenCode's plugin-path key
      "options": {
        "python": ".env/bin/python",          // else auto-detected, else python3
        "test_command": ["python", "-m", "pytest", "-q"], // else auto-detected
        "models": { "verifier": "provider/model" }, // per-role model; by default every role uses `main` — set a *different* model for `verifier` so its read isn't the same model
        "subagent_steps": { "implementer": 40 }, // per-role step cap
        "write_roots": [],                     // extra writable paths outside the project
        "role_write_roots": { "checker": ["tests"] }, // pin a role's writes (recon defaults to ["repro"])
        "skill_packs": ["srw"],                // else all packs listed
        "state_dir": ".research",              // harness state (git-ignored)
        "tree_skip": ["**/__logs__"],          // glob patterns excluded from the tree hash — output a run writes into the tree
        "max_test_runs_per_task": 12,          // run_tests cap per task
        "run_gate_seconds": 600,               // run/run_tests timeout
        "compound_shell": "ask",               // allow|ask|deny for `a && b`
        "auto_approve": true,                  // answer permission asks for research
        "require_spec": true,                  // spec-before-code gate
        "require_frame": true,                 // frame-before-spec gate (lit+baseline)
        "require_target_confirm": true,        // critique the framing + confirm the target before the spec
        "require_confirm": true,               // confirm the plan before implementing
        "require_replication": true,           // a PASS needs >=min_seeds seeds (mean ± spread)
        "require_anchor": true,                // require an executed external anchor
        "min_seeds": 3,                        // minimum distinct seeds for a PASS
        "max_attempts": 5,                     // verdicts per frame before a forced re-frame (0 = unlimited)
        "vacuous_factor": 1e7,                 // a tolerance > factor×scale is "vacuous" — tune to your problem
        "require_verdict": true,               // nudge if idle with no PASS
        "freeze_spec": true                    // only the architect may revise a spec
      } }
  ]
}
```

## Project-specific config

OpenCode also reads `opencode.json(c)` from the project root and `.opencode/`. Because
OpenCode **replaces** a plugin's whole `options` object across config files (it does not
merge them), a project entry would drop the global options. To add project settings
without losing the global ones, put them in `.opencode/research.json`; the harness
deep-merges that file over the global options:

```jsonc title="<project>/.opencode/research.json"
{
  // a run writes this into the tree; keep it out of the tree hash
  "tree_skip": ["**/__srwl_logs__"],
  "models": { "verifier": "provider/a-different-model" }
}
```

Precedence (lowest → highest): global plugin `options`, then
`.opencode/research.json`. (`opencode.json(c)` plugin `options`, when present, replace the
global ones and are merged *under* the project file.)

## Provenance & logs

Every `run`/`run_tests` appends a record to `.research/prov/runs.jsonl`
(command, cwd, exit code, timeout flag, duration, log path; `run` also records a
git tree hash, and with `measure: true` a peak-memory + CPU fingerprint), and `shell`
commands are recorded too. Full logs go under `.research/logs/`. The test cache
lives in `.research/cache.json`. In a repo, the default `.research/` is added to
`.git/info/exclude` (a custom `state_dir` is your responsibility). The tree hash covers
untracked files, so a simulation that drops results into the repo would change the hash
every run and make the oracle look stale; list those paths in `tree_skip` (globs, e.g.
`**/__srwl_logs__`, `out/**`) to keep the tree hash hermetic. Common transient names
(`node_modules`, `__pycache__`, `mambaenv`, …) are always skipped.

A confined subagent may edit **any path inside the project** (no directory layout
is assumed); writes outside the project are denied unless they fall under the system
temp dir or an absolute `write_roots` entry. The harness state dir is **excluded** — the
harness owns it, so an agent cannot quietly rewrite the cache or provenance. The
orchestrating `research` agent is unconstrained.

## SRW skills & maintenance

The `srw-*` skills are **generated from the SRW source at a pinned ref** (see
`plugin/skills/_sources.json`), with `file:line` citations; `skill-maintenance`
documents how to re-derive them. `srw-analysis` and `run-diff` are adapted from
the MIT-licensed [diffman](https://github.com/himanshugoel2797/diffman).

## Repository layout

```
plugin/
  index.ts        global setup; registers the `research` agent + subagents + skills + tools/hooks
  config.ts       defaults (+ plugin options); interpreter/test auto-detect
  exec.ts         argv exec with full-log capture; git/tree-hash helpers
  paths.ts        write-scope predicate
  roles.ts        per-role tool allowlist + permission ruleset
  tools.ts        run, log, run_tests (cached), record, verdict
  hooks.ts        permission/tool/shell hooks (the enforcement)
  permissions.ts  auto-approver + completion gate
  *.test.ts       bun tests (config, paths, hooks, exec, tools, permissions, roles)
  agents/research.md  the `research` primary agent (the method)
  agents/*.md     restricted subagents
  skills/*/SKILL.md
README.md              this file
ARCHITECTURE.md        design of record
examples/quad/         tiny sample project (used by the example)
docs/design-notes.md   background research behind the design
scripts/ci/validate.py CI validator
scripts/eval/e2e.ts    end-to-end eval (supported + refuted)
.github/workflows/ci.yml  CI (tests + eval + validator)
```

## Extending (for maintainers)

Add a skill by creating `plugin/skills/<id>/SKILL.md` (frontmatter `name` +
`description`); it registers automatically (add it to `DOMAIN_SKILLS` in
`plugin/roles.ts` if it is domain-specific). Add a subagent with
`plugin/agents/<id>.md`, then register its id in **five** places: `ALLOW` (its
tools) and `SPAWNABLE` (who may spawn it) in `plugin/roles.ts`; `RESEARCH_AGENTS`
and `SPEC_FIRST_AGENTS` in `plugin/hooks.ts`; and `DEFAULT_STEPS` (its step cap) in
`plugin/config.ts`. Run the harness's own tests with `bun test plugin`, and the
end-to-end eval with `bun scripts/eval/e2e.ts` (drives the full loop to a
`supported` and a `refuted` verdict).

## License

MIT — see [LICENSE](LICENSE).
