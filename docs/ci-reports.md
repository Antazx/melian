# Inspect validation history

From a provisioned checkout, run full validation and copy the path printed
after `Metrics`. The process writes one private JSON file beside the evidence
directory, including for unsuccessful jobs. The metrics file is diagnostic.
The gate must always verify the original execution evidence independently.

```sh
bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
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
`GITHUB_ACTIONS=true` only write the sibling file. Retain it as a workflow
artifact. A hosted run does not read or append local history by default.
Pass a directory of downloaded metrics as the last argument to
`ci:report "$sample" terminal "$history"` to compare earlier hosted runs.
The directory must contain only compatible metrics JSON files. An invalid
file fails the report. No network request or provider credential is needed.

The record contains a random run ID, a digest of candidate identity, the
UTC observation time, platform, toolchain, execution mode and aggregate
job data. It excludes paths, test names, command output and payloads.
A missing history is insufficient evidence for trends. It never clears
[deferred decisions](adr/0002-review-deferred-ci-capabilities.md).

## Reading the numbers

- Compare prior runs with the same location, execution mode, OS, CPU
  architecture, available CPU count, Bun version, plan scope and outcome.
  The p50 and p95 use nearest rank. Each run ID counts once. The full-run
  frequency also includes affected runs on the same platform.
- The advisory targets are 10 seconds for fast checks, 30 for affected
  checks and documentation PRs, 120 for ordinary PRs, 300 for integration
  and 900 for release. They do not determine the exit status.
- Duration uses the monotonic clock. For the serial runner, queue time
  starts when the plan becomes ready. Excluded products have no queue.
  CPU microseconds and peak resident bytes come from Bun's per-child
  resource accounting. These figures do not measure simultaneous whole-tree
  memory or total machine utilization. Missing observations remain null.
- Discovered tests include skipped cases. Executed tests exclude skips
  and cache hits. Flakes and hits are job counts. A full run can estimate
  avoidable job time from earlier affected selections of the same candidate.
  It sums job durations excluded by every paired selection. Wall-clock
  savings remain unknown. Without a paired selection the estimate is null.
