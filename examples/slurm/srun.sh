#!/usr/bin/env bash
# Generic SLURM wrapper for the research harness.
#
#   run:  command: "bash"
#         args: ["examples/slurm/srun.sh", "python", "tests/oracle.py", ...]
#
# Runs the command as a synchronous SLURM step and propagates its exit code, so the
# harness's exit-code check is real. Use the *same* argv (plus a flag the oracle
# understands, e.g. `--baseline`) for the candidate, reference, control, and
# cross-check runs. Falls back to a plain exec when `srun` is unavailable (CI/local).
set -uo pipefail

if command -v srun >/dev/null 2>&1; then
  exec srun --kill-on-bad-exit "$@"
fi
exec "$@"
