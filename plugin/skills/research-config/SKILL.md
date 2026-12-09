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
    { "package": "/path/to/srw-harness/plugin",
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
        "require_verdict": true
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
- `models` — per-role `provider/model` (e.g. a strong `verifier`). Empty inherits
  the session model.
- `write_roots` — extra edit scope for subagents. Empty (default) = any path in
  the project (plus the temp dir). Set it to restrict *nested* writes to named
  top-level dirs (root-level files stay writable), or to allow an external tree
  with an absolute path.
- `role_write_roots` — per-role override of `write_roots` (e.g. hold the oracle to
  `tests/`). Empty (default) = every role shares the global scope.
- `skill_packs` — extra skill packs to register (e.g. `["srw"]`). The SRW pack is
  also auto-enabled when the project looks SRW (a `srwpy/` dir).
- `state_dir` — logs, cache, provenance (git-ignored). Default `.research`.
- `run_gate_seconds` — default `run`/`run_tests` timeout.
- `compound_shell` — `allow` | `ask` | `deny` for `a && b`, `a | b`.
- `auto_approve` — auto-approve asks in non-interactive research subagent sessions.
- `require_spec` — deny `implementer`/`oracle`/`drafter` writes until a spec exists
  (the spec-before-code gate).
- `require_verdict` — nudge a research session that goes idle with work done but no
  recorded PASS `verdict`.

## Notes

- Options are read when the plugin loads (restart to pick up changes).
- Nothing is required: with no options the defaults above apply and the harness
  just works.
