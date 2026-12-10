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
        "role_write_roots": { "implementer": ["src"], "oracle": ["tests"] },
        "skill_packs": ["srw"],
        "state_dir": ".research",
        "max_test_runs_per_task": 6,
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
  `tests/`). Empty (default) = every role shares the global scope.
- `skill_packs` — skill packs to register (e.g. `["srw"]`). Unset = auto-detect
  (SRW pack on when the project looks SRW); `[]` = core only.
- `state_dir` — logs, cache, provenance (git-ignored). Default `.research`.
- `max_test_runs_per_task` — `run_tests` executions per session before throttling
  (`0` = unlimited).
- `run_gate_seconds` — default `run`/`run_tests` timeout (`0` = none).
- `compound_shell` — `allow` | `ask` | `deny` for `a && b`, `a | b`.
- `auto_approve` — auto-answer permission asks for **research** sessions (any mode);
  `build`/`plan` are left to you.
- `require_spec` — deny `implementer`/`checker`/`drafter` writes until a spec exists
  (the spec-before-code gate).
- `require_brief` — no `frame` until a `brief` (a task restatement) exists.
- `require_answers` — an asked `question` with no recorded `answer` blocks the frame.
- `require_target_confirm` — no spec until the frame has a `critique` and a
  `target_confirmed` after it.
- `freeze_spec` — once a spec exists, only the architect may revise it.
- `require_verdict` — nudge a research session that goes idle with work done but no
  recorded PASS `verdict`.
- `max_attempts` — `inconclusive` verdicts allowed per frame before one is refused
  (forces a conclusion or a re-frame). Default 5; `0` = unlimited.

## Notes

- Options reload when the config is saved; a changed local dependency may still
  need a restart.
- Nothing is required: with no options the defaults above apply and the harness
  just works.
