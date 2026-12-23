# Inspect validation history

From a provisioned checkout, run fast, affected or full validation and copy
the path printed after `Metrics`. Each command writes a private diagnostic
JSON file in the temporary directory, including for unsuccessful jobs.
Affected and full validation write it beside the evidence directory.
Both run the [independent gate](ci-gate.md) before writing
metrics. Affected checks also recheck the selected base after the gate.
If it changed, the command exits without publishing a stale sample.
The gate decision is recorded in `gate`. A rejection determines the
report status even when every job passed. Earlier samples without a gate
decision are read separately for timing comparisons. A declared pass requires
all selected checks to pass, subject to the planned product exclusions.
Only full checks support the [local cache exception](ci-cache.md) for
`loop-format`. The gate verifies the cache entry independently. All commands
give a fixed error if a metrics sample is invalid or cannot be written.
They preserve any prior failure code and otherwise return exit 2.

```sh
bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
MELIAN_EXECUTION=native "$bun" --no-install run check:fast
MELIAN_EXECUTION=native "$bun" --no-install run check:affected --base origin/develop
MELIAN_EXECUTION=native "$bun" --no-install run check:full
"$bun" --no-install run ci:report "$sample"
"$bun" --no-install run ci:report "$sample" json
"$bun" --no-install run ci:report "$sample" html > /tmp/melian-report.html
```

Set `sample` to that metrics path before running the report commands. Specify
`MELIAN_EXECUTION=native` only for a known native run. Use `emulated` for
translated execution. The default is `unknown`. The HTML report has no
external resources or scripts. The CLI rejects unknown fields, outcomes,
labels and malformed data without copying input values into errors.

## Storage

Local runs also keep one aggregate file per run in
`$HOME/.local/state/melian/ci`. An inaccessible history produces a warning.
A history inside the checkout is disabled. Hosted runs with
`GITHUB_ACTIONS=true` only write the temporary JSON file. The [PR workflow](pull-requests.md) retains the validated version 1
sample as `melian-metrics.json` alongside the job summary, including
after failed jobs when the gate can reconcile the evidence. Download prior samples
as `<run UUID>.json` in one directory, keeping the raw evidence separate.
A hosted run does not read or append local history by default.
Pass a directory of downloaded metrics as the last argument to
`ci:report "$sample" terminal "$history"` to compare earlier hosted runs.
The directory must contain only compatible metrics JSON files. An invalid
file fails the report. No network request or provider credential is needed.

The record contains a random run ID, a digest of candidate identity, the
UTC observation time, platform, toolchain, execution mode and aggregate
job data. Fast validation also works outside a Git checkout, where the
candidate is null. The metrics exclude paths, test names, command output
and payloads. The commands parse temporary Bun JUnit reports locally
and remove the XML after collecting counts.
A missing history is insufficient evidence for trends. It never clears
[deferred decisions](adr/0002-review-deferred-ci-capabilities.md).

## Reading the numbers

- Compare prior runs with the same location, execution mode, OS, CPU
  architecture, available CPU count, Bun version, validation mode, selected
  jobs and outcome per job. Fast checks also match the worker count
  (`cohort.fastJobs`, from `MELIAN_FAST_JOBS` or the default of 2).
  Full and affected checks match the effective process limit after CPU and
  memory reservations (`cohort.fullJobs`). Runs with no recorded worker
  count compare only with each other. Synthetic partitions have separate
  rows identified by `shard` and compare only with matching partitions.
  For split suites, `testShards` records the number of partitions in the
  original plan. Every index from 1 to that number must occur exactly once.
  Unpartitioned samples omit both fields.
  Cache hits stay separate from executed jobs.
  The p50 and p95 use nearest rank. Each run ID counts once. The full-run
  frequency includes fast and affected runs on the same platform.
- The advisory targets are 10 seconds for fast checks, 30 for affected
  checks and documentation PRs, 120 for ordinary PRs, 300 for integration
  and 900 for release. Full validation uses the integration target. The
  report subtracts the applicable target from the observed duration.
  A positive deviation means the run exceeded its target. The other PR
  and release targets are reference values for future producers. None
  of these targets determine the exit status.
- Duration uses the monotonic clock. Queue time starts when the jobs
  enter the plan and ends when the worker starts the job, including any
  wait for prerequisites or an exclusive slot. Excluded products
  and jobs outside the [affected plan](impact.md) record zero queue time
  and null child CPU and memory measurements.
  The affected command retains mode `affected` and the 30-second target
  even if the selector requires all jobs.
  CPU microseconds and peak resident bytes come from Bun's per-child
  resource accounting. These figures do not measure simultaneous whole-tree
  memory or total machine utilization. Missing observations remain null.
- Discovered tests include skipped cases. Executed tests exclude skips
  and cache hits. A root suite that fails the changed-line threshold retains
  its executed count and reports `coverage-below-target`. Only full and
  affected validation collect [coverage evidence](ci-gate.md#coverage-and-mandatory-safety-evidence).
  If no suite was selected or any selected suite lacks
  a valid report, totals are unknown (`null` in JSON and `—` in the
  terminal and HTML). Available counts remain visible per job. Runs with
  only cached or excluded jobs retain that status. Flakes and hits are
  job counts. If only the gate identifies a successful retry and the
  original failure is preserved, the flaky job count is unknown.
  A full run can estimate avoidable job time from earlier affected
  selections of the same candidate, worker limit and shard plan. Equal
  timestamps and invalid evidence are excluded.
  It sums job durations excluded by every paired selection. Wall-clock
  savings remain unknown. Without a paired selection the estimate is null.
