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

### Batch 3 (re-sweep residue)

| Item | Where |
| --- | --- |
| `lit.summary` gate made content-bound: `summary` must be on the **same** `lit` record as `sources` (not a separate record); test added. | `hooks.ts`, `hooks.test.ts` |
| The three durable artifacts are now **documented** (not merely deferred): `record({kind:"model", note})`, `record({kind:"expectation", params:{log,expected,domain}})`, `basis:"derived"\|"assumed"\|"measured"`. | `research-loop`, `research` |
| "Setup check" defined; the stopping rule requires **independent** checks and recording them (two sharing a frame are not independent). | `research-loop` |
| Discipline sync enforced by a test (both copies must carry every rule + record syntax). | `plugin/skills.test.ts` |
| `index.ts` fallback de-duplicated (dropped the dead `DEFAULT_STEPS[id]` term). | `index.ts` |

### Batch 4 (re-sweep residue)

| Item | Where |
| --- | --- |
| **Gate the `expectation` record** (reviewer 1's load-bearing item): a verdict now requires a fresh `expectation` whose `expected` number appears in a produced run log, and that **precedes** its run (predict-before-run). | `tools.ts` (`expectationProblem`), tests, `scripts/eval/e2e.ts` |
| `expectation` param named `log_path` (matches `prediction`/`anchor`/`fit`), distinguished from the held-out `prediction`. | `research-loop`, `research` |
| Domain: the wrap pitfall says "at the drifting element (or upstream)", not "upstream"; mode 1 (moments) vs mode 2 (stored radius); the flat-input mesh is `1e10`–`1e19`. | `srw-tuning`, `srw-propagation` |
| Domain D1: the frame "fixed axis ⇒ lab displacement" is softened — confirm **end-to-end**, a minimal low-level run can read ~0 for both. | `srw-propagation` |
| `srw-api` added to `hand_edited`/`notes`/must-keep. | `_sources.json`, `skill-maintenance` |
| Minor: mode-0 caveat, positional-list pitfall restored, `srw-scripting` example shows a subset, "Three things", diagnostics order, "records + tag". | skills |

### Batch 5 (re-sweep residue)

| Item | Where |
| --- | --- |
| `run` accepts an optional `log_path`; the expectation gate enforces **precedence** (`ts(expectation) ≤ ts(cited run)`) — real predict-before-run, not just existence. Tests added. | `tools.ts`, `exec.ts`, `tools.test.ts`, `scripts/eval/e2e.ts` |
| `expectationProblem` validates `expected` is finite first. | `tools.ts` |
| Skill wording: choose a state-dir `log_path`, record the expectation, then run (precedence). | `research-loop`, `research` |
| Domain: `srw-tuning` "physics must appear" aligned with the frame caveat; flat-input mesh `1e10`–`1e19` in the table; mode-1 "or a non-zero stored radius"; "drops the final post-entry". | `srw-tuning`, `srw-propagation` |
| `skills.test.ts` anchors include `log_path`; `_sources.json` `notes` names the `srw-api` edit. | tests, `_sources.json` |

### Batch 6 (final)

| Item | Where |
| --- | --- |
| `execCapture` (and the detach branch) create the log's parent dir, so a caller `log_path` outside `logDir` doesn't lose the run (ENOENT). | `exec.ts`, `tools.ts` |
| `expectationProblem` validates *any* expectation (not only the last) and matches the **last** run for a reused path. | `tools.ts`, test |
| Domain cosmetics: `srw-tuning` mirrors the mode-1 stored-radius condition; flat-input band `1e9`–`1e19`. | `srw-tuning`, `srw-propagation` |

### Batch 7 (close the OPEN items)

| Item | Where |
| --- | --- |
| **Gate the `model` record**: `frameProblem` requires a `model` note by `research` before the frame; skills instruct recording it. Test added; helpers/eval updated. | `hooks.ts`, `research-loop`, `research`, tests, `scripts/eval/e2e.ts` |
| `basis` settled as a documented labeling convention (no gate) — it is a tag, not a checkable ordering/grounding fact. | `research-loop`, `research` |

### Batch 8 (batch-7 residue)

| Item | Where |
| --- | --- |
| Model gate gains the freshness bound `ts(model) ≥ afterTs` (a re-frame after a refutation needs a *fresh* model); re-frame test updated. | `hooks.ts`, tests |
| `basis` is now actually consumed: `drafter`/`verifier` read the tag. | `drafter.md`, `verifier.md` |
| Frame-requirement summaries list the `model` note; stale ledger row fixed. | `research-loop`, `research`, this ledger |

### Batch 9 (final carrier)

| Item | Where |
| --- | --- |
| `basis` gets a concrete carrier: `record({kind:"claim", params:{text, basis}})`; drafter/verifier read it; sync test anchors it. | `research-loop`, `research`, `drafter.md`, `verifier.md`, `skills.test.ts` |

### Batch 10 (skills were invisible / never loaded)

| Item | Where |
| --- | --- |
| **Fix:** OpenCode's `autoinvoke` only *lists* a skill (never loads the body); the plugin set it `false` for all but two, hiding the SRW skills. List every skill + inject the relevant bodies per agent. | `skills.ts` (new), `index.ts`, tests |
| Reconciled the injected `research-loop` §0 with the gate: `brief` example now carries `raw`; the `question`/`answer` line matches. Sync test extended to `raw`. | `research-loop`, `skills.test.ts` |
| Removed the dead `AUTOINVOKE_SKILLS`; assert `INJECT_BY_AGENT` dirs resolve; behavior-test `registerSkills`. | `skills.ts`, `skills.test.ts` |

### Batch 11 (clone into the project; nested-repo treeHash)

| Item | Where |
| --- | --- |
| R9: "clone it into the project and use that copy; don't hunt the machine" (both copies, anchored). | `research`, `research-loop`, `skills.test.ts` |
| **Fix:** `treeHash` (git branch) recurses into a nested repo — untracked (`?? srw/`) **or** a committed gitlink (` M srw`) — via `fsTreeHash`, so edits inside a clone invalidate the hash (else the oracle/cache staleness checks go blind). Test covers both. | `exec.ts`, `exec.test.ts` |
| Restored the dropped "reads outside are permission-gated; a task's don't-read-outside wins" clauses; mirrored the escape/fallback clause. | `research`, `research-loop` |

## Settled (inherent)

| Item | Reason |
| --- | --- |
| `set_optics(v, names, True)` "invented" (reviewer called it a BLOCKER) | It is real — defined in the task's own `PlanarMirror_GaussianSrc.py:17` — but *script-local*, so the skill now says so. Not a fabricated SRW API. |
| The discipline is partly prompt-only (reviewer 1's core objection) | `lit.summary`, the `expectation` record (with precedence), and the `model` note are all gated; `basis` is a documented label. |
| Duplication between the agent prompt and the auto-invoked skill | Both are always in context; one canonical + one condensed copy, now kept in sync by `plugin/skills.test.ts`. |
| The `expectation` gate enforces *ordering*, not prediction *content* (reviewer 1 D1; widened slightly by the last-run match, N1) | `expected` is checked finite + present in the cited run's log; whether it relates to the hypothesis (or differs from the observed) is the agent's job. A deliberate post-hoc prediction laundered by a cheap re-run passes — acceptable. |
| `basis` is a label, not gated | `derived`/`assumed`/`measured` is a self-declaration with no independent check; documenting it (and having the drafter/verifier read it) captures the value without a gate. |

## Open

| Item | Plan |
| --- | --- |
| In-flight frames whose `lit`/`model`/`expectation` predates the gates | re-record the `lit`/`model`/`expectation` (or frame); no auto-migration |

## Conclusion

Three adversarial `general` reviewers (domain, scientific-process, consistency), run
over nine batches with a complete-list protocol, independently converged on **satisfied —
stop** (final `2567ec4`). The domain reviewer reproduced the decisive SRW behaviours by
experiment (pre-element resize; only the final post-entry can't fix a wrap; the modes-1/2
flat-input trap; the 45° frame control) and disproved the first draft's "last element"
rule; the process reviewer forced the three discipline gates (`lit.summary`,
precedence-enforced `expectation`, `model`); the consistency reviewer caught the
script-local `set_optics` nuance and the post-hoc-gate loophole. Later batches closed the
OPEN items and gave `basis` a carrier (a `claim` record). A fresh-agent validation using
only the skills reproduced the model, the `2δL`/`2δq` prediction with its domain, and the
element-by-element mesh plan, and judged every failure mode R1–R7 avoided.

**Later (found after the loop): R8** — OpenCode's `autoinvoke` flag only *lists* a skill,
never loads the body; the plugin set it `false` for all but two, hiding the SRW skills from
the model. Fixed (list every skill; inject the relevant bodies per agent), reviewer-hardened,
and recorded in `docs/srw-study-postmortem.md`.

**Later: R9** — the agent searched the machine for an existing checkout instead of cloning
into its project. Fixed ("clone it into the project and use that copy"), which exposed and
fixed a `treeHash` blind spot for a nested clone (untracked *or* committed gitlink) that
would have silently defeated the staleness/cache checks.

**Later: R10** — `research` had no `edit` but did have `shell`, so the prompt's "file changes
go through subagents" was *unenforced*: a process can write any file. The study run wrote
~35 `cat > x.py <<EOF` scripts plus `sed -i` edits via `shell` and never invoked the
implementer/checker at all — so the spec/independence machinery was bypassed and every file
was hand-authored. Fixed (the user's call): remove `shell` from `research` and deny an
*inline* shell through `run` (`run sh -c …`), so **research executes, subagents write** is now
true. A shell *script file* (`run bash ref.sh`) stays allowed — a task's trusted baseline may
itself be a shell script, and the frame gate needs to run it. Enforced in `roles.ts` +
`hooks.ts`, pinned by tests.

`validate` OK, 192 tests, coverage ~94%, eval 4/4. The only residue is the accepted
`expectation`-content note and the in-flight migration note.

**Later: R11 — a fresh 6-reviewer sweep, and a comprehension gate.** With R1–R10 closed, a
*family of six fresh adversarial reviewers* (loop consistency, escape hatches, cognitive
load, delegation, rigor, redundancy) was run — all six returned *not satisfied*, finding
real defects the earlier in-session reviewers had missed. The headline: the write-block was
meant to force *study*, but the researcher still ran before it understood the problem, and
the frame's one binding (baseline) could be satisfied post-hoc. An adversarial plan review
then iterated the fix to agreement. Landed:
- **`argvMatches`** matched a whitespace-joined string, so any `cmd` with a space-containing
  arg (e.g. `python -c "…"`) never matched its run argv — a *silent frame blocker*. Fixed to
  match the argv array (`cmdTokens`); regression test.
- **`recon`** role: pre-frame, project-confined (`repro/`), read+edit but **not `run`** — it
  maps the problem and names `repro_cmd`. Closes the pre-frame writer deadlock *and* gives
  the study phase a hand.
- **Falsifiable comprehension gate:** the frame now requires the `recon` map (agent-checked,
  `baseline.cmd == recon.repro_cmd`) **and a pre-run `expectation`** predicting the baseline,
  matched with `logConfirms` within a non-vacuous `tol`, mirrored by `baseline.expected`.
  Typing a number you must match is comprehension; a typed `components` field is not.
- **`adversary`** role + gate: the independent cross-check must come from a role other than
  implementer/checker/verifier.
- `research` now also denies an *inline* interpreter command (`run python3 -c …`); a script
  file or `python -m <module>` stays allowed.
- eval drives recon→prediction→run→frame on a real program (no `sh -c`); docs de-drifted.

`validate` OK, 194 tests, eval 4/4. The re-run of the study is the field test.


**Later still: R12 — strip the harness (the mirror-task run exposed the plumbing as the cost).**
After a full field run of the mirror task, the defects were overwhelmingly *plumbing* (not
science): the treeHash whole-tree staleness made the checker re-run the entire oracle three
times for adding a test script; the property model was one-sided so an exponent of −0.6 "passed"
a spec that said "≈2"; the orchestrator had to re-task the implementer to emit the oracle's
required property lines; env setup was frame-gated (a bootstrap circularity); the record schema
was undiscoverable. The method held up; the plumbing was the tax. Landed (commit `d658394`):

- **10 agents → 4.** `research` (primary) frames, specs, orchestrates, writes the report;
  `recon` merges scout+explore (literature **and** system map, one shot); `implementer` writes
  the solution **and the oracle**; `verifier` merges checker+adversary+critic (independent
  re-run + different-method cross-check + falsify + verdict). Deleted architect/scout/checker/
  adversary/critic/drafter.
- **`research` gets `edit`/`write`/`shell`.** No more "every write is a subagent"; the
  env-setup circularity is gone (it was the *implementer* being frame-gated). The frame/spec/
  confirm write-gate now applies to subagents only; `recon` is exempt (authors the reproduction).
- **treeHash staleness → containment.** A run is stale only if a file it recorded changed or
  vanished; **adding** a file is free (`exec.treeManifest`/`treeStale`, a `tree_files` manifest
  on records). Kills the re-run cascade.
- **Inline `-c`/`-e` allowed again** (drop the run-shell deny).
- **Two-sided properties** `{name,target,tol}` so a target property can fail; `record` kind
  whitelist; the implementer self-checks the spec's Definition of done before finishing.

`validate` OK, 199 tests, build OK, eval 4/4.
