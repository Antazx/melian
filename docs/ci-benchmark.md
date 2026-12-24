# Benchmark deferred CI optimizations

Run the laboratory manually in a trusted, [provisioned checkout](../README.md#full-local-validation). Keep output outside the checkout. Use `native` only after checking the host and runtime. For translated execution set `MELIAN_EXECUTION=emulated`. The default is `unknown`.

```sh
bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
report=$(mktemp /private/tmp/melian-benchmark.XXXXXXXX)
MELIAN_EXECUTION=native "$bun" --no-install --no-env-file run ci:benchmark > "$report"
"$bun" --no-install --no-env-file -e 'console.table(JSON.parse(await Bun.file(process.argv[1]).text()).summary)' "$report"
```

This experiment measures synthetic processes. It cannot authorize a CI cache hit, satisfy a test obligation or measure product performance. The lab never reads or populates the [real format cache](ci-cache.md). It writes no CI history.

## Protocol

- Each repetition runs four builds and four tests. Each build sums consecutive integers through 12,000,000 plus its job index. Each test also checks the sum. The coordinator derives the expected bytes independently using the triangular number formula. It checks the trial ID, shard, assigned jobs, inputs, hit status, outcome and exact bytes. Missing, stale, partial, duplicated or changed results, a timeout, unavailable resources or candidate drift abort the comparison with exit 1 and no report.
- Compare one, two and four Bun processes with round-robin assignments and no reuse. Each shard uses a private working directory, home and temporary directory. Each writes the same exclusive filename within a trial. Successful independent writes and matching reports demonstrate separation of these files. Processes run as the same user and have no security sandbox of their own.
- Compare two serial cache policies in separate, temporary directories. The static policy reuses builds only. The hypothetical policy also reuses test outputs. Within each group, run cold, repeat unchanged, then increment every input by one with entries still present. Changed inputs must miss and match the changed serial control. Cache keys cover job and input within the disposable group. A persistent cache would also need the full toolchain, environment and trust boundary.
- Rotate group order over ten rounds. Wall time includes worker startup, cache access and result verification. CPU is summed worker time. The sum of worker peak resident sizes is an upper bound on simultaneous worker RSS. Both exclude the coordinator. `p50` and `p95` use nearest ranks across the ten repetitions, so p95 is the slowest. `deltaP50Ms` subtracts the matching uncached serial median. Each row gives jobs, hits and isolated workers per repetition. The JSON includes every timing and the source and platform identifiers for comparison.

## Local observation

On 2026-12-23, commit `4bd7cd08928171e100b9450bd78b0d2529165e34` ran on native macOS 27.0.1 ARM64 with Bun 1.3.14, 18 available CPUs and 64 GiB of host memory. Other suites were running on the host. There was no dedicated CPU or memory reservation. All 100 samples and 140 isolated worker reports matched the expected outputs. An independent calculation from the samples confirmed the percentiles, deltas and hit counts. Durations and deltas below are in milliseconds. CPU and summed peaks are medians. Values are rounded after comparison.

| Policy and phase | Shards | p50 | p95 | Δ p50 | CPU | Sum of peaks (MiB) | Hits |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Uncached | 1 | 86.8 | 88.6 | 0.0 | 129.2 | 67.7 | 0 |
| Uncached | 2 | 63.0 | 65.1 | -23.7 | 200.2 | 129.7 | 0 |
| Uncached | 4 | 52.9 | 58.0 | -33.8 | 297.0 | 246.7 | 0 |
| Uncached, changed inputs | 1 | 86.8 | 90.1 | 0.0 | 130.7 | 67.4 | 0 |
| Static cold | 1 | 88.1 | 92.3 | +1.3 | 133.2 | 68.8 | 0 |
| Static warm | 1 | 59.5 | 61.0 | -27.2 | 105.3 | 68.0 | 4 |
| Static invalidated | 1 | 87.3 | 91.2 | +0.6 | 129.6 | 66.6 | 0 |
| Hypothetical cold | 1 | 87.5 | 91.8 | +0.7 | 132.4 | 68.8 | 0 |
| Hypothetical warm | 1 | 26.5 | 29.1 | -60.3 | 43.1 | 52.8 | 8 |
| Hypothetical invalidated | 1 | 87.2 | 90.1 | +0.4 | 128.3 | 67.2 | 0 |

## Next review

Four processes saved 33.8 ms at the median while consuming about 2.3 times the worker CPU and 3.6 times the sum of peak RSS. The hypothetical warm run executed zero tests. The experiment says nothing about the determinism of real suites or their ability to find regressions after reuse.

Keep fresh test execution. Review caching again on 2026-12-30. Replay input changes and failures against uncached controls before extending the current static cache.

## Root suite and loop launcher, 2026-12-24

On native macOS ARM64 with Bun 1.3.14, the test tree at `10eb9c2` gave these single observations with JUnit and LCOV enabled. The two partitioned trials used the proposed round-robin order and separate output directories. At most three processes ran at once.

| Root shards | Elapsed | Tests | Assertions | Distinct lines hit |
| --- | ---: | ---: | ---: | ---: |
| 1 | 109.7 s | 197 | 1,959 | 2,307 |
| 2 | 70.5 s | 197 | 1,959 | 2,307 |
| 4 | 46.7 s | 197 | 1,959 | 2,307 |

The multiset of file and case names matched. The union of hit file and line pairs matched exactly. Bun reported 2,816 instrumented lines in one process and 2,827 with four shards. It supplies no branch data here. Keep each LCOV report private until the gate combines the results. Reproduce the partition with `MELIAN_TEST_SHARDS=4 MELIAN_FULL_JOBS=3` on [full validation](pull-requests.md), then repeat with two shards and with the shard setting unset.

In a separate four-worker loop comparison, replacing the launcher’s Perl-based checksum command with the system OpenSSL SHA-256 command took 160.0 s against 203.8 s. Both runs passed 167 cases and 1,519 assertions. Both rejected a missing or modified Bun before execution. The launcher checks every invocation.

These local observations are separate from hosted timings. Compare the PR validation artifact with the [previous hosted run](https://github.com/Antazx/melian/actions/runs/51468132073) on the same runner family. Keep serial weekly comparisons, fresh tests, timeouts and the [coverage gate](ci-gate.md) in place.
