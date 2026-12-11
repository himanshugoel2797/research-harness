---
name: Skill Maintenance
description: How and when to re-derive the SRW-derived skills (srw-api, srw-scripting, srw-conventions, srw-build) from the SRW source.
---

The SRW-derived skills are **generated from the SRW source at a pinned ref**, not
written from memory. When SRW changes, re-derive them. Provenance lives in
`plugin/skills/_sources.json`.

## When to update

- `srwpy` version changes (or the SRW repo moves past the recorded commit/tag).
- An SRW API/convention change affects guidance (new element, renamed helper,
  build-system change).

## Procedure

1. Read `plugin/skills/_sources.json` for the pinned `source` and the skill list.
2. Clone the SRW repo at the target ref (shallow is fine):
   `git clone --depth 1 --branch <tag> https://github.com/ochubar/SRW /tmp/srw_repo`
   (or check out the recorded/desired commit).
3. Re-derive each skill with a subagent using the prompts below. Require
   `file:line` citations and forbid invention.
4. Diff the regenerated content against the current skill; apply changes.
5. Bump `_sources.json` (`source.tag`, `source.commit`, `source.srwpy_version`,
   `generated`).
6. Commit: `chore(skills): re-derive SRW skills from <ref>`.

## Extraction prompts (reproducible)

- **srw-api** — "Enumerate the public Python API of srwpy from `srwlib.py`,
  `srwl_bl.py`, `srwl_uti_*.py`, `uti_*.py`: classes (+methods), `srwl.*` C-bound
  functions, helpers; grouped by purpose, with signatures and one-line purposes,
  `file:line` refs, no invented signatures."
- **srw-scripting** — "From `examples/SRWLIB_Example*.py` and `srwlib.py`, produce
  an idiomatic scripting guide: import conventions, canonical ordering, units,
  `arPrecPar`, mesh/sampling, idioms, pitfalls; quote short snippets with refs. Also
  capture: how to read an intermediate plane (`v.op_rv`/`_rad_view`; the example's own
  `set_optics(v, names, want_final)` is script-local, not `srwl_bl` API), and that a
  missing method is added to the class rather than monkeypatched."
- **srw-conventions** — "From `cpp/` and `env/python/srwpy/`, produce a coding
  conventions guide: naming, layout, formatting, precision, error codes, the
  add-an-element checklist, build toggles; cite refs."
- **srw-build** — "From the build files and CI, produce a build/test guide:
  CMake/Makefile/setup.py, CUDA vs OpenMP exclusivity, `CMAKE_ARGS`, `make` vs
  `make all`, wheel vs source; cite refs."

`plugin/skills/srw-analysis/` and `plugin/skills/run-diff/` are adapted from the
`diffman` project (MIT), `src/diffman/srw_loaders.py` + `renderers.py` + `server.py`
(diff helpers); re-copy if diffman's loaders/diff change.

`plugin/skills/srw-propagation/` derives from the SRW docs site
(`himanshugoel2797.github.io/SRW`); `plugin/skills/srw-tuning/` derives from the
`srw_pp_agent` repo's tuning resources. Re-derive if those move. The simplified
beamline **JSON** in `srw_pp_agent` is its own convention (not covered here).

Several things the first derivation missed and every re-derivation **must** keep:

- **`srw-propagation`:** the "Input and output mesh" section of the drift docs —
  resize is pre-element (the mesh rides the wavefront; the list has one entry per
  element plus a final post-entry), what each drift mode does to the output mesh, and
  the silent traps: FFT wrap (fix at the drifting element, not the final post-entry),
  tilt aliasing (modes 1/2 relax only the quadratic phase), and the flat-input mode 1/2
  mesh blow-up. A summary that drops this regresses.
- **`srw-tuning`:** mode-before-mesh, element-by-element mesh choice, the wrap/aliasing
  diagnostics, and "if you change the source size re-derive every downstream mesh".
- **`srw-scripting`:** intermediate-plane inspection and modify-in-the-class.
- **`srw-api`:** mirror orientation — `set_orient`/`get_orient` are upstream, the
  `*_ang` variants are task-added (not derivable from `srwlib.py`).

The `_sources.json` `hand_edited` fields name the hand edits; keep them in sync.

## Rules

- Derived content must cite the source; never invent APIs or signatures.
- Keep the pinned ref explicit; the skills are only as current as that ref.
- Do not edit generated skills by hand without also updating `_sources.json`,
  or the next re-derivation will clobber the change.
