# Architecture

A global OpenCode v2 plugin that gives a project a disciplined set of subagents
and skills for producing *verifiable* results. It is domain-agnostic; it also
ships an optional `srw-*` physical-optics pack. This document is the design of
record.

## Principles

1. **Enforcement lives in the harness, not the prompt.** If emphasis alone does
   not fix a behaviour, it becomes a hook/deny rule.
2. **The harness owns test invocation, log capture, and process exec**, so
   throttling, log preservation, and no-chaining are unavoidable.
3. **No claim without an executed artifact**; the evaluator is frozen and the
   verifier is independent of the implementer.
4. **Everything is reproducible**: code hash, params, seeds, raw logs, outputs.
5. **Global mode, not a hijack**: a `research` primary agent you select like
   `build`/`plan`. No marker file, no per-project setup; `build`/`plan` untouched.
6. **No hidden orchestration.** The product is subagents + skills; the loop runs
   in the main session with native (visible, nested) child sessions.

## Activation

`setup(ctx)` registers a `research` primary agent, restricted subagents, skills,
and enforcement tools/hooks globally. You select `research` for a session. Config
is built-in defaults (+ optional plugin `options`); the interpreter and test
command are auto-detected. No marker, no commands.

## Components

- `index.ts` — global setup; agent/skill registration from shipped Markdown.
- `config.ts` — defaults (+ plugin `options`); interpreter auto-detect.
- `exec.ts` — argv exec via `Bun.spawn`; writes the complete stdout+stderr to
  `state_dir/logs/<id>.log`; returns exit code + head/tail + log_path. Also
  `git`/`treeHash` helpers.
- `paths.ts` — write-scope predicate: confined subagents may edit any path in the
  project; writes outside are denied (temp/`write_roots` excepted).
- `tools.ts` — `run`, `log`, `run_tests`, `record`, `verdict`; appends rich
  provenance (argv, cwd, exit code, timeout, duration, log path, tree hash) for
  every execution, and a structured verifier verdict.
- `hooks.ts` — `permission.evaluate` (deny/ask: compound shell, destructive ops,
  subagent writes outside write roots), `shell.create.before` (pipefail),
  `session.context` (hide edit tools from verifier).
- `agents/*.md` — `research`, `implementer`, `recon`, `recon`, `implementer`, `verifier`,
  `verifier`, `research`, each with deny-all-then-allow permissions, `steps`
  cap, per-role model.

## Method (why it works)

Hygiene (logs, caching, permissions) is necessary but not sufficient. What makes
autonomous work land is the *task interface*: a **frame**, a **contract**, and a
**machine-checkable oracle**. The `research-loop` skill encodes this — **frame
(literature → map the problem → predict the baseline → reproduce it → decompose) → spec → check in →
independent implement → oracle → falsify → verify → write up**:

- The **frame** is the front half of research and is **gated before the spec**:
  `recon` surveys the literature to find the **gap**; `recon` maps the problem and names
  the reproduction command; the agent **predicts** the baseline (a pre-run `expectation`)
  and then reproduces it, and states a falsifiable hypothesis; the task is decomposed into
  milestones. A pure spec→oracle pipeline is a correctness machine that skips this.
- `research` writes the spec, grounded in the frame: goal, the gap, the
  hypothesis + falsification criterion, the reproduced baseline, the milestone
  decomposition, exact interfaces, a **style anchor** (`follow <file>`),
  constraints, definition of done, and the **oracle**.
- The oracle is ground truth and the solver must not be able to fake it — prefer
  something the solver did not write (the existing implementation, the real tool,
  an analytic limit). The implementer reproduces the baseline first, then compares.
- The agent **checks in** (presents the plan) before implementing; `record`s a
  `confirmed`.
- `implementer` works from the spec, not the solution, one milestone at a time.
- `verifier` demands the **independent cross-check** *and* a comparison against the
  baseline/alternatives (a same-code reference inherits shared bugs).
- `verifier` runs the **oracle** independently of the implementer; it checks the baseline
  was reproduced, writes the cross-check, and ends `VERDICT: PASS/FAIL`. A failed
  attempt's diagnosis feeds the next attempt.
- `skills/*/SKILL.md` — **core** (`research-loop`, `validation`, `paper-drafting`,
  `literature`, `research-config`) always; the **SRW pack** (`srw-*`, `run-diff`,
  `skill-maintenance`) listed by default (a repo cloned mid-session still gets them);
  `skill_packs: []` hides them.

## Enforcement details

- **Refine gate**: no `frame` until a `brief` (a restatement of the task) exists and a
  **tool-origin `question`** has been asked and answered — the `question` tool records
  both the question and the user's reply (an `answer`), one-to-one, so the researcher
  must actually consult the user. `record` cannot write `kind:"question"`, and the
  `answer` must be tool-origin. An open-ended brief needs ≥2 asked questions.
- **Target gate**: no spec until the frame has a `critique` (a `verifier` pass on the
  framing), a target `question` to the user **after** that critique, its `answer`, and a
  user `target_confirmed`.
- **Frame gate**: no spec or code (`edit`) by `research`/`implementer`/`implementer`/
  `research` until a *valid, grounded* `frame` exists — it must carry
  `gap/novelty/sources/hypothesis/falsification/baseline{cmd,result,expected,log}/milestones/alternatives/direction`,
  with a `lit` note (with `sources`), a `recon` map (whose `repro_cmd` is `baseline.cmd`),
  a **pre-run `expectation`** predicting `baseline.result` (checked within `tol`), and a **successful** captured run whose argv
  matches `baseline.cmd` and whose log **contains that number** (numeric
  `baseline.result`), plus a replicated **`baseline` record** (>=2 seeds) whose mean
  equals it, all predating it (`limits.require_frame`). `record` rejects an ungrounded
  frame at write time. A `refuted` verdict spends the frame (re-frame); `undetermined`
  keeps it (replicate). The research is carved out.
- **Replication gate**: a PASS verdict requires a *fresh* `oracle` record (after the
  last spec/verdict) with >=`limits.min_seeds` distinct `params.seeds`, a **numeric**
  `params.results`, a **distinct produced run log per seed** in `params.logs` that
  actually **contains that number**, and the **trusted reference executed per seed**
  (`params.reference_results` + `params.reference_logs`, each a produced run of the
  reference containing its number) — so parity is an executed artifact, not prose
  (`limits.require_replication`). The implementer reports mean ± spread; the verifier
  checks the per-seed results and logs.
- **Anchor gate**: correctness is bound *outside the repo*. `spec.params.external_reference`
  names a **pre-existing program** (+ a `parse` regex + `tol`); the `anchor` tool runs it
  and machine-reads its value(s) from the program's own stdout. It must be run **after the
  spec, before the oracle, by a role other than the oracle's** (so it predates and is
  independent of the candidate). The candidate and the reference must match it
  (`limits.require_anchor`; `anchor_exempt` to skip).
- **Verdict gate** (both the `verdict` tool and `record({kind:"verdict"})`): a
  concluding verdict needs a **grounded frame**, a **spec record** whose contract binds
  the oracle (the oracle `cmd` must equal `spec.oracle_cmd`, cite `spec.reference`, and
  its tolerance must not exceed `spec.tolerances`), a fresh oracle on the *current tree*,
  whose cited `oracle_log` is one of the oracle's own seed logs, plus a
  `negative_control_log` that *actually failed* on the `oracle_cmd` (a `--baseline`
  flag keeps the tree constant), and a `cross_check_log` — a produced run on a
  **different command**, disjoint from the reference logs, whose log must **report the
  oracle's result** within `spec.cross_check_tolerance`. The verdict records **`parity`**
  (`match`/`diverge`) and a **`claim`** (`supported`/`refuted`/`reproduced`/`undetermined`):
  the gate **forces the claim from the evidence** — `supported` needs
  |effect| > max(noise, `min_effect`) in the frame's direction, `refuted` the opposite,
  `reproduced` within, `undetermined` when the noise floor exceeds `min_effect` (and then
  `seeds_needed`); `pass` is computed from the matrix (`match` = cand≈ref≈anchor; a
  `diverge` is an overturn where the candidate sides with the anchor, the reference does
  not). A `convergence` study is required for a positive verdict when the spec sets one.
  `limits.max_attempts` caps verdicts per frame.
- **Spec gate**: `implementer`/`implementer`/`research` cannot write until a spec is *recorded* (a stray spec file is not enough).
  A `spec` record must carry `params.task_class`, `params.files`, `params.reference`,
  `params.oracle_cmd`, `params.tolerances` — and the fresh oracle's `cmd` must match
  the spec's `oracle_cmd`, so the executed oracle is the written contract.
- **Confirm gate**: the `implementer` cannot write until the plan is `confirmed`
  (`limits.require_confirm`).
- **No chaining**: `run` is argv-only. A compound `shell` command (scanner yields
  >1 resource) is `ask`/`deny` per `limits.compound_shell`, for research agents.
- **Write scope**: a confined subagent may `edit` any path inside the project; the
  harness state dir is excluded (harness-owned); writes outside are `deny` (temp
  dir and absolute `write_roots` excepted). `external_directory` is allowed so the
  hook — not a blanket deny — applies the policy. The orchestrating `research`
  agent is free.
- **Timeouts**: `run`/`run_tests` default to `limits.run_gate_seconds`; a hung
  command is killed and reported (`timed_out`), never blocks the task. For a long/HPC
  job, `run({detach:true})` submits and returns, and `poll` writes the run record once
  (with the real exit code) — so the exit check is never skipped.
- **Log preservation**: full logs on disk; the model sees a bounded tail; `log`
  inspects without re-running.
- **Provenance**: every `run`/`run_tests` appends argv, cwd, exit code, timeout
  flag, duration, and log path to `state_dir/prov/runs.jsonl`.
- **Git (opt-in)**: never `git init`s automatically — the `research` agent checks
  and asks the user. Inside an existing repo, sets a local identity and
  git-excludes the state dir. `treeHash` falls back to an fs walk outside a repo
  (else the test cache would never invalidate).
- **Test throttle**: `run_tests` keys on `git tree hash + argv`; reruns only on
  change/failure; hard per-task cap; `force` bypass.
- **Destructive/long ops**: `permission.evaluate` sets `ask`.
- **Verifier integrity**: a role separate from the implementer, which re-runs the oracle
  and writes a different-method cross-check; the `research-loop` skill has the main agent
  stop on `VERDICT: PASS`.
- **Completion gate**: a research-agent session that goes idle with work recorded
  but no PASS verdict is nudged once (`limits.require_verdict`).

## Restriction mechanisms

Per-agent `permissions` (hard deny) · `steps` caps · per-agent `model` · explicit
parent `subagent` allowlist (the orchestrator may spawn only the harness subagents)
· plugin `permission.assert` on custom tools ·
`skill` permission · (later) worktree isolation.

## Testing

`bun test plugin` covers config parsing, the write-scope predicate, the hooks, the
tools, the permissions/auto-approver, and tree hashing; CI runs it plus a
`bun build` transpile check and the skill/agent/manifest validator
(`scripts/ci/validate.py`).

## Roadmap

- **Now**: subagents, skills, tools, hooks — incl. spec-before-code gate,
  task-scoped completion gate, spec freeze, structured verdict, diff-scope,
  state-dir integrity.
- **Next**: OS-sandbox `run` so write-scope holds against arbitrary code; worktree
  isolation for parallel writers.
