# Independent validation gate

[check:full](../README.md#full-local-validation) and [check:affected](impact.md)
invoke the gate in a separate
process as soon as the receipt is complete, including after failed jobs.
A failed job keeps exit 1. When the jobs pass, a gate failure blocks the
runner with exit 2. A missing receipt blocks validation.

To repeat the independent check, use the same trusted checkout and both
paths from one run. Keep the receipt under the controller's custody.

```sh
bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
"$bun" --no-install run check:full
# Set evidence and receipt to the printed Evidence and Receipt paths.
"$bun" --no-install run ci:gate "$evidence" "$receipt"
```

The runner hashes the exact manifest before launching jobs. For each job it
retains the original outcome and SHA-256 of the bytes it wrote. It creates
the private sibling file `<evidence>.receipt.json` only after verifying the
candidate and plan again. The gate checks the [registered work](../tools/ci/manifest.ts),
current Git HEAD and file digest, plan digest, exact artifact inventory,
job identity, result, suite, shard and counts. Pass the original receipt
separately. Never reconstruct it from downloaded reports or accept a receipt
chosen by the jobs. A hash cannot authenticate its own source. A trusted
checkout and controller are prerequisites. This local command provides no
isolation from processes running as the same user or hosted attestation.

## Decisions

Only exit 0 passes. Output contains fixed codes and a count of passed tests
on success. No runner output, supplied paths or raw reports are printed by
the gate. Once the receipt and manifest parse, failed service startup stops the gate
before it requires reports from jobs that could not start. Otherwise the
first matching condition below determines the result.

| Exit | Decision | Meaning |
| --- | --- | --- |
| 4 | `invalid_evidence` | Invalid invocation, missing, stale, extra, malformed or contradictory inputs, or an unauthorized substitution |
| 2 | `infrastructure_failure` | Runtime, report collection or service startup failed |
| 1 | `failed` | Required work failed, including an empty suite |
| 3 | `flaky` | Diagnostic retry passed after failure |
| 0 | `passed` | Every required job passed and all exclusions match the plan |

A full plan permits `intentionally_skipped` only for the two products marked
`never-introduced`. Only `loop-format` in a full plan can report `cached`.
Pass the same `--local-cache "$cache"` after both paths to replay a
[cached run](ci-cache.md). The gate recomputes the current key, checks
the private entry and compares it with `cacheKey` in the trusted receipt.
A missing or corrupt entry invalidates the replay.

After any readiness wait the gate verifies the current candidate. For affected
runs it also recalculates the plan against the named base and current checkout
using the original run ID. Affected runs and replays reject `--local-cache`.
Only jobs excluded as `outside-scope` may report `not_affected`. Missing or
changed evidence blocks the run even if a different plan would have selected
the same jobs.
The gate never reruns a job, switches providers or fills in absent reports.
Use a fresh run for a changed candidate. Keep evidence outside the checkout.

## Provider contract

The v1 receipt has `version`, `plan` (manifest SHA-256) and `jobs`, in any
completion order. Each job supplies `artifact`, `sha256` and `outcome`.
A supervisor may add `retry` (`passed` or `failed`) to a failed job only.
Preserve the original failure report and digest. A successful retry blocks
validation even if its own checks passed.

For a service-dependent run the supervisor adds a top-level
`"startup": {"timeoutMs": 1000}` to its receipt. After checking readiness it
atomically publishes the plan's run UUID as a JSON string in
`<receipt>.ready`. The gate polls this local marker until the configured
deadline of 1 to 5000 ms. A stale, missing or invalid marker blocks as infrastructure
failure. The gate never executes a supplied probe or contacts a network
endpoint. Use regular local files of at most 1 MiB for all inputs.

Filenames must match the plan exactly, including case. Use UTF-8 JSON
without a byte order mark. The gate accepts compact `JSON.stringify(value)`
or two-space `JSON.stringify(value, null, 2)` with an optional final LF.
The decoded value must reproduce the input in one of these forms. This
rejects duplicate keys, including contradictory outcomes in the same object.

In either a full or affected plan a provider may split a required suite
in place into consecutive nonempty shards numbered from 1. Excluded jobs
must keep their original, unsplit obligations. Use filenames
such as `tests-1.json` and `tests-2.json`. Every registered file must occur
exactly once and each report must account for its own files in plan order.
Every report supplies nonnegative integer queue and execution times
(`queueMs` and `durationMs`) in milliseconds. The gate sums the validated
reports. Pull requests split selected root tests into four shards.
Ordinary local runs use one shard per suite and no service or
diagnostic retry. [Runner tests](../tools/ci/full.test.ts) exercise two and
four synthetic shards through the gate. [Gate tests](../tools/ci/gate.test.ts)
also exercise startup and retry with synthetic evidence.

## Coverage and mandatory safety evidence

Run `check:full` as above. Inspect `manifest.json` for the targets, merge base
and required safety case, then `tests.json` or the numbered shard reports
for the observed results.
The runner accepts the named case only once, in its registered file, with
assertions and a passing JUnit result. A skipped, missing or renamed case
cannot be replaced by more passing tests or high coverage. The gate rebuilds
the obligations for each shard and checks the reported case IDs and threshold
decision independently of the runner's exit status.

Each selected root worker writes LCOV to its own private home and runs
the same control. Only the shard owning the safety test reports its ID.
After all root shards pass, the last finisher reports the combined coverage.
A line counts once per file and is covered if any shard hit it. A coverage
shortfall blocks dependent jobs. The gate rejects a missing or duplicate
aggregate. A failed or excluded suite cannot claim a complete measurement.

The current case `ci-forced-false-negative` injects a synthetic message and
a forced legitimate prediction into a digest-matched job report. The real
gate must reject it with a fixed error and no sentinel in its output. The
test guards Bun subprocess creation, Bun writes and fetch. It rejects the
marker even in arguments, environment or standard input to permitted Git
commands and checks for the file requested by the message. These are
observable CI effects only. There is no mailbox, model, agent, notification
or browser in this test.

### What Bun measures

The root test process runs a [control](../tools/ci/coverage-probe.ts) with
only the true path taken. Bun 1.3.14 on macOS ARM64 reports one function
called, three executable lines, two hits and no branch records. Missing, malformed or inconsistent
LCOV or a changed control result blocks the job. Raw LCOV stays in the
temporary job home. The current policy uses the following measures.

| Measure | Target | Current decision |
| --- | --- | --- |
| Changed lines | 90% | Compare hits with all measured changed executable lines, without rounding. A shortfall fails even with partial data. |
| Changed branches | 85% | `unavailable`. Require a probe that distinguishes both outcomes and verify branch mapping before enforcing. |
| Critical validator and policy lines | 95% | `never-introduced`. Register the real product sources and require complete line evidence when introduced. |

For `check:full`, the default base is the merge base of HEAD and the local
`refs/remotes/origin/develop`. No fetch occurs. For a different base, export
`MELIAN_COVERAGE_BASE` as its full 40-character commit SHA for both commands.
An invalid explicit base blocks the run. Without default history, changed
lines are `unavailable-no-base`, including on a clean HEAD. A total of zero
means there is no percentage to report.

For `check:affected` and its gate replay, `candidate.coverageBase` always
matches `impact.mergeBase`, even on a stack. The full-run override is ignored.
Incomplete history leaves the base null and changed lines unavailable.
An excluded root suite keeps the mandatory safety IDs in its obligation.
Its `not_affected` report has null counts and omits both safety and coverage.

The denominator intersects Bun line records with added or modified lines
in TypeScript sources, including untracked files. Tests, declarations,
generated output, skills and the control fixture are excluded. The runner
requests plain text diffs without color. A changed file with no readable
hunks counts as unmeasured. Coverage from subprocesses launched inside
individual tests is unavailable.
Changed sources without line records, including the separately executed
`tools/loop` and commands tested only by subprocess, increment
`unmeasuredFiles`. A nonzero count means partial evidence. A successful
run does not certify coverage of these files or either product.

### Activating real safety checks

When a product arrives, replace its `never-introduced` exclusion in the
same change. Register required commands and files, map each case ID to its
owning file in `safetyCases`, and test that deleting or skipping any one
case blocks the gate. Keep the CI case separate. Run product commands at
their own boundaries without importing product code into development tools.

- **Local filter** — Require the six synthetic scenarios in
  [AGENTS.md](../AGENTS.md), invalid events and model responses, timeouts,
  restart and deduplication. Repeat the forced false negative through the
  actual adapter. Check alerts, logs, memory, tools and outbound attempts.
  Measure all registered validator and policy lines, including uncovered
  files. Keep stub predictions separate from verified offline Laya runs.
- **Static demo** — Require escaped text, inert links and tracking content,
  no payload persistence, keyboard and accessibility checks, plus individual,
  bulk and reset flows offline after initial load. Observe attempted requests
  with browser instrumentation. Keep preview alerts separate from delivery.
