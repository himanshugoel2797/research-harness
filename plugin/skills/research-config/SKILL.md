---
name: Research Config
description: How to configure the research harness (plugin options) — models, python, limits, write_roots.
---

The harness needs **no per-project file**. It is global, and `research` is a
primary agent you select like `build`/`plan`. Configuration is optional and lives
in `~/.config/opencode/opencode.jsonc` under the plugin's `options`.

```jsonc
{
  "plugins": [
    { "package": "/path/to/research-harness/plugin",
      "options": {
        "python": ".env/bin/python",          // else auto-detected, else python3
        "test_command": ["python", "-m", "pytest", "-q"], // else auto-detected
        "models": { "verifier": "provider/strong-model" },
        "write_roots": [],                     // [] = any path in the project
        "role_write_roots": { "implementer": ["src"], "verifier": ["tests"] },
        "skill_packs": ["srw"],
        "state_dir": ".research",
        "max_test_runs_per_task": 12,
        "run_gate_seconds": 600,
        "compound_shell": "ask",
        "auto_approve": true,
        "require_spec": true,
        "freeze_spec": true,
        "require_verdict": true,
        "max_attempts": 5
      } }
  ]
}
```

## What each option does

- `python` — interpreter for `run`/`run_tests`. Auto-detected from
  `.env/bin/python`, `.venv/bin/python`, `venv/bin/python` (and `Scripts/`), else
  `python3`.
- `test_command` — argv for `run_tests`. Auto-detected (pytest / `npm test` /
  `cargo test` / `go test`), else pytest.
- `models` — per-role `provider/model` (e.g. a strong `verifier`). `models.main`
  sets the default for all roles; empty inherits the session model.
- `subagent_steps` — per-role step cap, e.g. `{ "implementer": 40 }`.
- `write_roots` — restrict subagent edits. Empty (default) = any path in the
  project (plus the temp dir). Set it to restrict writes to named paths (a nested
  prefix like `packages/app` works; `.` allows root-level files), or add an
  absolute external tree.
- `role_write_roots` — per-role override of `write_roots` (e.g. hold the oracle to
  `tests/`). Defaults to `{ "recon": ["repro"] }` (recon may only author the
  reproduction); set another key to extend.
- `skill_packs` — skill packs to register (e.g. `["srw"]`). Unset = list all packs
  (cheap, and a repo the agent clones mid-session still gets them); `[]` = core only.
- `state_dir` — logs, cache, provenance (git-ignored). Default `.research`.
- `tree_skip` — globs (root-relative) excluded from the tree hash, so a run that writes
  transient outputs does not invalidate the tree it just proved.
- `max_test_runs_per_task` — `run_tests` executions per task before throttling
  (`0` = unlimited).
- `run_gate_seconds` — default `run`/`run_tests` timeout (`0` = none).
- `compound_shell` — `allow` | `ask` | `deny` for `a && b`, `a | b`.
- `auto_approve` — auto-answer permission asks for **research** sessions (any mode);
  `build`/`plan` are left to you.
- `require_spec` — deny `implementer`/`verifier` writes until a spec exists
  (the spec-before-code gate; `research` is exempt).
- `require_frame` — no spec or code until a *grounded* `frame` exists (literature +
  `recon` map + `model` note + a predicted, replicated baseline). Default true.
- `require_confirm` — the `implementer` cannot write until the plan is `confirmed`.
- `require_replication` — a PASS `oracle` needs >=`min_seeds` distinct seeds with
  per-seed produced logs. Default true.
- `min_seeds` — distinct seeds a PASS oracle needs (default 3).
- `require_anchor` — the external anchor must be run, by a non-oracle role, before the
  oracle. Default true.
- `vacuous_factor` — a tolerance this many times the data is treated as vacuous
  (default 1e7).
- `require_target_confirm` — no spec until the frame has a `critique` (by `verifier`) and
  a user `target_confirmed` after it. (A `brief` and an answered `question` are always
  required before the frame.)
- `freeze_spec` — once a spec exists, only `research` may revise it.
- `require_verdict` — nudge a research session that goes idle with work done but no
  recorded PASS `verdict`.
- `max_attempts` — `undetermined` verdicts allowed per frame before one is refused
  (forces a conclusion or a re-frame). Default 5; `0` = unlimited.

## Notes

- Options reload when the config is saved; a changed local dependency may still
  need a restart.
- Nothing is required: with no options the defaults above apply and the harness
  just works.
