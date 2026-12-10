# Review adjudication ledger

Purpose: stop the batch-fix / re-verify loop from re-litigating settled points.

The adversarial reviewers are asked for a *complete* ranked list each sweep. Without
a shared record of prior decisions they re-derive the whole backlog every time, so an
item that was deliberately accepted shows up as `[fixable]` forever — and when two
reviewers disagree (one `[fixable]`, one `[inherent]`) an unadjudicated fix bounces.

**Protocol.** Each sweep prompt carries this ledger and asks the reviewer to report
only: (1) **NEW** items, (2) **DISPUTED** settled items (with a concrete
counterexample), (3) a one-line confirm of the rest. A `SETTLED` item is closed
unless a reviewer disputes it with evidence.

Statuses: `FIXED` (code changed, test added) · `SETTLED` (accepted as inherent, with
a reason) · `OPEN`.

## Structure (post-loop review)

Cruft removed after reviewing the whole loop — cases where a claim was taken
literally instead of the structure being revised:

| Was | Now |
| --- | --- |
| `anchor` tool on `research`/`architect`/`checker`/`critic`/`verifier`, but the gate needs it by a non-checker role before the oracle — so the checker's use self-rejected and the verifier's was ignored | `anchor` only on `research` + `architect` (the pre-oracle, non-oracle roles) |
| the anchor predate + role gate duplicated (and drifted) between the oracle-record path and the verdict | one `anchorBindingProblem` helper, used by both |
| `isPassVerdict` and `isDoneVerdict` were the same predicate; `refutedAfter` re-checked what `lastDone` already encoded | one `isDoneVerdict`; `frameAfter` is just `frame >= lastDone` + grounded |
| `held_out` partition guessed a header from content (3 iterations) | the spec **declares** `held_out.header: true/false` |
| `min_effect` had a bogus lower bound | upper bound only (tiny values just need more seeds) |
| dead `cache.__runs` counter (per-task counting reads provenance) | removed |
| checker/critic/verifier docs said "run the anchor" | roles + prompts agree the anchor is `research`/`architect` |
| `inconclusive` was a legacy alias that duplicated `reproduced` (evidence) and `undetermined` (frame-keeping) | dropped — claims are `supported`/`refuted`/`reproduced`/`undetermined` |
| the free-text `cross_check` verdict field was stored but never read | dropped (the gate uses `cross_check_log`) |
| `out_of_scope` was computed inline (re-reading provenance) in the verdict tool only | one `outOfScopeFiles` helper; also recorded by `record({kind:"verdict"})` |
| `record({kind:"verdict"})` stored a *different record shape* than the `verdict` tool | both store the same flat fields |
| the effect "noise" was `std` (size-invariant), so replicating did nothing | it is the **standard error** of the difference (∝1/√n), so more seeds tighten the floor — with a test proving replication resolves an underpowered result |
| the cross-check could be a relay (`echo <mean>`) while the anchor couldn't | the cross-check must be a computing program (`cmdRelaysValue`) |
| the `diverge` path, `reference_source` path, `poll` reload fallback, convergence binding, `run_tests` cache/force, the auto-approver, `readLog`, hook wiring — untested | covered; line coverage 92%, CI gate at 90% |
| cost gate checked reference runs too (so an unmeasured reference failed `max_rss_kb`) | checks the *candidate* seed runs (the budget is about the solution) |
| `ref_source` data re-check used a full-length hash and didn't PATH-resolve the program — broken, untested | `.slice(0,16)` + `programPath`, like the anchor check |
| `verdictProblem` was a 333-line monolith | split into stages: `oracleGate`, `effectProblem`, `predictionProblem` (verdictProblem now 143) |
| reference independence was a regex with no override | the architect may declare `params.reference_independent: true` (the regex is the default) — the `held_out.header` pattern |

## Class audit: gates that didn't gate, measures that didn't measure

The recurring theme. Each was fixed to actually feed the outcome, or explicitly
accepted as a signal:

| Item | Was | Now |
| --- | --- | --- |
| effect `noise` | `std` — size-invariant, so replication was inert | **standard error** (∝1/√n) |
| effect threshold | 1 SE (~32% false positive on a null) | 2 SE (~95%) |
| deterministic seeds (spread 0) | `noise=0`; the seeds were decorative | falls back to the oracle's **declared** tolerance floor |
| `seeds_needed` | scaled from `minSeeds` | scales from the *current* n |
| cross-check | could be `echo <mean>` (a relay) | must be a computing program |
| cross-check | could be the candidate's own code | flags a cross script that imports a candidate module |
| `maxAttempts` message | "record a concluding claim" (impossible — the evidence forces `undetermined`) | "re-frame (resets the budget)" |
| `run_tests` `measure` | peak RSS never recorded on some hosts | test guarded on `/usr/bin/time`; runner container fixed |

Accepted (recorded, not a code gate): `out_of_scope` (the verifier prompt acts on it);
`metrics`/`outputs`/`note`/`hardware`/`source` (human provenance, no evaluator).

## Semantic gates (fresh-review response)

Three fresh reviewers (no shared context) converged: the harness enforced *structure*
well but the load-bearing *semantic* claims were regexes or strawmen. Code checks the
substrate; the meaning needs a reader. Response — the **verifier** (a different session)
makes the judgment, and the gate requires it:

| Was | Now |
| --- | --- |
| reference "independent" ← a module-name regex | the verifier **attests** `reference_independent` (regex stays a default veto) |
| anchor "external" ← a denylist | the verifier attests `anchor_external` |
| negative control "a wrong solution" ← nothing | the verifier attests `control_valid` |
| log "reports the result" ← a tag scan | the verifier attests `log_confirms` |
| "the verifier re-ran the oracle" ← prose | the verdict requires a `run` by the verifier of `oracle_cmd`, *after* the oracle |
| "property checks" ← prose only | `spec.params.properties: [{name,max}]`, checked separately from `cand≈ref` |

A positive verdict now requires the `attest` (all true) and the verifier's own re-run.
The regex heuristics remain as default vetoes the attestation can override.

**Round 2 (fresh reviewers, re-review):** "relocated, not closed." Fixes: the
attestation now *actually overrides* the reference heuristic (the regex consults it, so
a verifier who read the reference is not rejected by a regex); `anchor_external` is
required only when an anchor exists; the re-run must now **exit 0 and reproduce the
oracle's mean in its own log** (was a prefix token); `attest` is required for *every*
verdict (a `refuted` asserts `cand≈ref` too); `properties` gets a vacuity guard, is
read across seed logs, and `record({kind:"verdict"})` persists the `attest`; and the
`answer`-`via` regression (the headless escape was broken) is fixed.

**Round 3 (remaining concrete items):** `limits.vacuous_factor` (default 1e7) makes the
vacuity scale configurable per problem; `models.verifier` (existing `models` map) lets
the verifier be a *different model*, so the independent read isn't the same model; the
verdict now uses the **current** spec/frame (after `lastDone`), matching the edit gate;
`task_class` is validated and a `resource` task must declare `properties`.

**Round 4 (round-3 residue):** `task_class` enum now matches the documented list (a
documented class was being rejected) + `resource` documented; the reference regex is
*alive* again — `reference_independent` is optional in the attest (omit → the regex
decides; `true` → the verifier overrides); the cross-check-import veto consults the
attest too; the re-run selects the *last successful* run (order-insensitive; a
`cached_pass` has no exit code); the oracle-record gate uses the *current* spec (no
drift); `properties` gains a `baseline` (a real cut, not just a ceiling); the attest
schema description and the `models.verifier` doc are accurate.

**Round 5 (round-4 residue):** the reference now has a relay guard (seed-aware, so a
per-seed reference isn't false-flagged); `attest.reference_independent: false` is a real
veto (was a no-op) and the schema `required` matches the gate; the re-run must be a real
`run` (not a cache hit) whose *own* log reproduces the mean; `properties.baseline` is
validated and is a real cut (`val < baseline`).

**Round 6 (round-5 residue — "wrong-referent comparison"):** the reference relay guard
now checks each reference run against *its own* per-seed result (not the mean), so a
per-seed relaying reference is caught; `properties.baseline` must appear in a produced
log (it is measured, not just typed) and the vacuity guard targets the baseline; the
`validation` skill documents `resource`.

**Round 7 (round-6 residue — "vacuity-guard referent"):** the property vacuity guard now
guards the *binding* bound with the scale floored at 1, so a tight `max` beside a large
`baseline`, or a cut to zero, is not false-rejected; `baseline` is mandatory for a
`resource` property. The adversarial reviewer's read: *"if those two edits land, further
review rounds are arguing about the floor."*

**Round 8 (final):** the property `baseline` must now appear in the frame's *reproduced*
baseline run log (not just any candidate log), and the vacuity scale points at the
baseline. Adversarial + consistency: **"this is the inherent floor; stop."**

## Conclusion

After 8 rounds the three reviewers converged and **confirmed the inherent floor — stop**.
The fixable surface shrank each round (structure-vs-meaning → typed comparison anchor →
wrong-referent comparison → vacuity-guard referent → live-guard scale) to nothing. The
floor, identical in every round:

- the **verifier is an LLM** — the `attest` booleans are a judgment a regex cannot make
  (mitigated by `models.verifier` so it can be a *different* model);
- **numbers are agent-typed** and validated by substring presence in an agent-written log;
- **thresholds are the agent's contract** (`min_effect`, `tolerances`, `vacuous_factor`);
- **provenance is agent-writable**;
- there is **no external Nature** — only a reader.

## Patterns checked (from the review history)

| Pattern | Status |
| --- | --- |
| a gate that cannot change the outcome | unified the vacuity guards; checked for dead branches |
| a measure recorded but unused | fixed (`noise`); accepted as provenance (`hardware`/`metrics`/`outputs`/`note`/`source`) |
| an invariant asserted in prose, not enforced | checked: oracle authorship + `alternatives` remain prose (inherent); anchor/predates/cross-check now enforced |
| a heuristic with no override (unescaped false-reject) | fixed: `allow_relay`; others have `shim`/`reference_independent`/`held_out.header` |
| "not measured" confused with "measured zero" | fixed: `duration_s`, and spread 0 → declared floor |
| a silent skip (optional check passes when input absent) | fixed: `max_seconds` now requires `duration_s` |
| a `?? true` default making a check vacuous | checked — the remaining ones are under explicit exemptions |
| an untethered magic constant | unified to one named `VACUOUS` bound, tied to the observed noise |
| two gates that can contradict | fixed earlier (`isDoneVerdict`/`lastDone`; the checker anchor fallback) |
| a terminal state that can't be exited | fixed: the `maxAttempts` message now says "re-frame" |

## Fixed

| Item | Commit |
| --- | --- |
| anchor must predate the oracle; re-run can't self-defeat | `a1dc606`, `7559d16` |
| anchor / oracle role independence (bound anchor) | `a1dc606`, `174b7ca` |
| anchor + reference program content-hashed (incl. bare PATH) | `7559d16`, `174b7ca` |
| detach writes a real exit-code sidecar; poll reads it; timeout writes 124 | `a1dc606`, `7559d16` |
| `maxAttempts` bounds only the undetermined loop | `a1dc606` |
| `run_tests` cap is per-task, not per-session | `a1dc606` |
| oracle record uses the verdict's minSeeds floor | `42389b5` |
| `direction:"any"` gets a refuted path | `28c3e4b` |
| convergence must shrink; points ordered by knob | `8758c3e`, `734f509` |
| held_out must be a partition (substring containment) | `174b7ca` |
| optional `max_seconds` / `max_rss_kb` budget gate | `7559d16`, `174b7ca` |
| versioned interpreters (`python3.11`) detected as shims | `174b7ca` |
| end-to-end eval harness in CI | `7559d16` |
| min_effect sanity bound (both sides) | `93a9f15` |
| checker told the anchor belongs to another role; oracle record enforces it | `93a9f15` |
| anchor *record* path pins its program (argv[0]) too | `93a9f15` |
| `run_tests` gains `measure` and records peak RSS | `93a9f15` |
| poll re-enforces the timeout after a reload (timer lost) | `93a9f15` |
| `undetermined` no longer advances `lastDone` (keeps the frame) | `93a9f15` |
| held_out partition catches shared lines, not just containment | `93a9f15` |
| eval harness drives run/anchor/poll, not hand-written records | `93a9f15` |
| directional `refuted` requires the candidate to match the reference | `2fbda89`+ |
| `min_effect` has only an upper bound (no lower — more seeds handles tiny) | `2fbda89`+ |
| `isDoneVerdict` excludes `undetermined` (gate agrees with the frame rule) | `2fbda89`+ |
| `run_tests` cache key includes `measure` | `2fbda89`+ |
| held_out shared *header* line is not an overlap | `2fbda89`+ |
| eval drives the permission hook (frame/spec gate) | `2fbda89`+ |
| `isWithinWriteRoots`: an absolute write-root = the root now allows subdirs | `2fbda89`+ |
| `hasSpec` no longer opens the code gate on a stray spec *file* — a spec must be recorded | `2fbda89`+ |
| a `refuted`'s `parity` must match the candidate-vs-reference numbers | `2fbda89`+ |
| `isDoneVerdict` needs a *sound* refutation (`pass`) to be terminal | `2fbda89`+ |
| held_out partition declared via `header:true/false` (no content heuristic) | `e905c7a` |

## Settled (accepted as inherent — do not re-list unless disputed with evidence)

| Item | Reason it is inherent |
| --- | --- |
| `anchor_exempt` / no `external_reference` makes `cand_anchor`/`ref_anchor` vacuous | When `require_anchor` and an `external_reference` exist and it is *not* exempt, the verdict already forces a fresh anchor, so `hasAnchor` is true and the default never fires. It is only vacuous under an **explicit** exemption, which is the point of the escape hatch. |
| `hasSpec` opens on any pre-existing `*spec*.md` / `specs/` file | *(fixed — see Fixed: a spec must be recorded; the drafter still uses `hasSpec`.)* |
| `freezeSpec` freezes spec *files*, multiple spec *records* allowed | A spec revision is a feature: the architect re-records to supersede. The file freeze stops silent edits by other roles. |
| `undetermined` is a waypoint, not a terminal | An underpowered result keeps the frame and the gate nudges to replicate; `maxAttempts` bounds the loop and the message says to re-frame or conclude. |
| cross-check "different command" is basename-based | A renamed copy of the oracle passes; detecting "same method" needs semantics. |
| `logConfirms` falls back to the last number when untagged | A tagged match is preferred; the fallback is the last resort. |
| `referenceImportsCandidate` matches the module name anywhere in the file + fixed extensions | A text scan cannot resolve a real import graph. |
| `cmdRelaysValue` false-rejects a computing program whose numeric arg equals its output | Distinguishing "computes" from "relays" is undecidable; the relay check is conservative. |
| `source` citations are free text | No resolver for arbitrary sources. |
| the negative-control failure falls back to a text marker when there is no numeric exit | Exit code is authoritative; the marker is the fallback for hand-appended records. |
| `refuted` / `undetermined` pass without matching ref/anchor | A directional `refuted` requires cand≈ref and ref≈anchor (a buggy candidate is not a sound refutation); `undetermined` stays open (correctness not yet claimed). |
| the held-out `truth` is agent-declared (typed in the spec, printed by a run) | Anti-overfit reduces to "the declared number appears in a produced log"; there is no external authority for it. |
| the anchor `parse` regex is agent-authored and multi-values are averaged | The anchor is filtered/aggregated by the agent; a single external source isn't asserted. |
| oracle authorship (checker ≠ implementer) is prose | The gate checks the reference path, not who wrote the oracle script; the implementer holds `edit`. |
| `alternatives` is a frame field, not a branch | Nothing compares the alternatives; the first idea can win unopposed. |
| `out_of_scope` is recorded but no gate reads it | Informational; the verifier prompt acts on it. |
| the completion "gate" is a nudge (`session.prompt`), not a block | A session can end with no PASS; the harness only prompts. |
| `seeds_needed` is a first-order estimate from the sample's own noise | A power number built on the underpowered sample; the gate requires the agent to state ≥ it. |
| the convergence study is transcribed; the verdict never re-derives it | Re-deriving would re-run the candidate at each knob; the gate checks order + shrink + that the numbers are in a produced log. |
| the `refuted` parity check guards a field that doesn't enter `pass` | It rejects a contradictory `parity` input; cheap. |
| the tolerance is the agent's contract | The vacuity guard is the sanity bound; a loose contract is the agent's choice. |
| `dataHashes` misses config/env/cwd-read files | Cannot know what a program reads without sandboxing `open()`; pins argv files + the program itself (best effort). |
| shim denylist gaps | "Is this program agent code?" is undecidable in general; a versioned-interpreter regex + non-system-PATH rule is the honest best effort. |
| convergence is opt-in | A task with no refinement knob legitimately has no convergence study; the spec decides. When declared, order + shrink are now enforced. |
| held_out partition is substring-based | now also flags shared lines; a general overlap test still needs the split semantics. |
| poll reload fallback guesses when the sidecar is absent | the sidecar is written on normal exit and on timeout; `poll` now also re-enforces the timeout after a reload. A guess remains only for an external SIGKILL. |
| every threshold is agent-set | `min_effect`, `tolerances`, `anchor.tol`, … are the spec's contract; there is no external Nature to set them. |
| provenance / logs / cache are agent-writable | The unconfined orchestrator has `shell`; a determined agent can forge. |

## Open

| Item | Plan |
| --- | --- |
| `sbatch` without `--wait` resolves as soon as submission returns | documented; inherent |
| `run_tests` / `poll` on a non-Linux host can't record RSS | documented; inherent |
