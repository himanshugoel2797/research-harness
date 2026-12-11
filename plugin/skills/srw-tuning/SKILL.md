---
name: SRW Tuning
description: How to choose and validate SRW propagation parameters — predict-first, mode before mesh, element-by-element mesh choice, wrap/aliasing diagnosis, convergence, and analytic cross-checks.
---

Practical guidance for making SRW wavefront propagation **accurate and efficient**:
reason from physics, pick a mode, choose the mesh per element, recognize bad
parameters, and prove convergence. Pairs with `srw-propagation` (the parameter list,
resize semantics, and what each mode does to the mesh).

## Predict first, then run

Before running a scan, write down the expected observable from first principles and
the domain where it holds — e.g. a small tilt δ deflects the reflected chief ray by
**2δ**, so the centroid at distance L moves **2δL** (flat mirror); a focusing mirror
images the source, so the tilt moves the **image** (≈ `2δ·q`, q = image distance) and
also changes `f` (grazing-incidence lens equation `1/p + 1/q = 2/(R sin θ)`) and the
aberration. A run with no prediction is exploration; a run *against* a prediction is
evidence. If the simulation disagrees with the prediction, treat it as a **numerical
bug until proven otherwise** (mesh? mode? frame? resolution? convergence?) before
believing new physics — and separate the two by a convergence/control test.

State the **domain of validity** and test the boundary (small angle vs where it
breaks). Do not report a fit as a law beyond where it holds.

## The loop

1. Reason about the optical system first (source, distances, aperture, focus, what
   the beam does at each stage).
2. **Choose the mode per element before the mesh** — the mode decides what the mesh
   must resolve.
3. Set the mesh **element by element** (see below); start from the source mesh.
4. Run; inspect the final wavefront **and** every intermediate mesh.
5. Diagnose; change **one** parameter at a time and re-run the narrowest check.
6. Validate: analytic cross-check + idealization test + convergence test.
7. Keep the set that is both physical and cheap.

Analytical estimates are for **validation**, and also for setting the initial guess —
not for tuning by trial.

## Parameter mental model

For each element you control a **mode** (entry `3`) and four mesh factors:
horizontal/vertical **range** (5/7) and **resolution** (6/8). **The factors resize
that element's input mesh before the element acts** — the resized field then feeds the
next element (see `srw-propagation`). The list has one entry per element **plus a
final entry applied after the last element**. Therefore:

- To give the beam room for a lateral walk, resize **the element where the walk
  happens** (e.g. the drifting element's own range factor) or any upstream element.
  **Only the final extra list entry acts after the walk and cannot recover a wrap** —
  "last element" is not "last list entry".
- **range** widens the window (more points, same pitch); **resolution** densifies
  sampling (smaller pitch, same window). Both change the point count. Shrinking is
  riskier than growing.

## Choosing parameters (mode first)

- **Default drift mode: a quadratic-phase mode (`1`, or `2` where stored radii are
  reliable).** They subtract the quadratic phase before the FFT, so the mesh resolves
  only the **envelope** — a coarse pitch is fine and the grid stays cheap. This is the
  main cost lever. **But mode 2 needs a non-zero stored radius and mode 1 needs
  non-degenerate moments (also radius-keyed for a collimated beam):** the first drift
  after a source waist or a thin lens (flat input) divides by a zero radius and blows
  the output mesh up (~`1e10`–`1e19` m) with a `nan` FWHM — use mode `0` there. And they
  relax only **quadratic** undersampling, not a tilt (a tilted beam still needs
  `Δx ≲ λ/(2·slope)`).
- Use mode `0` for a flat wavefront or an arbitrary plane; use from-waist (`3`) /
  to-waist (`4`) only when the plane really is the waist (e.g. propagating a converging
  beam exactly to its focus).
- **A large grid needed at a drift is a wrong-mode smell** — fix the mode before
  enlarging the grid.
- Set the **range ≥ the beam's lateral excursion** at that element (for a tilt scan,
  the excursion is `2δL`; add the beam width) so the periodic FFT does not wrap.
- Set the **pitch** to resolve what the mode leaves: the envelope (a few points across
  the FWHM) for modes 1/2; the residual phase for modes 0/4/5. A **tilted** beam also
  needs `Δx ≲ λ/(2·slope)` regardless of mode — modes 1/2 do not remove the linear
  phase.
- Keep the outer ~10% of the mesh near zero intensity; after a focusing element,
  increase range `2–4×`; a long far drift may allow lower resolution.
- **Minimize resizes**: prefer one generous upstream range/resolution; avoid
  shrink-then-expand and cascading growth.
- **If you change the source size** (e.g. to enlarge the beam footprint on a mirror),
  you have changed the source mesh: **re-derive the source range and pitch, then every
  downstream mesh, and recompute the cost.** A bigger source means a bigger mesh means
  a slower run — budget it. Do not silently keep the old source `nx,ny`.

## Inspect the mesh element by element

The mesh is carried through the chain, so a per-element check is the only honest way
to know it is adequate. Two ways to see an intermediate plane:

- **The example's own `set_optics(v, names, want_final)`** (a script-local function,
  *not* `srwl_bl` API): passing a subset of `names` builds only those elements, and
  `want_final=False` omits the final propagation — then read `v.w_res.mesh` /
  `v.ws_res` at that plane.
- **The SRW-native way:** set `v.op_rv = [i, j]` (1-based element indices) before
  `calc_all`, or call `calc_wfr_prop(..., _rad_view=[...])`; it saves
  `*_intermed_<idx>.dat`.

At **each** element, check: is the beam inside the window with margin? is the pitch
adequate for the mode (envelope for 1/2; residual phase for 0/4/5)? is the point count
affordable? Then move on. Report the meshes you chose and why.

## Diagnostics (check in this order: wrap, aliasing, flat-input, edge, flux, convergence)

| Symptom | Response |
|---|---|
| centroid ≈ `true − k·mesh_width` | **wrap** — range too small for the walk; enlarge the drifting element's own pp (or upstream) — only the final post-pp entry can't fix it |
| centroid ≈ 0 ≪ `2δL` | **tilt aliasing** (pitch too coarse, `Δx ≳ λ/(2·slope)`) or **auto frame** — raise resolution, and/or fix the output axis on the deflecting element and re-run |
| output mesh ~`1e10`–`1e19` m, `nan` FWHM | **flat-input mode 1/2** — radius 0; use mode `0` or seed a finite radius |
| mesh edge intensity ratio > 0.01 | beam on the edge — increase range; **never** acceptable for a Gaussian |
| > 0.05 | critical: flux loss + wavefront corruption |
| 0.001–0.01 | OK only for hard-edged aperture (sinc/Airy) diffraction |
| FWHM well below the diffraction limit | aliasing → raise resolution or change mode |
| FWHM ≫ estimate | clipping (range too small) or wrong mode near focus |
| x fine, y not (or vice versa) | astigmatism → per-axis params, or higher point count |
| flux lost with no aperture | range too small |
| FWHM oscillates with resolution | not converged |

`~0` has ≥3 causes (auto frame, a wrap landing at 0, tilt aliasing): disambiguate with
a control — rescale the range (an artifact moves with it) and, in a full beamline run,
fix the deflecting element's output axis and confirm the displacement end-to-end (a
minimal low-level run can read ~0 for both auto and fixed).

Grid budget: `new_n ≈ old_n × range × resolution`; hard minimum **100 points/axis**,
target **150+**; the pitch must resolve ≥ 10–20 points across the FWHM.

## Idealization test

After initial tuning, replace focusing optics with ideal thin-lens + aperture
(same focal length: ellipse `f = p·q/(p+q)`, cylinder `f = R·sin θ / 2`), run, and
compare. **< 5% FWHM difference ⇒ parameters are adequate.** If it differs, test
one element at a time to separate numerical from physical effects. Restore after.

## Convergence test

Scale resolution (modes 0–2) or range (modes 3/4) by `0.5, 1.0, 1.5, 2.0`.
Converged when FWHM changes **< 10%** under a 0.5× change and edge ratio < 0.01.
A quantity that moves with resolution is **not** a physical result.

## Analytical cross-check

Estimate expected size with ABCD/Gaussian math: `FWHM = 2.355 σ`,
diffraction limit `≈ 0.44 λ/NA`, Fresnel number `w²/(λ d)`,
`expected_fwhm = max(demag, diffraction_limit)`. Compare simulated FWHM and flux
to the estimate; **10–20% deviation is often acceptable**. Estimates are a
reference, not a hard bound, and are unreliable near Fresnel ≈ 1 or for heavily
clipped beams. Track flux conservation (`final/source`); crystal monochromators
legitimately lose flux.

## Pitfalls

- Changing several parameters at once hides the cause.
- `range`/`resolution` confusion: resolution multiplies **density**, not spacing.
- Resizing at the wrong element: the factors act on that element's **input**, so fix a
  wrap at the drifting element itself (or upstream) — only the final post-pp entry can't.
- Trusting a single run — always convergence-test before declaring success.
- Auto-resize is an estimate; it does not guarantee every feature is resolved.
- Reporting a resolution-dependent number as physical (it is a mesh artifact).
