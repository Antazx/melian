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
reports. Ordinary local runs use one shard per suite and no service or
diagnostic retry. [Runner tests](../tools/ci/full.test.ts) exercise two and
four synthetic shards through the gate. [Gate tests](../tools/ci/gate.test.ts)
also exercise startup and retry with synthetic evidence.
