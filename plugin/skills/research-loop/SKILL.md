---
name: Research Loop
description: The general research process — reconnoitre, pin the scope, ground the problem in a fixture and a trusted reference, implement independently, validate, falsify, verify against real numbers, select, write up. Domain-agnostic.
---

Results are **verifiable** or they are worthless. The model is not the point; the
**fixture**, the **trusted reference**, and the **oracle** are. This is the process
for *any* task — the concrete domain only fills in the blanks.

The shape is how a working researcher actually moves: **reconnoitre → hypothesise →
spec → implement → validate → falsify → verify → write up.**

Scale to the task — two tiers: **light** (engineering: spec → implement →
discriminating oracle → verify) and **full** (research: add recon/prior art,
hypothesis, falsification, write-up). Do not force a literature survey onto a typo.

## 0. Reconnoitre, then pin the scope

Look before you spec: read the relevant code and the **existing examples/machinery**
the work must fit (delegate a fresh-context sweep to `explore`); run a quick dirty
probe; form a rough expectation of the answer. The fixture comes from here.

**Keep recon inside the project.** Read outside only deliberately: a parent or
sibling folder often holds a *previous attempt at the same task*, and reading it
leaks the method. Reads outside are **permission-gated** (the harness asks before
external access), so sweep the project root first; if you look outside, say so and
re-derive rather than assert. If the task says "don't read outside", obey it.

Then read the wider prior art (`scout`). First check the ground: is the project a
git repo? The harness never `git init`s on its own — so if it isn't one, ask the
user whether to init (attributable/diffable runs; the harness then git-excludes its
state dir). Init only on a yes.

Then, if the task is open-ended ("improve X"), ask the user 2–4 concrete questions
(`question` tool) before speccing: what kind of improvement? what must not change?
what is the success criterion, and on what fixture? A well-scoped task may skip the
questions. If you cannot ask, state the assumption. Never silently invent scope.
For an open-ended improvement, enumerate 2–3 candidate approaches and justify the
pick before speccing.

## 1. Spec first (the contract)

The spec (default `specs/<task>.md`, or the path the task names), via the
`architect`, must contain: **Goal**; **Task class** (`numeric | refactor | security
| ui | data | proof | literature` — selects the validation recipe); **Hypothesis**;
**Falsification criterion**; **Contract** (interfaces, files, a **style anchor** —
"follow `<existing file>`"); **Constraints**; **Definition of done** (the oracle
command); **Fixture** (the concrete inputs); **Reference** (the trusted ground
truth, not written by the solver; name its path and any withheld solution path);
**Properties**; **Tolerances** (with rationale).

## 2. How to tell if something is correct

Correctness is **not** resemblance. It is: run the **trusted reference** and the
candidate on the **identical fixture** and compare the quantities the reference
produces, within a stated tolerance. Then check the properties that are not
"matches the reference" (a cost bound, an error estimate, an invariance) on the
same fixture. Make every check **discriminating** — it must fail on a plausible
wrong solution. If there is no trusted reference, build one before implementing.

## 3. Implement — independently, from the spec

Delegate to `implementer` with the **spec, not the solution**. It follows the style
anchor and does not invent interfaces. On a miss, change one thing and re-run the
narrowest check; keep the passing attempt with a one-line rationale.

## 4. Oracle — grounded numbers

Delegate to `checker` (independent; writes only verification scripts). It builds the
fixture + reference + comparison + property checks, a **negative control** (a run
that FAILS on a wrong/unchanged solution), and reports `ORACLE: PASS/FAIL` with
commands and numbers. Route the strongest applicable checks through the `validation`
skill — but only where the domain has them.

## 5. Falsify — independent cross-check

Have `critic` attack the result and demand the **independent cross-check**:
an analytic limit, or a *second* implementation (a same-code reference inherits
shared bugs). A claim that survives an adversary is the only claim worth keeping.

## 6. Verify — independent judgement

Delegate to `verifier` (read-only). It judges whether the oracle is *sound*
(grounded, discriminating), null-world and tamper checks, re-runs, ends
`VERDICT: PASS/FAIL`. Only PASS is done.

## 7. Select and write up

Keep the attempt that passes; report the commands and the numbers. Have `drafter`
produce a short artifact whose claims link to the runs that produced them.

## Two general rules

- **Keep recon in the project; withhold the *solution*, not the project's own
  machinery.** For an independent replication, give the *problem* and the rigor
  bar; let the agent read the code and examples inside the project freely. A sibling
  folder with a previous attempt at the same task is not neutral — reading it hands
  over the method (the cost, the free parameter, the scheme).
- **Use the existing machinery / examples**, not a hand-rolled re-implementation.

## Discipline the harness enforces

- `run` is argv-only; `run_tests` is cached; full logs are kept; provenance is
  appended.
- The verifier cannot edit; a confined subagent may only edit inside the project
  (the harness state dir is harness-owned); `implementer`/`checker`/`drafter` cannot
  write before a spec exists; `research` may spawn only the harness subagents.
- The verifier records a `verdict`; only a recorded PASS is done.
- State (spec + status) lives in files, not in one context window.
