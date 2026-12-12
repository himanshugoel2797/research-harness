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

## Reasoning discipline — the part that is not delegation

The gates below enforce *rigor*; this enforces *thought*. Skipping it is why a run
loop "flails": lots of runs, no model. This section is canonical; the `research`
agent carries a condensed copy.

- **Predict before you run.** Before a run that tests the hypothesis, write the expected
  value from first principles **and the domain where it holds**, then **record it first**
  and **run second**: choose a `log_path` under the state dir (e.g. `.research/logs/pred.log`,
  so the log is not a tree change), `record({kind:"expectation",
  params:{log_path, expected, domain}})`, and pass that same `log_path` to `run` — the
  gate enforces `ts(expectation) ≤ ts(run)`. A run with no prediction is exploration; a
  run *against* a prediction is evidence. Compare, and record both. (The **baseline is not
  exempt**: predict it too — `tol` on the expectation and `baseline.expected` in the frame;
  a baseline that surprises you is a comprehension bug, not a discovery.)
- **A contradiction is a bug until proven otherwise — then it is signal.** When the
  system disagrees with the prediction, suspect the setup first and separate artifact
  from effect with **setup checks** — units, frame/coordinate convention, mesh &
  resolution, convergence, a control. **Stopping rule:** once ≥2 *independent* setup
  checks pass and the disagreement persists, accept it as physics and record it. Record
  the checks (in the model note); two checks that share a frame are not independent.
- **One change at a time; keep a written model.** Maintain a short running model of how
  the system behaves as `record({kind:"model", note})` — **record one before you frame**
  (the gate requires it): the mechanism, the quantities, the failure modes. When a run
  corrects it, **state the correction** and record a new model. Blind knob-tuning hides
  the cause.
- **Work the system stage by stage.** For a pipeline, verify each stage's inputs and
  outputs and what it does to the state — not only the final number.
- **Don't outsource thinking.** A subagent is isolation / fresh eyes / parallelism, not
  a smarter answer. When the plan is off-base — or the user says so — **stop spawning
  and re-derive by hand**; each spawn is one bounded, well-posed question.
- **Consolidate; don't flail.** Prefer one principled driver over many ad-hoc probes;
  retire superseded ones. Many near-duplicate scripts is a symptom — have a subagent write
  the driver; don't hand-roll throwaway files.
- **Waiting is free — don't busy-poll.** To wait for a background subagent, call **`yield`**
  — it blocks until a new provenance record appears (or ~30 s) and returns; one call replaces
  a `tail`/`ls` loop. For a long/`detach`ed `run`, call **`poll({log_path})`** (it blocks).
  Don't re-spawn a subagent that is still running. To **continue/repair** a subagent, pass
  its `sessionID` (else it is a fresh session). Trust the `record`ed artifact; batch small
  writes into one task.
- **Headless:** a non-interactive `question` call *errors* — that's expected; record your
  assumption as `record({kind:"answer", params:{text, assumed:true}})` and continue.
- **The gate message is the contract** — act on the denial; you rarely need the source.
- **Cautious claims.** Tag each claim with
  `record({kind:"claim", params:{text, basis:"derived"|"assumed"|"measured"}})` — the
  carrier the verifier reads. Don't assert a mechanism you have not tested;
  when two explanations fit, design the run that separates them. State the domain of
  validity and test its boundary.

The `model`/`expectation` records and the `claim` record's `basis` field are the durable
artifacts that keep this discipline checkable rather than in-context.

Read the domain skills *before* designing — they carry the model (units, invariants,
failure modes); apply them, don't rediscover them.

## 0. Refine — understand the target, then frame

The most common failure is a well-grounded frame aimed at the **wrong task**. First
**restate the task** (`record({kind:"brief", params:{raw, interpretation, success_criterion, open_ended}})`
— `raw` is the verbatim ask and is required) and **ask the user** (`question`, which
records both the question and the reply; `record({kind:"answer", params:{text}})` only if
the tool didn't — an open question blocks the frame). Then:

- **Literature first** (`recon`): what is known, tried, failed, the SOTA, the
  **gap**. Cite it. It is the map of the method space — do it *before* the
  hypothesis, and return to it when stuck. A quick check counts; skipping does not.
- **Map the problem** (`recon`): before the baseline, have `recon` record the parts, entry
  points, the exact reproduction command (`repro_cmd`), the quantities, and the intent
  `unknowns` (ask the user). `recon` does not run — so your baseline prediction precedes
  the first execution. The frame must carry the `recon` map, and `baseline.cmd` must be
  its `repro_cmd`.
- **Reproduce the baseline — and predict it first**: choose a `log_path`, record the
  `expectation` (and set `baseline.expected`), *then* run the existing thing and reproduce
  its known number/behaviour on the real fixture, and **cite the run's `log_path` and the
  result** — the harness checks the log actually contains that number and that your
  prediction matched it within `tol`. **Replicate it** (≥2 seeds, `record({kind:"baseline",...})`)
  — you cannot improve what you have not reproduced; the baseline is the comparison anchor.
- **Hypothesis + falsification criterion**: a claim a run can kill, and what would
  refute it.
- **Decompose**: ordered milestones, smallest first, one method per axis.
- **Alternatives**: list the 2–3 candidate approaches you will weigh and why the pick
  wins — the loop should *search*, not just execute the first idea.

Read the code and the **existing examples/machinery** the work must fit (delegate a
fresh-context sweep to `explore`); the fixture comes from here. **Keep reading inside
the project.** When the task says to clone/build a repo, **clone it into the project**
(`git clone <url> ./<name>`) and use that copy — don't hunt the machine for an existing
checkout or adopt one; search outside only if the clone fails, and treat a same-named
folder elsewhere as a *different* thing unless the task says to use it. A sibling folder
with a previous attempt at the same task leaks the method. Read outside only deliberately,
say what and why — reads outside are permission-gated, and a task's "don't read outside" wins.

First check the ground: is the project a git repo? The harness never `git init`s on
its own — if it isn't one, ask the user whether to init (attributable/diffable runs;
the state dir gets git-excluded). Init only on a yes; if you cannot ask, init is the safe default.

Then, if the task is open-ended ("improve X"), ask the user 2–4 concrete questions
(`question`) before speccing: what kind of improvement? what must not change? the
success criterion and fixture? If you cannot ask, state the assumption. Enumerate
2–3 candidate approaches and justify the pick.

## 0b. Critique the framing, then confirm the target

Have `verifier` attack the **framing** (right problem? right baseline/reference? best
alternative?), `record({kind:"critique"})`, and revise the frame if it moves the target.
Restate the refined target to the user and `record({kind:"target_confirmed"})`. The spec
is denied until the frame has both.

## 1. Spec (the contract), grounded in the frame

The spec (default `specs/<task>.md`, or the path the task names), via the
`research`, must contain: **Goal**; **Task class** (`numeric | resource | refactor
| security | ui | data | proof | literature` — selects the validation recipe); **Gap**;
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

The `implementer` builds the oracle (the `verifier` re-runs it independently). It runs the
**baseline and the candidate on the same fixture** across **≥3 seeds**, reports
**mean ± spread**, records **one produced run log per seed** *and* the **reference
executed per seed** so parity is *executed*, not typed. It adds property checks and a
**negative control** (the oracle failing on a wrong/unchanged solution, via a flag so
the tree stays constant), and reports `ORACLE: PASS/FAIL` with commands
and numbers. Route the strongest applicable checks through the `validation` skill —
but only where the domain has them. Correctness is bound to the spec's **external
anchor** (a pre-existing program the harness runs and machine-reads) on held-out data.

## 6. Falsify — independent cross-check, against alternatives

Have `verifier` attack the result and demand the **independent cross-check**: an
analytic limit, or a *second* implementation (a same-code reference inherits shared
bugs) — and a comparison against the **baseline and the obvious alternatives**, not
just correctness. A claim that survives an adversarial check is the only one worth keeping.

## 7. Verify — independent judgement

Delegate to `verifier` (independent). It judges whether the oracle is *sound*
(grounded, discriminating), **checks the baseline was actually reproduced**, runs
null-world and tamper checks, re-runs, ends `VERDICT: PASS/FAIL`. A PASS or a
**refuted** result is done; `undetermined` means replicate (more seeds) and re-verify.

## 8. Select and write up

Keep the attempt that passes; report the commands and the numbers. Write a short artifact whose claims link to the runs that produced them.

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
  `lit` note, a `recon` map, a `model` note by `research`, a **pre-run `expectation`**
  predicting the baseline, a run whose argv matches `baseline.cmd` and
  whose log reports that number, and a replicated `baseline` record).
- `run` is argv-only; `run_tests` is cached; full logs are kept; provenance is
  appended.
- The verifier writes only verification scripts; a confined subagent may only edit inside
  the project (the harness state dir is harness-owned); confined subagents cannot write
  before a spec exists (`research` is exempt, so it can do env setup and write the spec);
  `research` may spawn only the harness subagents.
- The verifier records a `verdict`; a recorded PASS (or a refuted result) is done.
- A PASS needs a fresh `oracle` with `params.cmd`, `params.reference`, `params.seeds`,
  `params.results`, `params.logs` (≥3 each; `cmd` and `reference` must match the spec;
  distinct seeds and *produced* logs, one per seed, each log produced by `cmd`; each
  numeric result appearing **as a number** in its log; tolerance ≤ the spec's) **and the
  reference executed per seed** (`params.reference_results` + `params.reference_logs`) —
  and the effect must beat **max(noise, min_effect)** in the stated `direction`. The
  candidate must also match the spec's **external anchor** (run via `anchor` by a role
  other than the implementer's, a pre-existing program, machine-read, after the spec and
  predating the oracle). Replicate, don't pass on one seed.
- The `verdict` records **`parity`** (`match`/`diverge`) and a **`claim`**
  (`supported`/`refuted`/`reproduced`/`undetermined`); the gate forces the claim from
  the evidence and computes `pass` from the matrix — `supported`/`reproduced` need
  `parity:"match"`; a `diverge` is an overturn (candidate sides with the anchor, the
  reference does not); a directional `refuted` needs the candidate to match the
  reference (a buggy candidate is not a refutation). A *sound* `refuted` is a valid
  terminal; `undetermined` (with `seeds_needed`) is honest when the noise floor exceeds
  `min_effect`, and keeps the frame. `max_attempts` caps `undetermined` verdicts per
  frame.
- `run` is argv-only and **blocks** (default 600 s cap, override with `timeout_s`); for
  a long/HPC job use `run({detach:true})` then `poll` (the record is written once, at
  poll, with a real exit code).
- State (frame + spec + status) lives in files, not in one context window.
