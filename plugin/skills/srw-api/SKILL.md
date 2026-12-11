---
name: SRW API
description: Public Python API map of srwpy (srwlib / srwl_bl) — classes, srwl.* functions, and helpers, grouped for lookup.
---

Reference for the `srwpy` public API. Full signatures and `file:line` refs are in
`reference.md` beside this skill. Import as in the examples
(`from srwpy.srwlib import *`); the compiled extension is exposed as `srwl`.

## Electron beam & particles
`SRWLParticle`, `SRWLPartBeam` (`.from_Twiss`, `.from_RMS`, `.drift`),
`SRWLPrtTrj`, `SRWLKickM`; `srwl.CalcPartTraj`, `srwl.CalcPartTrajFromKickMatr`.
Source helpers: `srwl_uti_src.srwl_uti_src_e_beam[_predef]`, `srwl_uti_src_sph_wave`.

## Magnetic fields & sources
`SRWLMagFld` base; `SRWLMagFldH` (harmonic), `SRWLMagFldU` (undulator: `.set_sin`,
`.get_K`, `.get_E1`, `.K_2_B`, `.E1_2_K`), `SRWLMagFldM` (multipole),
`SRWLMagFldS` (solenoid), `SRWLMagFld3D` (tabulated), `SRWLMagFldC` (container:
`.add`, `.combine`); `SRWLGsnBm`, `SRWLPtSrc`.
`srwl.CalcMagnField`, `srwl.UtiUndFromMagFldTab`. Helpers: `srwl_uti_mag`,
`srwl_uti_und`, `uti_mag`, `srwl_uti_brightness` (analytic flux/brightness).

## Radiation & wavefront
`SRWLRadMesh`, `SRWLWfr` (`.allocate`, `.calc_stokes`, `.delE`), `SRWLStokes`
(`.to_int`, `.to_deg_coh`, `.add_stokes`), `SRWLDet` (`.treat_int`).
`srwl.CalcElecFieldSR`, `CalcElecFieldGaussian`, `CalcElecFieldPointSrc`,
`CalcStokesUR`, `CalcPowDenSR`, `CalcIntFromElecField`, `PropagElecField`,
`ResizeElecField`, `SetRepresElecField`, `ProcElecField`, `CalcTransm`,
`UtiFFT`, `UtiConvWithGaussian`, `UtiIntInf`, `UtiIntProc`, `UtiVer`.

## Optical elements
`SRWLOpt` base; `SRWLOptD`, `SRWLOptA`, `SRWLOptL`, `SRWLOptAng`, `SRWLOptShift`,
`SRWLOptZP`, `SRWLOptWG`, `SRWLOptT`, `SRWLOptR`, `SRWLOptMir*`
(Pl/El/Hyp/Par/Sph/Tor), `SRWLOptG` (grating), `SRWLOptCryst`, `SRWLOptI`;
container `SRWLOptC` (`.append_drift`).

## High-level beamline (`srwl_bl`)
`SRWLBeamline` — `set_e_beam`, `set_und_sin`, `set_mag_multipole`, `set_gsn_beam`,
`set_pt_src`, `set_optics`, `set_detector`; `calc_sr_se`, `calc_pow_den`,
`calc_wfr_prop`, `calc_wfr_emit_prop_me`, `calc_all`. Options helpers
`srwl_uti_parse_options`, `srwl_uti_ext_options`, `srwl_uti_std_options`.

## Setup & utility helpers
`srwl_opt_setup_*` (CRL, saw-tooth lens, cyl fiber, mask, Hartmann sensor,
surf_height_1d/2d, bumps, transit_reg, gen_transm, zp_tilt).
I/O & math: `srwl_uti_save_intens[_ascii|_hdf5]`, `srwl_uti_read_intens*`,
`srwl_uti_save_wfr_hdf5`, `srwl_uti_ph_en_conv`, `srwl_uti_read_mag_fld_3d`;
`uti_math` (`fwhm`, `matr_prod`, `interp_1d/2d`, `trf_rotation`), `uti_io`,
`uti_plot` (`uti_plot1d/2d`, `uti_plot_init`, `uti_plot_show`).
Multi-electron: `srwl_wfr_emit_prop_multi_e`, `srwl_wfr_cmd`, `srwl_wfr_csd_avg`.

## Notes
- `srwl.*` is the compiled `srwlpy` extension, not pure Python.
- Mirror orientation: upstream 4.2.1 has `SRWLOptMir.set_orient`/`get_orient` (raw
  normal/tangent vectors); the docs' `set_orient_ang`/`get_orient_ang` (pitch/yaw/roll)
  are **not** upstream — they are the methods a task adds to the class.
- Flagged deprecated/obsolete in source: `srwl_uti_parse_options_obs`,
  `setup_source`, `srwl_opt_setup_surf_height_1d_old`, `uti_plot_com` loaders.
- Under dev: `srwl_opt_setup_Hartmann_sensor_dev`, `srwl_opt_setup_zp_tilt`.

See `reference.md` for signatures, defaults, and refs.
