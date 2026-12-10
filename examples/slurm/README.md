# Running the harness on a SLURM cluster

`run` is a synchronous `argv` exec. On a cluster, run the job through `srun` (a
synchronous step) or `sbatch --wait`, so the exit code the harness records is the
job's — not the submit's.

The whole recipe is: **wrap the command so the same `argv` runs the candidate, the
reference, the negative control, and the cross-check**, and make the observable a
tagged number (`result=<x>`) in the captured log.

## Wrapper

`run` the command through `srun.sh`:

```
run:  command: "bash"
      args: ["examples/slurm/srun.sh", "python", "tests/oracle.py", "--seed", "1"]
```

`srun.sh` `exec`s `srun` and propagates its exit code, so `oracleProblem`'s
`exit_code !== 0` check is real. Keep the tree constant between the candidate and the
control by passing a flag the oracle understands (`oracle.py --baseline`), rather than
reverting files — a revert changes the tree and reads as stale.

## Long jobs: `detach` + `poll`

For a job that outruns `run_gate_seconds` (or many seeds you want to overlap), submit
and return, then poll:

```
run:  command: "sbatch", args: ["--wait", "--parsable", "job.sh"]   # or:
run:  command: "python", args: ["job.py"], detach: true              # returns {pid, log_path}
poll: log_path: "<the log_path from the run>"
```

The run record is written **once, at `poll`**, with the real exit code, so the exit
check is never skipped. Do not edit the tree between the submit and the poll.

## Not on a cluster?

`srun` may be absent; the wrapper then needs a fallback. `examples/slurm/srun.sh`
falls back to a plain exec when `srun` is missing, so the same `argv` works locally and
on the cluster — useful for a smoke test in CI.
