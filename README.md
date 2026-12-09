# Research Harness

> A **global OpenCode v2 plugin** that gives any project a disciplined set of
> **subagents and skills** for producing *verifiable* results. The process is
> **domain-agnostic**; it also ships an optional synchrotron-radiation /
> physical-optics (SRW) skill pack.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
![OpenCode v2](https://img.shields.io/badge/opencode-v2-blue)
[![ci](https://github.com/himanshugoel2797/research-harness/actions/workflows/ci.yml/badge.svg)](../../actions/workflows/ci.yml)

## Why

LLM agents ignore discipline that is only written in a prompt. This harness puts
the discipline **in the harness** — the parts you cannot rely on the model to
apply:

- **Tests are throttled and cached** (content-addressed) — no wasteful re-runs.
- **Logs are never lost** — full stdout/stderr to disk; the model sees a bounded tail.
- **`run` is argv-only** — one program per call, real exit codes; a compound
  `shell` command is flagged.
- **Subagents are restricted and budgeted**, and a **verifier that cannot edit**
  decides "done".
- **Git repo/identity ensured on first harness tool use** (research agents only)
  and **provenance records** for every `run`/`run_tests` (command, cwd, exit code,
  duration, log path, tree hash; `shell` records command + agent).
- **Runs are reproducible**: code hash (tree hash), params, logs, outputs.

## How it works

The plugin is **global** and always available — no marker file, no per-project
setup. It adds a **`research` primary agent** you select like `build`/`plan` (in
the TUI, or `--agent research`), plus restricted subagents, skills, and enforcement
tools/hooks. `build`/`plan` and ordinary OpenCode use are unaffected — except that
`pipefail` is injected into every shell (so `a | b` reports a failure), and
harness tools are research-only.

There are **no commands**. You switch to the `research` agent and describe the
task; it runs the method (reconnoitre → spec → implement → validate → falsify →
verify) and delegates to subagents.

## Requirements

- **OpenCode v2** (known-good on v2.3+). Not compatible with V1.
- A project-local interpreter is auto-detected (`.env/bin/python`, `.venv/bin/python`,
  `venv/bin/python`, and `Scripts/` variants); otherwise `python3`. The test
  command is auto-detected per ecosystem (pytest / `npm test` / `cargo test` /
  `go test`). For SRW work, a Python environment with `srwpy` and `pytest`.

## Install

Add the plugin directory to `plugins` in `~/.config/opencode/opencode.jsonc`
(`plugin add` installs *packages*; a local path is configured directly):

```jsonc
{ "plugins": ["/path/to/research-harness/plugin"] }
```

Then select the **Research** agent (like `build`/`plan`). That's it.

## How to use it

Switch to the **`research` agent**, then describe the task. It reconnoitres first
(reads the code and examples), and for an open-ended task ("improve X") it will
**ask a few scope questions** — answer them; it won't guess. (In a non-interactive
`opencode run` the questions are auto-cancelled and it states its assumptions
instead.) Then it runs the method and delegates: **spec + fixture + trusted
reference → independent implement → oracle (grounded numbers) → falsify → verify →
write up.**

Subagents run as **visible child sessions** and report back. The `verifier` cannot
edit files (no edit tools), records a `verdict`, and ends with `VERDICT: PASS/FAIL`;
only a recorded PASS is the bar (the gate nudges, it does not hard-block).

**The one thing to get right:** name the **oracle** (the machine-checkable ground
truth — an existing implementation, a real tool, a test). If you don't, the
`architect` will find or build one first. Without an oracle you're just grading
the agent's homework.

An oracle that passes anything proves nothing: a PASS must also cite a **negative
control** — a produced run where the oracle *fails* on a wrong or unchanged
solution (the `verdict` tool requires both logs).

Oracle = the reference (correctness) **plus** property checks:

- **correctness** — reproduce the trusted reference within tolerance; the solver
  did not write it.
- **the changed property** — the resource the work was meant to cut (memory, cost)
  is never materialized, or the intended improvement is otherwise measured.
- **error bars** — any reported error tracks the true error (coverage).
- **bias** — a stochastic scheme must converge to truth under repetition and buy
  accuracy at equal cost.

### Give the problem, not the method

Research is *discovering* the method, not being handed it. So give the *problem*
and the acceptance bar, and let the agent derive — the **verifier** decides on the
oracle's evidence. Naming the method, or its building blocks (the cost form, the
free parameter, the scheme), hands over part of the answer.

When the solution is genuinely unknown the method gets discovered regardless; the
"don't leak the method" requirement only bites when a *known* solution exists —
i.e. when you *test* the harness on a problem that already has an answer. Then
withhold the *solution*, not the prior art (the agent should read the existing
machinery to ground the fixture). The task is an **independent replication**: the
agent re-derives the method — which may itself be novel — and the oracle checks
the result against the reference. Replication is a *test*, not the definition of
research, and only one way (analytic ground truth is stronger) to know the
derivation, not just the code, is right.

The method *name* is not the oracle; matching ground truth + the property checks
is. `architect` writes this spec; `implementer` derives; `oracle` builds the
grounded checks; `physics-critic` demands an independent cross-check; `verifier`
judges.

**One concrete instance** — the SRW coherent-mode-decomposition case, which names
the problem and the fixture but not the method:

```
> Make SRW's coherent mode decomposition work on much larger meshes. Today
  srwl_wfr_cmd is handed a dense N×N CSD, so memory is O(N²); cut that down hard,
  without changing its behaviour or public interface. Ground the fixture with
  SRW's own machinery (the CMD example, srwl_bl) — don't hand-roll it.
  Reference = SRW's dense CMD on the same CSD. Validate numerically.
  Don't open the reference module until it passes.
```

*(`CSD` = cross-spectral density; `srwl_wfr_cmd` and `srwl_bl` are SRW's own
functions — the point is the task, not the jargon.)*

Here the oracle is the reference plus the memory/coverage/bias checks above; the
*name* of the method is never given — an independent replication of the result.
This is one domain — the same recipe applies to any task with a trusted reference.

### Example — a small task

```
> Add roots(a,b,c) in scripts/quad.py returning the two real roots, plus a test.
  Follow the pattern in scripts/fib.py.
```

Same loop: `specs/quad.md` with style anchor (`scripts/fib.py`) and oracle
(`pytest tests/test_quad.py`); `implementer`; `verifier` ends `VERDICT: PASS`.

### Example — use one subagent

```
> Use the researcher subagent to survey the prior art and cite sources.
> Use the physics-critic subagent to attack this claim: "<claim>".
> Use the drafter subagent to write docs/writeup.md from the recorded runs.
```

### Steering

- Watch each child session; reply to steer, or interrupt it.
- Say *"stop until the verifier returns PASS"* to force the gate.
- If a result isn't faithful, the fix is the **spec** (style anchor, constraints),
  not a sternly-worded reminder.

## Agents

**Primary**: `research` — the mode you select; it orchestrates the method and
delegates (no direct edits).

**Subagents** (the only ones `research` may spawn; the harness ones each have
deny-`*`-then-allow permissions, a `steps` cap, and a per-role model):

| Agent | Writes | Purpose |
|---|---|---|
| `explore` | no (edit tool) | built-in: fast read-only codebase exploration (recon) |
| `architect` | specs | writes the contract (spec + fixture + reference + tolerances) |
| `oracle` | tests | builds the grounded verification (fixture → reference → comparison + properties) |
| `researcher` | no | literature/web, cited summary |
| `implementer` | yes | implements the spec faithfully, proves it |
| `verifier` | no | independent, read-only; judges the oracle and the solution |
| `physics-critic` | no | adversarial falsification |
| `drafter` | docs | internal write-up (LaTeX or Markdown) |

The "Writes" column is the convention; by default every confined role *with the
edit tool* may edit any in-project path. Set `role_write_roots` to enforce a split
(e.g. hold `oracle` to `tests/`).

## Skills

**Core** (always): `research-loop`, `validation`, `paper-drafting`, `literature`,
`research-config`. **SRW pack** (registered only when the project looks SRW —
`srwpy` in the tree or the deps — or `skill_packs: ["srw"]`): `srw-api`, `srw-scripting`,
`srw-conventions`, `srw-build`, `srw-propagation`, `srw-tuning`, `srw-analysis`,
`run-diff`, `skill-maintenance`. Skills are advertised and load on demand (the
two method skills auto-invoke).

## Enforcement

**Tools**: `run` (argv + full log), `log` (grep/tail a captured log), `run_tests`
(throttled + cached), `record` (provenance), `verdict` (the verifier's structured
PASS/FAIL, recorded).

**Hooks**: compound `shell` → ask/deny; destructive ops → ask; a confined subagent
writing outside the project → deny; spec-before-code gate for
`implementer`/`oracle`/`drafter`; a completion gate that nudges a research session
idling without a recorded PASS; `pipefail` injection; edit tools hidden from the
verifier. A `permission.asked` auto-approver keeps **research** sessions unblocked
(`limits.auto_approve`, default on) — any non-research primary (`build`/`plan` or a
custom agent) is left to you.
`run`/`run_tests` are capped by `limits.run_gate_seconds` (override with
`timeout_s`), so a hung command cannot hang the task.

**Honest scope:** the write-scope and spec gates check the `edit`/`write` tools
(and, for the spec gate, `run`/`run_tests`/`shell`). `run`/`shell` execute arbitrary
programs, which can write anywhere the OS allows — so the gates are a strong
default, not a sandbox. Confinement is **write-only**: reads may reach outside the
project (a "withheld" solution path is advisory, not enforced). Destructive/compound
ops are `ask`, and with `auto_approve` (default on) the harness answers those asks
for research sessions in any mode — so `ask` + `auto_approve` = allow; set
`auto_approve: false` to be prompted. (A non-research session created *before* the
plugin loaded may be approved once, as its classification event is missed.)

## Configuration

No config file. Defaults are built in; override globally via plugin `options` in
`~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "plugins": [
    { "package": "/path/to/research-harness/plugin",
      "options": {
        "python": ".env/bin/python",          // else auto-detected, else python3
        "test_command": ["python", "-m", "pytest", "-q"], // else auto-detected
        "models": { "verifier": "provider/strong-model" }, // "main" sets the default
        "subagent_steps": { "implementer": 40 },
        "write_roots": [],                     // [] = any path in the project
        "role_write_roots": { "oracle": ["tests"] },
        "skill_packs": ["srw"],                // else auto-detected
        "state_dir": ".research",
        "max_test_runs_per_task": 6,
        "run_gate_seconds": 600,
        "compound_shell": "ask",
        "auto_approve": true,
        "require_spec": true,
        "require_verdict": true,
        "freeze_spec": true
      } }
  ]
}
```

## Provenance & logs

Every `run`/`run_tests` appends a record to `.research/prov/runs.jsonl`
(command, cwd, exit code, timeout flag, duration, log path; `run` also records a
tree hash, and with `measure: true` a peak-RSS + hardware fingerprint), and `shell`
commands are recorded too. Full logs go under `.research/logs/`. The test cache
lives in `.research/cache.json`. The default `.research/` is git-ignored (a custom
`state_dir` is your responsibility).

A confined subagent may edit **any path inside the project** (no directory layout
is assumed); writes outside the project are denied unless they fall under the temp
dir or an absolute `write_roots` entry. The harness state dir is **excluded** — the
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
ARCHITECTURE.md        design of record
docs/design-notes.md   background research behind the design
scripts/ci/validate.py CI validator
```

## Extending

Add a skill by creating `plugin/skills/<id>/SKILL.md` (frontmatter `name` +
`description`); it registers automatically (add it to `DOMAIN_SKILLS` in
`plugin/roles.ts` if it is domain-specific). Add a subagent with
`plugin/agents/<id>.md` and register its id in **five** places: `ALLOW` and
`SPAWNABLE` (`plugin/roles.ts`), `RESEARCH_AGENTS` and `SPEC_FIRST_AGENTS`
(`plugin/hooks.ts`), and `DEFAULT_STEPS` (`plugin/config.ts`). Run the harness's own
tests with `bun test plugin`.

## License

MIT — see [LICENSE](LICENSE).
