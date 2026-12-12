---
name: Validation
description: How to make results convincing to a domain expert — general, strongest-first.
---

A passing run is not proof. Validate in this order, strongest first (adapt to the
domain — a web app uses unit/e2e/contract/security checks, not convergence):

1. **Analytic ground truth** — compare to a closed form where one exists.
2. **Exact-vs-approximate** — for numerical methods, compare against an exact
   reference on small cases, across multiple seeds (report mean ± std).
3. **Convergence** — refine the discretisation / sample size and show the
   observable converges.
4. **Invariants** — conservation laws, symmetries, known bounds, schema/contract.
5. **Parity** — across implementations (CPU vs GPU, single vs double precision,
   independent codes).
6. **Cost** — wall-clock and peak memory against a baseline, with hardware stated.

Report curves (observable vs the refinement knob) where meaningful, not single
numbers. State the tolerance and why it is acceptable.

## By task class (pick the recipe; not every task is numeric)

- **numeric** — the tiers above (analytic limit, exact-vs-approx, convergence, UQ).
- **resource** — a measured cost/memory/error bound (`properties`), cut below the
  reproduced baseline while correctness (`results`) is held — two quantities, not one.
- **refactor** — parity on small cases **plus** unchanged API surface and a diff
  limited to the spec's files; the new method's *advantage* needs a structural check.
- **security** — a PoC that fails **after** and passes **before**; the reference
  may share the bug, so parity is not enough.
- **ui** — rendered/DOM assertions against a mock or snapshot, not just unit tests.
- **data** — schema invariants, reconciliation, determinism, fixture hashes.
- **proof** — a verifier exit code; exact, no tolerance.
- **literature** — resolve every citation (DOI/arXiv/URL); a survey has no numeric oracle.
