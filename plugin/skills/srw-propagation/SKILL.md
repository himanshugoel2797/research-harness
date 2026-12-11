---
name: SRW Propagation
description: SRW propagation parameters, mesh-resize semantics (which list entry acts when), drift modes and their output-mesh behavior, output-frame control, and the silent failures (FFT wrap, tilt aliasing, flat-input mode 1/2).
---

How SRW propagates a wavefront through an element: the per-element propagation
parameter list, **when** each entry acts, what each drift mode does to the output
mesh, output-frame control, and the silent failures. Derived from the SRW docs
(propagation parameters, coordinate conventions, drift) and the source
(`sroptcnt.cpp`, `sroptdrf.cpp`). Create a drift with `SRWLOptD(_L, _treat)` and pair
it with its parameter list inside `SRWLOptC`.

## The one thing to internalise: the mesh rides the wavefront

A wavefront carries a **sampled mesh** — its range, sample spacing, and point count —
from the source through *every* element. A parameter list does **not** target a
"final output mesh". The list has **one entry per optical element, plus one final
entry**. Entry *i* is applied **before element *i*** acts; the **final entry is
applied after the last element**. So:

- The range/resolution factors (entries `5`–`8`) resize that element's **input** mesh
  **before it acts**; the resized field then feeds the next element. This is not
  gated by entries 0/1.
- Therefore **to give a beam room for a lateral walk, resize the element where the
  walk happens (or any upstream element)** — e.g. the drifting element's *own* pp
  range factor fixes a wrap during that drift. **Only the final extra list entry is
  applied after the walk and cannot recover a wrap.** "Last element" is **not** the
  same as "last list entry".
- **range** (5/7) multiplies the span; **resolution** (6/8) multiplies the sampling
  density. Both change the point count; the implementation may round to FFT-friendly
  sizes, so predict the grid from the doc formulas and **read the actual mesh back**
  (`wfr.mesh.nx/ny`, `xStart/xFin`).
- The output mesh then depends on the **mode** (below).

## Propagation parameters (positional list, per element)

One list per element in `SRWLOptC`, plus a final list. Entries are positional:

| idx | meaning |
|----|---------|
| 0 | auto-resize **before** (0 off, 1 on, 2 iterative where supported) — the element's *internal* estimate |
| 1 | auto-resize **after** |
| 2 | relative precision for auto-resize (1.0 nominal; larger = tighter) |
| 3 | propagator-specific mode/phase treatment (element-specific) |
| 4 | resize on Fourier side (1) vs coordinate side (0) |
| 5 | horizontal **range** factor (drives the pre-element resize) |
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

**Entry 3 is element-specific:** a drift's `0`–`5` are the drift modes below; on a
focusing/grating element `1` means analytical linear-phase treatment, not a drift
mode. **Frame locking (12–16):** zero output-axis → element auto frame; non-zero →
manual output frame. **Curvature (17–20):** non-zero Rx/Rz applies quadratic-phase
handling during explicit resize with a ~1% radius-error estimate; a center applies
only with its non-zero radius.

## Coordinate conventions

- **Incident-beam frame:** `x` horizontal, `y` vertical, `z` along the beam;
  right-handed. Output-frame vectors (12–16) are expressed here.
- **Mirror local frame:** tangent `t`, normal `n`, sagittal `s = t × n`. Set via
  normal/tangent vectors or `SRWLOptMir.set_orient_ang` (radians; pitch about `s`,
  then yaw about the updated normal, then roll about the updated tangent).
- **Output wavefront frame:** entries 12–14 give the output axis; 15–16 the
  horizontal base; the third basis is derived by cross product. **Put the frame on
  the deflecting element's own pp** and keep the entries mutually perpendicular (a
  non-perpendicular frame fails `FAILED_DETERMINE_OPTICAL_AXIS`).
- **Frame vs lab:** with a **zero** output axis (12–14) the element chooses the frame
  *automatically*, so a deflected beam can stay centred and the measured centroid
  reads ~0. To measure a **lab-frame** displacement, set a **fixed** output axis/base —
  but confirm it **end-to-end**: in a minimal low-level `PropagateElecField` run the
  centroid can read ~0 for both auto and fixed (the frame still sets the basis and can
  raise on a bad frame), so don't judge the frame by the centroid alone.

## Drift modes (entry 3) and what each does to the output mesh

Propagation changes **both** the field and the grid; the mode chooses how the grid
maps (`Δx_out ≈ λ|L| / (N Δx_in)` in the single-FFT form):

- **0** — standard Fourier/angle propagation; truncated Taylor phase. General
  purpose; output returns to the input coordinate mesh (unless entry 0/1 resizes). Use
  it for a flat wavefront near a converging waist, and for the **first drift after a
  source waist or a thin lens** (see the flat-input trap). `_treat=1` includes the
  on-axis `kL` phase.
- **1** — factors out the leading quadratic phase; radii from wavefront **moments**.
  Output spacing/range scale by `m ≈ (R_eff+L)/R_eff` (N retained). Needs non-degenerate
  moments **or a non-zero stored radius** (it falls back to the stored radius when the
  moment is degenerate; a collimated beam has both zero).
- **2** — same factoring; radii from **stored curvature + uncertainty**. Needs a
  non-zero stored radius; same scaling.
- **3** — from the waist (single FFT + input/output quadratic phases).
- **4** — to the waist (curvature cancels the input phase factor).
- **5** — to the waist beyond paraxial; waist assumption retained; no evanescent.
- Modes **3/4** map the FFT grid via `λL`: zero-padding densifies output samples
  without adding information; at fixed N, increasing the input range **decreases** the
  output spacing and span.

**What modes 1/2 do and don't do:** they subtract the **quadratic** phase
analytically, so the mesh need not resolve that phase — only the envelope. They relax
**quadratic-phase undersampling**, *not* a linear tilt: a tilted beam still carries a
linear phase that must be sampled (`Δx ≲ λ/(2·slope)`). And the `m`-scaling can
**shrink** the output range (`m<1`, converging beam) and clip the beam — check both
directions.

## Pitfalls

- **FFT wrap (the silent failure):** propagation is a periodic FFT, so a beam that
  walks laterally by more than the mesh half-range **wraps**; the centroid comes out
  as a plausible wrong number (`observed ≈ true − k·mesh_width`, `k = round(true/W)`,
  centred mesh). Under-sized range does not error. **Fix it at the drifting element
  (or upstream), not at the final post-pp entry.**
- **Tilt aliasing (also silent):** if the pitch can't resolve a tilted beam's linear
  phase (`Δx ≳ λ/(2·slope)`), the centroid reads ≈0 instead of the predicted walk.
- **Flat-input mode 1/2 trap:** with a **zero** stored radius (source at its waist, a
  thin lens, a flat input) modes 1/2 divide by zero internally and produce a ~`1e10`–`1e19` m
  output mesh and a `nan` FWHM. Use mode 0 there, or seed a finite radius.
- **`~0` centroid has ≥3 causes** — auto frame, a wrap that lands at 0, or tilt
  aliasing. Disambiguate with a control: rescale the range (an artifact moves with it)
  and, in a full beamline run, set a fixed output axis on the deflecting element and
  confirm the displacement **end-to-end** — note a minimal low-level `PropagateElecField`
  run can read ~0 for both auto and fixed, so don't rely on the centroid alone.
- **The parameter list is positional and one entry longer than the element count**
  (the final post-entry): a short list silently drops the final post-entry; a wrong order
  silently misassigns.
- **SRW requires a non-zero longitudinal normal component** (`nvz ≠ 0`) — it
  reconstructs `tvz = −(nvx·tvx + nvy·tvy)/nvz`. A mirror parallel to the beam
  (`nvz = 0`) is degenerate; give it a small pitch.
- The library may **modify the mesh**; `deepcopy` before propagating.
- Auto-resize does not guarantee features are resolved — check the output mesh.
- Mode 3/4 assume the input/output is at the waist; use mode 0 for arbitrary planes.
- A "resolution factor" multiplies sampling **density**, not spacing.
- Entry `5 ≤ 0` silently reinterprets entries `6`–`11` as an explicit mesh.
- A requested resize center outside the incoming mesh is silently ignored.
- `SRWLOptD(_treat=0)` (default) omits the on-axis `kL` phase.
