---
name: SRW Propagation
description: SRW propagation parameters, mesh-resize semantics (pre/post element), drift modes and their output-mesh behavior, output-frame control, and the FFT-wrap failure.
---

How SRW propagates a wavefront through an element: the per-element propagation
parameter list, **when** the mesh is resized, what each drift mode does to the
output mesh, output-frame control, and the FFT-wrap failure. Derived from the SRW
docs (propagation parameters, coordinate conventions, drift). Create a drift with
`SRWLOptD(_L, _treat)` and pair it with its parameter list inside `SRWLOptC`.

## The one thing to internalise: the mesh rides the wavefront

A wavefront carries a **sampled mesh** — its range, sample spacing, and point count —
from the source through *every* element. A propagation parameter list does **not**
target a "final output mesh". It resizes the mesh of *that element's input* (entry
`0`, auto-resize **before**) and/or its output (entry `1`, **after**); the element
then acts on the resized field, and the result — with its mesh — becomes the **input
to the next element**. Concretely:

- Resizing is a **pre-element** operation. The range/resolution factors (entries
  `5`–`8`) enlarge/densify the element's *input* mesh before it acts. So to give a
  beam room for a lateral walk during a downstream drift, resize an **upstream**
  element (or the drift's own input). Enlarging only the **last** element's range
  resizes an already-wrapped field and cannot undo the wrap.
- **range** (5/7) multiplies the span; **resolution** (6/8) multiplies the sampling
  density. Both change the point count; the implementation may round to FFT-friendly
  sizes, so the observed grid is not a clean product of your factors — predict it from
  the doc formulas and **read the actual mesh back** (`wfr.mesh.nx/ny`, `xStart/xFin`).
- The output mesh then depends on the **mode** (below). Two runs with the same range
  but different modes do not share an output grid.

## Propagation parameters (positional list, per element)

Supplied as a list for each element in `SRWLOptC`. Entries are positional:

| idx | meaning |
|----|---------|
| 0 | auto-resize **before** (0 off, 1 on, 2 iterative where supported) |
| 1 | auto-resize **after** |
| 2 | relative precision for auto-resize (1.0 nominal; larger = tighter) |
| 3 | propagator-specific mode/phase treatment (element-specific) |
| 4 | resize on Fourier side (1) vs coordinate side (0) |
| 5 | horizontal **range** factor |
| 6 | horizontal **resolution** factor |
| 7 | vertical range factor |
| 8 | vertical resolution factor |
| 9 | resize-center selection bits (1 x, 2 y, 3 both) |
| 10 | horizontal resize-center coordinate [m] |
| 11 | vertical resize-center coordinate [m] |
| 12–14 | output optical-axis vector (x,y,z) in the incident-beam frame |
| 15–16 | output horizontal-base vector (x,y) |
| 17 | horizontal wavefront radius Rx [m] (explicit-mesh resizing) |
| 18 | horizontal phase-center xc [m] (with non-zero Rx) |
| 19 | vertical radius Rz [m] |
| 20 | vertical phase-center zc [m] (with non-zero Rz) |

**Factors vs explicit mesh:** entries 5–11 normally specify factor-based resizing.
If entry 5 is ≤ 0, entries 6–11 instead give an explicit output mesh
(x start, x end, n_x, y start, y end, n_y; metres).

**Mode selector (entry 3)** is element-specific; for a drift it selects the drift
mode below. **Frame locking (12–16):** zero output-axis → element auto frame;
non-zero → manual output frame. **Curvature (17–20):** non-zero Rx/Rz applies
quadratic-phase handling during explicit resize with a ~1% radius-error estimate;
a center applies only with its non-zero radius. Vertical is `Rz`/`zc` in C++
(axis called `y` in the Python mesh).

## Coordinate conventions

- **Incident-beam frame:** `x` horizontal, `y` vertical, `z` along the beam;
  right-handed. Output-frame vectors (12–16) are expressed here.
- **Mirror local frame:** tangent `t`, normal `n`, sagittal `s = t × n`. Set via
  normal/tangent vectors or `SRWLOptMir.set_orient_ang` (radians; pitch about `s`,
  then yaw about the updated normal, then roll about the updated tangent).
- **Output wavefront frame:** propagation entries 12–14 give the output axis;
  15–16 the horizontal base; the third basis is derived by cross product. Keep
  them mutually perpendicular.
- **Frame vs lab:** with a **zero** output axis (12–14) the element chooses the
  output frame *automatically*, so a deflected beam can stay centred in its own
  frame and the measured centroid reads ~0. To measure a **lab-frame** displacement,
  set a **fixed** output axis/base (e.g. the nominal beam direction). The centroid you
  measure depends on which frame the run is in — decide it before interpreting.

## Drift modes (entry 3) and what each does to the output mesh

Propagation changes **both** the field and the grid. From the doc: in the single-FFT
Fresnel formulation `Δx_out ≈ λ|L| / (N Δx_in)`. The mode chooses how that grid maps:

- **0** — standard Fourier/angle propagation; truncated Taylor phase (4 terms).
  General purpose; accurate for small `|λ q⊥|`. `_treat=1` includes the on-axis `kL`
  phase. Output returns to the input coordinate mesh (auto-resize aside).
- **1** — factors out the leading quadratic phase; radii from wavefront **moments**.
  Output spacing/range scale by `m ≈ (R_eff+L)/R_eff` (sample count retained in the
  simple path). Use when the quadratic phase varies fast across the field.
- **2** — same factoring; radii from **stored curvature + uncertainty**. Simpler;
  relies on stored radii. Same `m`-scaling of the output mesh.
- **3** — propagation from the waist (single FFT + input/output quadratic phases).
- **4** — propagation to the waist (curvature cancels the input phase factor).
- **5** — propagation to the waist beyond paraxial (square-root phase); waist
  assumption retained; no evanescent components.
- Modes **3/4** map the FFT grid via `λL`: zero-padding the input (more N) densifies
  output samples without adding information; at fixed N, increasing the input range
  **decreases** the output spacing and span.

**Why mode dominates the mesh:** modes 1/2 **subtract the quadratic phase
analytically** before the FFT, so the mesh only has to resolve the *envelope*, not
the (fast) quadratic phase — a coarse pitch is fine and the grid stays cheap. Modes
0/4/5 leave the quadratic phase in the field, so the pitch must resolve it; needing a
huge grid at a drift is a **wrong-mode smell** — fix the mode before enlarging.

## Pitfalls

- **FFT wrap (the silent failure):** propagation is a periodic FFT, so a beam that
  walks laterally by more than the mesh half-range **wraps around** and the centroid
  comes out as a plausible wrong number (`observed ≈ true − k·mesh_width`). Under-
  sized range does not error. Give the walk (e.g. `2δL`) room **upstream**.
- **Angle undersampling:** a tilted beam carries a linear phase; if the pitch can't
  resolve it (`Δx ≳ λ/(2·slope)`), the tilt aliases. Modes 1/2 relax this.
- **SRW requires a non-zero longitudinal normal component** (`nvz ≠ 0`) for a mirror
  orientation — it reconstructs the tangent's z-component as
  `tvz = −(nvx·tvx + nvy·tvy)/nvz`. A mirror exactly parallel to the beam (`nvz = 0`)
  is degenerate; give it a small pitch, and prefer a base frame that already carries
  the grazing angle.
- The library may **modify the mesh**; `deepcopy` before propagating.
- Auto-resize does not guarantee features are resolved — check the output mesh and
  repeat with finer sampling.
- Mode 3/4 assume the input/output is at the waist; use mode 0 for arbitrary planes.
- Getting the parameter list length/order wrong is a common bug (entries are
  positional).
- A "resolution factor" multiplies sampling **density**, not spacing.
- Entry `5 ≤ 0` silently reinterprets entries `6`–`11` as an explicit mesh.
- A requested resize center outside the incoming mesh is silently ignored.
- `SRWLOptD(_treat=0)` (the default) omits the on-axis `kL` phase — use `_treat=1`
  when absolute phase matters.
- The explicit-resize radius-error estimate is fixed at 1% of `|radius|`
  internally (not user-settable).
