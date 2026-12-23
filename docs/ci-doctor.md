# Review deferred CI work

Run from the root of a trusted checkout. The command works offline after
[bootstrap](../README.md#local-bootstrap-macos-arm64).

```sh
bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
"$bun" --no-install run ci:doctor
"$bun" --no-install run ci:doctor --history "$history"
"$bun" --no-install run ci:doctor --release
```

The first command reads the [local metrics directory](ci-reports.md#storage).
Hosted execution ignores local history. For the weekly comparison, set
`history` to a directory of downloaded metrics, include the comparison
as a new run with its own UUID and run the second command. Keep unrelated
artifacts elsewhere. Full validation prints the same JSON after the gate
and metrics step. These checks do not modify the checkout.

A successful diagnosis exits 0 even for overdue reviews. Use the third
command before release. It exits 1 when an evaluation is overdue and 0
otherwise. Invalid policy, arguments or malformed evidence exit 2 with
a fixed message. An inaccessible default history emits a warning and
leaves measurements insufficient. An explicit `--history` directory must
be readable. The versioned decisions are mandatory in both cases.
A successful diagnosis does not approve any release or
replace a required safety check. The scheduled job and release workflow
are separate integrations.

## Record the first warning

The JSON lists new topics in `openings`. Persist them on the first observation
in a trusted task branch with the same history source. For local history run

```sh
"$bun" --no-install run ci:doctor --record
```

Review and commit [doctor.json](../tools/ci/doctor.json) with the change.
For hosted observations add `--history "$history"` when recording.
Only a committed opening preserves the date across clones. If recording
a prior observation manually, use its original UTC day. Checks never
stage or commit files. Keep reasons concise and omit private information.

The CI ledger keys are the topic names in `evidence`. An open entry has
`"decision": "open"` and an `opened` date. Preserve that date during
evaluation. For example, a postponed review could have this entry.

```json
{
  "sharding": {
    "opened": "2026-12-01",
    "decision": "deferred",
    "evaluated": "2026-12-07",
    "reason": "Collect a larger sample before the next trial.",
    "nextReview": "2027-01-07"
  }
}
```

Use the actual evaluation day. Both `declined` and `deferred` require
a reason and a later review date. For `adopted`, record the evaluation
and reason and omit the next date. Compare sequential, two-way and
four-way execution before adopting sharding. Check cache invalidation
and equivalent results, then measure again after adoption.

The UTC calendar starts at `opened` for pending evaluations and at
`nextReview` for a new review. The status changes from `scheduled`
to `warning` on the due day, `escalated` seven days later and `overdue`
after fourteen days. Removing local history or a prerequisite cannot
clear the ledger. Edit the reviewed decision in Git to resolve it.

## Review development tools

The doctor and `loop report` share the five [delivery decisions](../tools/loop/delivery.ts)
from [ADR 0009](adr/0009-keep-development-tools-extractable.md).
They remain due on 2026-12-30 until reevaluated. The same seven-day
escalation and fourteen-day release deadline apply to them, including
in a fresh clone without any run history.

Use `--second-consumer`, `--second-provider`, `--repeated-waits`,
`--unattended-recovery` or `--local-limit` as soon as the corresponding
[delivery signal](../tools/loop/README.md#delivery-review-32) is observed.
For example, `ci:doctor --second-consumer --record` saves the first
early signal in `doctor.json` under `signals`. Commit it. On evaluation,
update the corresponding decision in `delivery.ts` and remove its early
signal in the same commit. These reviews never change permissions.

## Interpret the evidence

Read `readings` for the cohort, sample and breach counts. Each unique
run contributes once. Timings use successful executions, grouped by the
[report comparison criteria](ci-reports.md#reading-the-numbers). A missing
or partial window reports `insufficient`. The versioned defaults count
five breaches in the latest twenty comparable observations for each
trigger. Missing observations cannot displace measured values.

- Type checks above 15 seconds and the longest independent wait above
  30 seconds. Jobs with prerequisites or an exclusive slot are excluded
  because their queue time can include mandatory waiting.
- A suite or deterministic build above 30 seconds on subsequent runs of
  the same candidate. Unknown candidates are excluded. This prompts evaluation of
  cacheability. It never authorizes reuse of a test result.
- Model downloads and estimated avoidable full work greater than zero.
  The latter needs an earlier affected selection for the same candidate,
  worker limit, platform and shard plan. Equal timestamps do not qualify. This is an estimate of job time.

Compare only matching worker limits and shard plans. For a split suite,
the slowest shard supplies one duration per run for both sharding and
cache recommendations. This measures the longest single partition.
Sharding uses the nearest-rank p95 for each suite over a complete window
and triggers above 60 seconds. A selector miss triggers immediately, even
on a failed comparison. Invalid gate evidence is excluded. Disabling an
unsafe optimization belongs to the selector and remains independent of
the review deadline.

Optional version 1 metrics fields are `modelDownloads` (nonnegative count),
`deterministicBuildMs` (nonnegative integer) and `selectorMiss` (boolean).
Omit unavailable measurements. Only actual observations can establish
zero or false. No product producer is installed by the doctor.

The following source conventions prompt immediate reviews without a
timing sample. Update the probes with any change to these conventions.

- TypeScript under `src/demo/` or `src/static-demo/` prompts E2E and
  accessibility reviews. Other source under `src/` prompts real inference,
  JIT/AOT, platform, benchmark and mutation testing reviews.
- Either product or a root `build:*` command prompts SBOM, signing
  and deployment reviews. Two named builds prompt a workspace review.
- A workflow mentioning `pull_request` prompts a merge queue review.
  This signal does not establish remote availability or protections.
