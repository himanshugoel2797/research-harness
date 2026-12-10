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

## Settled (accepted as inherent — do not re-list unless disputed with evidence)

| Item | Reason it is inherent |
| --- | --- |
| `anchor_exempt` / no `external_reference` makes `cand_anchor`/`ref_anchor` vacuous | When `require_anchor` and an `external_reference` exist and it is *not* exempt, the verdict already forces a fresh anchor, so `hasAnchor` is true and the default never fires. It is only vacuous under an **explicit** exemption, which is the point of the escape hatch. |
| `hasSpec` opens on any pre-existing `*spec*.md` / `specs/` file | Only affects the **first** task (`hasCurrentSpec` uses the file fallback only when no PASS verdict exists). It is the bootstrap path that lets the architect write the spec file before recording it. |
| `freezeSpec` freezes spec *files*, multiple spec *records* allowed | A spec revision is a feature: the architect re-records to supersede. The file freeze stops silent edits by other roles. |
| `refuted` / `undetermined` pass without matching ref/anchor | That is the definition: `refuted` = the candidate is off (opposite direction, or off the reference for `direction:"any"`); it is not supposed to match. The oracle record already pins cmd/reference/freshness. |
| `dataHashes` misses config/env/cwd-read files | Cannot know what a program reads without sandboxing `open()`; pins argv files + the program itself (best effort). |
| shim denylist gaps | "Is this program agent code?" is undecidable in general; a versioned-interpreter regex + non-system-PATH rule is the honest best effort. |
| convergence is opt-in | A task with no refinement knob legitimately has no convergence study; the spec decides. When declared, order + shrink are now enforced. |
| held_out partition is substring-based | Cheap and catches the common nested-slice error; a general overlap test needs the split semantics. |
| poll reload fallback guesses when the sidecar is absent | The sidecar is written by the wrapper on normal exit and by the timer on timeout; it is absent only on an external SIGKILL, where a guess is all that exists. |
| every threshold is agent-set | `min_effect`, `tolerances`, `anchor.tol`, … are the spec's contract; there is no external Nature to set them. |
| provenance / logs / cache are agent-writable | The unconfined orchestrator has `shell`; a determined agent can forge. |

## Open

| Item | Plan |
| --- | --- |
| `min_effect` has no sanity bound | reject a `min_effect` far larger than the baseline scale (supported unreachable) |
| the checker is not told to stay out of the anchor | prompt: the anchor is run by architect/research, before the checker's oracle |
