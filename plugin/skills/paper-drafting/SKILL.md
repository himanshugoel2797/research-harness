---
name: Paper Drafting
description: What an internal write-up must contain, and how to keep claims honest — domain-agnostic.
---

Internal drafts are for humans to read, not for submission. Still, every claim
must trace to evidence.

Minimum artifact set (adapt to the domain):
- The model / algorithm / design, and the metric or error definitions.
- Figures generated from runs (e.g. behaviour vs a knob, error vs cost, before/after,
  convergence, timing). For example, in physics: mode intensity and phase, coherence
  decay, error-vs-rank, eigenvalue spectrum (log).
- Tables: result vs reference, runtime and peak memory vs baseline, hardware.
- A one-command repro entrypoint and pinned environment.

Honesty rules:
- Every number links to a run/log; mark any that does not.
- Report the selection rule when many attempts were made (avoid cherry-picking).
- Separate "it runs" from "it is numerically correct".
- State limitations and what was not validated.

Compile the draft if needed (e.g. `latexmk`) via `run`.
