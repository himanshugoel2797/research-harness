---
name: Research Loop
description: The general research process — frame (literature, gap, baseline, decomposition), spec, implement independently, validate, falsify, verify against real numbers, select, write up. Domain-agnostic.
---

Results are **verifiable** or they are worthless. The model is not the point; the
**fixture**, the **trusted reference**, and the **oracle** are. This is the process
for *any* task — the concrete domain only fills in the blanks.

Research is not "given a task, produce code". The hard half is **framing** —
reading the literature, finding the gap, reproducing the baseline, and decomposing
the problem — and it comes *first*. The harness gates it: no spec or code until a
`frame` is recorded.

The shape is how a working researcher actually moves: **frame → hypothesise → spec →
implement → validate → falsify → verify → write up.**

Scale the *depth* to the task, but never skip the frame: a small task does a quick
literature check and a one-line baseline, not a full survey.

## 0. Refine — understand the target, then frame

The most common failure is a well-grounded frame aimed at the **wrong task**. First
**restate the task** (`record({kind:"brief", params:{interpretation, success_criterion, open_ended}})`)
and **ask the user** (`question`, auto-recorded as a `query`; you must
`record({kind:"answer", params:{text}})` — an open question blocks the frame). Then:

- **Literature first** (`scout`): what is known, tried, failed, the SOTA, the
  **gap**. Cite it. It is the map of the method space — do it *before* the
  hypothesis, and return to it when stuck. A quick check counts; skipping does not.
- **Reproduce the baseline**: run the existing thing and reproduce its known
  number/behaviour on the real fixture, and **cite the run's `log_path` and the
  result** — the harness checks the log actually contains that number. **Replicate it**
  (≥2 seeds, `record({kind:"baseline",...})`) — you cannot improve what you have not
  reproduced; the baseline is the comparison anchor.
- **Hypothesis + falsification criterion**: a claim a run can kill, and what would
  refute it.
- **Decompose**: ordered milestones, smallest first, one method per axis.
- **Alternatives**: list the 2–3 candidate approaches you will weigh and why the pick
  wins — the loop should *search*, not just execute the first idea.

Read the code and the **existing examples/machinery** the work must fit (delegate a
fresh-context sweep to `explore`); the fixture comes from here. **Keep reading inside
the project** — a sibling folder with a previous attempt at the same task leaks the
method; read outside only deliberately, and say so.

First check the ground: is the project a git repo? The harness never `git init`s on
its own — if it isn't one, ask the user whether to init (attributable/diffable runs;
the state dir gets git-excluded). Init only on a yes.

Then, if the task is open-ended ("improve X"), ask the user 2–4 concrete questions
(`question`) before speccing: what kind of improvement? what must not change? the
success criterion and fixture? If you cannot ask, state the assumption. Enumerate
2–3 candidate approaches and justify the pick.

## 0b. Critique the framing, then confirm the target

Have `critic` attack the **framing** (right problem? right baseline/reference? best
alternative?), `record({kind:"critique"})`, and revise the frame if it moves the target.
Restate the refined target to the user and `record({kind:"target_confirmed"})`. The spec
is denied until the frame has both.

## 1. Spec (the contract), grounded in the frame

The spec (default `specs/<task>.md`, or the path the task names), via the
`architect`, must contain: **Goal**; **Task class** (`numeric | refactor | security
| ui | data | proof | literature` — selects the validation recipe); **Gap**;
**Hypothesis**; **Falsification criterion**; **Baseline** (the reproduced command +
number); **Decomposition** (ordered milestones); **Contract** (interfaces, files, a
**style anchor** — "follow `<existing file>`"); **Constraints**; **Definition of
done** (the oracle command); **Fixture**; **Reference** (the trusted ground truth,
not written by the solver; name its path and any withheld solution path);
**Properties**; **Tolerances** (with rationale). Record it with
`params.{task_class, files, reference, oracle_cmd, tolerances}` — the oracle is bound
to `oracle_cmd`.

## 2. Check in

Present the framed plan in 3–5 lines and get a yes before implementing. Then
`record({kind:"confirmed"})`.

## 3. How to tell if something is correct

Correctness is **not** resemblance. It is: run the **trusted reference** and the
candidate on the **identical fixture** and compare the quantities the reference
produces, within a stated tolerance. Then check the properties that are not
"matches the reference" (a cost bound, an error estimate, an invariance) on the
same fixture. Make every check **discriminating** — it must fail on a plausible
wrong solution. If there is no trusted reference, build one before implementing.

## 4. Implement — independently, from the spec

Delegate to `implementer` with the **spec, not the solution**. One milestone at a
time, cheapest first. It follows the style anchor and does not invent interfaces. On
a miss, change one thing and re-run the narrowest check; keep the passing attempt
with a one-line rationale.

## 5. Oracle — grounded numbers

Delegate to `checker` (independent; writes only verification scripts). It runs the
**baseline and the candidate on the same fixture** across **≥2 seeds**, reports
**mean ± spread**, and records **one produced run log per seed** so the spread is
*executed*, not typed. It adds property checks and a **negative control** (a run that
FAILS on a wrong/unchanged solution), and reports `ORACLE: PASS/FAIL` with commands
and numbers. Route the strongest applicable checks through the `validation` skill —
but only where the domain has them.

## 6. Falsify — independent cross-check, against alternatives

Have `critic` attack the result and demand the **independent cross-check**: an
analytic limit, or a *second* implementation (a same-code reference inherits shared
bugs) — and a comparison against the **baseline and the obvious alternatives**, not
just correctness. A claim that survives an adversary is the only claim worth keeping.

## 7. Verify — independent judgement

Delegate to `verifier` (read-only). It judges whether the oracle is *sound*
(grounded, discriminating), **checks the baseline was actually reproduced**, runs
null-world and tamper checks, re-runs, ends `VERDICT: PASS/FAIL`. A PASS or a
**refuted** result is done; `inconclusive` means replicate (more seeds) and re-verify.

## 8. Select and write up

Keep the attempt that passes; report the commands and the numbers. Have `drafter`
produce a short artifact whose claims link to the runs that produced them.

## Two general rules

- **Keep reading in the project; withhold the *solution*, not the project's own
  machinery.** For an independent replication, give the *problem* and the rigor
  bar; let the agent read the code and examples inside the project freely. A sibling
  folder with a previous attempt at the same task is not neutral — reading it hands
  over the method (the cost, the free parameter, the scheme).
- **Use the existing machinery / examples**, not a hand-rolled re-implementation.

## Discipline the harness enforces

- **Refine first**: no `frame` until a `brief` exists and your questions are answered;
  no spec until the framing has a `critique` and a user `target_confirmed` after the
  frame; **no implementation until the plan is `confirmed`**. The frame itself must be
  grounded (literature + gap + hypothesis + direction + baseline + decomposition, a
  `lit` note, a run whose argv matches `baseline.cmd` and whose log reports that number,
  and a replicated `baseline` record).
- `run` is argv-only; `run_tests` is cached; full logs are kept; provenance is
  appended.
- The verifier cannot edit; a confined subagent may only edit inside the project
  (the harness state dir is harness-owned); `implementer`/`checker`/`drafter` cannot
  write before a spec exists; `research` may spawn only the harness subagents.
- The verifier records a `verdict`; a recorded PASS (or a refuted result) is done.
- A PASS needs a fresh `oracle` with `params.cmd`, `params.reference`, `params.seeds`,
  `params.results`, and `params.logs` (≥2 each; `cmd` and `reference` must match the
  spec; distinct seeds and *produced* logs, one per seed, each log produced by `cmd`;
  each numeric result appearing **as a number** in its log; tolerance ≤ the spec's) —
  and the effect must beat the **combined** candidate+baseline spread in the stated
  `direction` (or reproduce within a stated tolerance). Replicate, don't pass on one seed.
- An `inconclusive` verdict replicates on the same frame; `max_attempts` (default 5)
  caps the loop, after which you must conclude or re-frame.
- A concluding `verdict` is **claim-aware and evidence-bound** (whether via the
  `verdict` tool or `record({kind:"verdict"})`): a fresh oracle on the *current tree*,
  its own `oracle_log`, a negative control that *actually failed*, and a
  `cross_check_log` on a **different command** whose log **reports the result** (an
  independent confirmation); `supported`
  beats the noise in `direction` (tolerance does not rescue an opposite effect),
  `refuted` is opposite/null, `inconclusive` is within the noise.
- State (frame + spec + status) lives in files, not in one context window.
