# Postmortem: the stalled `srw_mirror_misalignment_study` run

Diagnosis of a research run that the user had to babysit and then abandoned. Source:
the session transcript (`ses_d99c17f32ffe8EvTjetQsemLHB`) and its subagents. Purpose:
turn each failure into a skill/agent fix (this repo), not a one-off patch.

The task: clone+build SRW, add `set_orient_ang`/`get_orient_ang` to the mirror class,
and establish a documented, physics-predictable map from mirror tilt to propagated
beam position (flat + focusing).

## Root causes

### R1 — the skills never stated how SRW sizes the mesh
The agent spent ~40 tool calls discovering, by trial, that a range factor resizes the
element's **input** mesh **before** the element acts, and could not predict the output
mesh. `srw-propagation` had the parameter table but not the "input and output mesh"
semantics or the per-mode output-grid behavior; `srw-tuning` said "prefer one generous
upstream range" without explaining why. (The first fix got the direction right but
conflated "last element" with "last list entry" — the *drifting element's own* range
factor fixes a walk; only the final extra post-pp entry cannot. Corrected after review.)
**Fix:** rewrite `srw-propagation` (mesh rides the wavefront; per-mode output mesh;
FFT wrap / tilt aliasing / flat-input traps) and `srw-tuning` (mode-before-mesh;
element-by-element; wrap diagnostic).

### R2 — no predict-then-test loop
The agent ran first and rationalized after ("with mode 4 the centroid = 2δL, so the
user was wrong"), instead of deriving the expected value and its validity domain first.
It also could not tell a numerical artifact (mode-2 wrap giving ~0) from physics.
**Fix:** "reasoning discipline" in `research-loop` + `research agent` — predict first;
a contradiction is a bug until proven; separate artifact by a convergence/control test.

### R3 — flailing: many ad-hoc probes, no model
~30 near-duplicate `test_*.py` / `measure*.py` scripts, each a fresh guess. It changed
several things at once (mode, range, res, source size) and could not attribute a result.
**Fix:** one-change-at-a-time + written model + "consolidate, don't flail".

### R4 — source-size change ignored the mesh/cost it implies
Increasing the Gaussian source to enlarge the mirror footprint silently changed the
source mesh and every downstream mesh (and the runtime), which the agent did not
re-derive — provoking: *"YOU INCREASED SOURCE SIZE, THIS MEANS YOUR INITIAL MESH SIZE
CHANGED, WHICH MEANS YOUR OVERALL COMPUTATIONAL COSTS CHANGED. GO ELEMENT BY ELEMENT."*
**Fix:** `srw-tuning` — if the source size changes, re-derive every mesh and the cost;
plus an "inspect the intermediate plane via `names`" recipe in `srw-scripting`.

### R5 — mode before mesh (the cheap path was missed)
The user's last correction: modes 1/2 subtract the quadratic phase analytically, so a
coarse pitch is fine — the agent fought the pitch instead. "A large grid at a drift is
a wrong-mode smell" was in the skill but not acted on.
**Fix:** make mode-first and the modes-1/2 undersampling tolerance explicit and primary.

### R6 — monkeypatching instead of editing SRW
*"I asked you to modify SRW as needed, not to hack stuff together."*
**Fix:** `srw-scripting` — add the method to the class; a pure-Python `SRWL*` edit needs
no rebuild; don't patch the live object.

### R7 — subagents used to escape thinking
A scout that ran out of steps with no summary (a second one was re-prompted and again
produced none), a critic launched while the frame was already off-base; the user had to
say "stop the subagents, you're completely off-base, they won't help".
**Fix:** discipline rule "don't outsource thinking; stop and re-derive"; `scout` must
budget steps and end with a written summary, and its step budget went 20 → 30.

### R8 — the skills were hidden from the agent (found later)
OpenCode's `Skill.Info.autoinvoke` flag only controls whether a skill is **listed** in
the `<available_skills>` block; it does **not** load the body (verified in the binary:
`SkillInstructions.load` filters `description===undefined || autoinvoke===false`, and the
block is a name+description list). The plugin set `autoinvoke: AUTOINVOKE_SKILLS.has(dir)`
— i.e. `false` for every skill except `research-loop`/`validation` — so the SRW skills
were **invisible** to the model, and even the listed ones were description-only until the
agent chose to call the `skill` tool. Provoked: *"it doesn't even have the research loop
skill loaded until I asked it to!"*
**Fix:** (a) list every registered skill (`autoinvoke: true`); (b) **inject** the
`research-loop` + `validation` bodies into the `research` agent's system prompt, so the
method is present without a skill call. Verified: the agent's system now contains
`# Auto-loaded skills` and the validation body, and all 14 skills are listed. Guarded by
`plugin/skills.test.ts`.

### R9 — the agent searched the machine instead of cloning into the project
Asked to "clone srw", the agent scanned `/home/hgoel` for existing SRW checkouts
(`~/SRW`, `~/work/srw`, a sibling `srw_cmd_improvements`) and weighed using one, instead
of treating the clone as the obvious first move and the project folder as the world. The
guidance said "read outside only deliberately" but never "clone it into the project and
use *that* copy".
**Fix:** `research`/`research-loop` now say: when the task says to clone/build a repo,
`git clone <url> ./<name>` **into the project** and use that copy; don't hunt the machine
or adopt an existing checkout; only search outside if the clone fails. Verified live: the
agent's first move is now the in-project clone.

## Non-fixes (author's call, not harness bugs)
- The provided `set_orient_ang` degenerates at `nvz = 0` (`_dim='x'/'y'`, pitch 0); SRW
  requires `nvz ≠ 0`. Documented as a pitfall.
- Whether the focusing centroid should follow `2δL` vs `2δq` and how big the coma is are
  physics questions the skill now frames; the run never finished to settle them.

## What would show the fix worked
A fresh agent on the same task should: read `srw-propagation`/`srw-tuning`, state the
`2δL`/`2δq` prediction and its small-angle domain, pick a quadratic-phase mode, size each
element's mesh once (source → mirror → drift) with the wrap margin, converge-check, and
report — without the ~40-call mesh rediscovery.

**Validated** (fresh agent, skills only): it produced exactly that — the model, the
`2δL`/`2δq` prediction with its validity domain and pitch bound `Δx ≲ λ/(4δ)`, a
mode-0→1 element-by-element mesh plan with the wrap margin, and judged all of R1–R7
**avoided** (citing the skill lines). Verdict: a fresh agent would have avoided the flail.
