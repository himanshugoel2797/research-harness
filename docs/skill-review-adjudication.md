# Skill/agent review adjudication ledger

Second ledger (the first, `docs/review-adjudication.md`, covers the harness gates).
This one covers the SRW-skill + research-agent fixes prompted by the stalled
`srw_mirror_misalignment_study` run (`docs/srw-study-postmortem.md`).

**Protocol.** Three adversarial `general` reviewers (lenses: domain correctness,
scientific-process, consistency/regression) each return a *complete* ranked list as
assumption → scenario → consequence. Each item is adjudicated here to `FIXED`,
`SETTLED` (accepted as inherent, with reason), or `OPEN`. A reviewer re-sweep only
lists NEW / DISPUTED items and confirms the rest.

Reviewers: domain `ses_d9959f62effe…`, process `ses_d9959f62dffe…`, consistency
`ses_d9959f628ffe…`.

## Fixed

| Item | Where |
| --- | --- |
| The pp list has **one entry per element + one final entry**; entry *i* is applied *before* element *i*, the final entry *after* the last element. | `srw-propagation` |
| The range factor that fixes a walk is the **drifting element's own** pp (or any upstream) — *not* the final post-pp entry. "Last element" ≠ "last list entry". | `srw-propagation`, `srw-tuning` |
| Internal contradiction: factors (5–8) drive the pre-element resize; entries 0/1 request the element's *internal* auto-resize. Stated once, unambiguously. | `srw-propagation` |
| Modes 1/2 need a **non-zero stored radius**; at a flat/waist/thin-lens input they yield a ~1e19 m mesh + `nan` FWHM → use mode 0 there; add the diagnostic. | `srw-propagation`, `srw-tuning` |
| Modes 1/2 relax **quadratic-phase** undersampling only; a tilted beam still aliases (`Δx ≲ λ/(2·slope)`). | `srw-propagation`, `srw-tuning` |
| `~0` centroid has ≥3 causes (auto frame, wrap landing at 0, tilt aliasing); add the two-point control (fix the deflecting element's output axis; rescale the mesh). | `srw-propagation`, `srw-tuning` |
| Tilt-aliasing row in the diagnostics table; the pitch bound now also in `srw-tuning`. | `srw-tuning` |
| Frame (12–16) is placed on the **deflecting element's** pp, entries mutually perpendicular, and verified to take effect. | `srw-propagation` |
| Entry `3` is per-element (a drift's 0–5 are modes; a focusing element's `1` is linear-phase). | `srw-propagation` |
| `set_optics(v, names, True)` is the **example/task-local** function, not `srwl_bl` API; the SRW-native intermediate plane is `v.op_rv = [i,j]` / `calc_wfr_prop(_rad_view=…)`. | `srw-scripting`, `srw-tuning` |
| `v.w_res`/`v.ws_res` recipe guards (`ws` on, `ne==1`) + imports. | `srw-scripting` |
| Provenance: `srw-scripting` + `srw-tuning` added to the must-keep list; must-keep folded into the extraction prompts; `_sources.json` `notes`. | `skill-maintenance`, `_sources.json` |
| Discipline de-duplicated: `research-loop` canonical; `research` carries a condensed copy. | `research-loop`, `research` |
| Contradiction **stopping rule** (after ≥2 independent setup checks pass, accept the disagreement as signal); baseline exempt from predict-first; "stop" made actionable. | `research-loop`, `research` |
| `frameProblem` requires a non-empty `lit.params.summary` (not just sources); `scout` records the summary and treats the final message as best-effort. | `hooks.ts`, `scout.md` |
| Test pins the scout step count; `index.ts` step fallback derives from `DEFAULT_STEPS`. | `config.test.ts`, `index.ts` |
| `srw-api` notes `set_orient`/`get_orient` are upstream at 4.2.1 while `set_orient_ang` is docs/provided. | `srw-api` |

## Settled (inherent)

| Item | Reason |
| --- | --- |
| `set_optics(v, names, True)` "invented" (reviewer called it a BLOCKER) | It is real — defined in the task's own `PlanarMirror_GaussianSrc.py:17` — but *script-local*, so the skill now says so. Not a fabricated SRW API. |
| Discipline is partly prompt-only (reviewer 1's core objection) | The gates are a separate subsystem; the two high-value artifacts (`lit.summary`; the model note) are now gated/documented. A full `model`/`expectation` gate is deferred, not rejected. |
| Duplication between the agent prompt and the auto-invoked skill | Both are always in context; one canonical + one condensed copy, kept in sync. |

## Open

| Item | Plan |
| --- | --- |
| Per-run `record({kind:"expectation"})` compared to the run log (reviewer 1 §3) | document now; gate in a later batch |
| `record({kind:"model"})` required before framing + after a contradiction (reviewer 1 §2) | document now; gate later (touches many `frameProblem` tests) |
| `basis: derived/assumed/measured` as a schema field on claim records | document now; schema later |
