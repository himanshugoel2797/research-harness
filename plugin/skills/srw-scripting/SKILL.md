---
name: SRW Scripting
description: How to write idiomatic SRW Python scripts (srwpy) — API usage, ordering, units, precision, and pitfalls.
---

Derived from the SRW examples and `srwlib.py`. Follow this when writing scripts
that *use* SRW. Full detail with file:line refs is in `reference.md` beside this
skill.

## Two styles

- **Low-level** (`examples/SRWLIB_Example01–19`): build `SRWL*` structures and
  call `srwl.*` functions directly.
- **High-level virtual beamline** (`Example20/21`): `srwl_bl.SRWLBeamline` with
  `set_optics` + `varParam` + `calc_all`. Prefer this for beamline studies.

## Import (guarded, as the examples do)

```python
try:
    from srwlib import *
    from uti_plot import *
except:
    from srwpy.srwlib import *
    from srwpy.uti_plot import *
```
`from srwpy.srwlib import *` also exposes `array`, `deepcopy`, `sqrt`, `log`, and
binds the C extension as `srwl`.

## Canonical skeleton (order matters)

1. Magnetic field: `SRWLMagFldU([SRWLMagFldH(...)], undPer, numPer)` → `SRWLMagFldC([und], array('d',[xc]), ...)`.
2. Electron beam: `SRWLPartBeam()`; set `Iavg`, `partStatMom1.{x,y,z,xp,yp,gamma}`.
3. Precision: `arPrecPar = [meth, relPrec, zStartInteg, zEndInteg, npTraj, useTermin, sampFact]`.
4. Wavefront+mesh: `SRWLWfr().allocate(ne,nx,ny)`; set `mesh.*`; `wfr.partBeam = elecBeam`.
5. Radiation: `srwl.CalcElecFieldSR(wfr, 0, magFldCnt, arPrecPar)` (or `srwl.CalcElecFieldGaussian`).
6. Intensity: `srwl.CalcIntFromElecField(arI, wfr, pol, intType, depType, e, x, y)`.
7. Save/plot: `srwl_uti_save_intens_ascii` / `uti_plot`.

With optics: build `SRWLOpt*`, wrap in `SRWLOptC([opts],[propPar])`, then
`srwl.PropagElecField(wfr, optBL)`.

## Units

SI: m, rad, T, A, s; photon energy in **eV**; `gamma = E[GeV]/0.51099890221e-03`.

## Key names

Classes `SRWLParticle/PartBeam`, `SRWLMagFld*`, `SRWLGsnBm`, `SRWLPtSrc`,
`SRWLRadMesh`, `SRWLStokes`, `SRWLWfr`, `SRWLOpt*`, `SRWLOptC`, `SRWLDet`.
Functions `srwl.CalcElecFieldSR/Gaussian`, `srwl.PropagElecField`,
`srwl.CalcIntFromElecField`, `srwl.CalcPowDenSR`, `srwl.CalcStokesUR`.
Helpers `srwl_opt_setup_*`, `srwl_uti_*`, `srwl_wfr_emit_prop_multi_e`.

## High-level beamline

```python
from srwpy import srwl_bl
v = srwl_bl.srwl_uti_parse_options(srwl_bl.srwl_uti_ext_options(varParam), use_sys_argv=True)
op = set_optics(v)
srwl_bl.SRWLBeamline(_name=v.name).calc_all(v, op)
```

See `reference.md` for the full, referenced guide.

## Inspect the beam at an intermediate plane

Two ways to read the field before the end of the line — the element-by-element check
(`srw-tuning`):

- **The example's own `set_optics`** is a **script-local** function, *not* `srwl_bl`
  API (which is `SRWLBeamline.set_optics(self, _op, _v)`). A generated example usually
  has `set_optics(v, names=None, want_final_propagation=True)`; passing a subset of
  `names` builds only those elements and `want_final_propagation=False` omits the final
  post-propagation **resize** entry (`op_fin_pp`), so you can read `v.w_res` (mesh
  `v.w_res.mesh`, intensity `v.ws_res`) at that plane. Don't call the SRW examples'
  `set_optics(v=None)` with extra args.
- **The SRW-native way:** set `v.op_rv = [i, j]` (1-based indices) before `calc_all`,
  or `calc_wfr_prop(..., _rad_view=[...])`; it writes `*_intermed_<idx>.dat`.

```python
import numpy as np
import srwpy.srwl_bl as bl
# subset the names to STOP at an intermediate plane (here, right after the mirror)
op = P.set_optics(v, ["Circular_Cylinder"], False)     # P = the example module
bl.SRWLBeamline(_name=v.name).calc_all(v, op)          # requires v.ws on
m = v.w_res.mesh                                       # .nx .ny .xStart .xFin .yStart .yFin
I = np.array(v.ws_res).reshape(m.ny, m.nx)             # ne>1: reshape(ne, m.ny, m.nx) or [0]
```

Use this to check each stage's mesh rather than guessing. The base example already
saves the initial intensity; reuse it instead of recomputing.

## Modify SRW properly, don't monkeypatch

When a needed method is missing, **add it to the class in `srwlib.py`** (following the
conventions in `srw-conventions`) rather than patching the live object. A pure-Python
`SRWL*` edit needs no rebuild. Keep the provided signature and docstring; a method
added to the class is reusable and testable, an instance monkeypatch is not.

## Pitfalls

- The library **may modify the mesh**: `deepcopy` before propagating.
