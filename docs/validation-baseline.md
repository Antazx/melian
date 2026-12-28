# Validation cost and guarantees baseline

Measured revision `ec927beb2743e5ab4ef89ec6558302c81bb885f1`

This baseline supports [initiative #83](https://github.com/Antazx/melian/issues/83). [ADR 0010](adr/0010-test-observable-behavior-at-the-lowest-effective-cost.md) preserves the strategy from its [original commit](https://github.com/Antazx/melian/commit/0af67d0f105e0a96c9fca3a56f01e86134456245).

## Local evidence

Measured on 2026-12-28 on native macOS 27.0.1 arm64 with 18 logical CPUs, 64 GiB RAM, pinned Bun 1.3.14 and TypeScript 5.9.3. Each scenario used a clean, full-history disposable checkout of the measured revision with root, loop and scanner dependencies copied from a preprovisioned tree. Setup was outside timed commands. No explicit format or test-result cache was reused. The OS cache was left as found.

The process environment used isolated `HOME` and `TMPDIR`, system `PATH`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_TERMINAL_PROMPT=0` and `MELIAN_EXECUTION=native`. Only full runs set `MELIAN_COVERAGE_BASE` to the measured revision. Use `./node_modules/@oven/bun-darwin-aarch64/bin/bun --no-install run` with `check:fast`, `check:full`, `check:impact --base <revision>` and `check:affected --base <revision>`. Preview each affected scenario with `check:impact`. Supply `origin/absent-sample` as the base for the clean-tree uncertain scenario.

For the other affected scenarios, append a blank line followed by `Local validation sample.` to `README.md`, or append `// Local validation sample.` to exactly one of `tools/loop/report.ts`, `src/filter/index.ts` or `tools/ci/fast.ts`, respectively. Keep the four edits in separate checkouts.

Run order was fast, offline and full twice, then the five affected scenarios twice in table order. Validation commands ran serially. Scratch setup and impact previews overlapped the first fast run. Background load varied without imposed stress. No retries were made.

| Route | Seconds | Workers | Load | Tests |
| --- | ---: | ---: | ---: | ---: |
| Fast | 149.92/123.58 | 2/2 | 11.70/11.42 | 229 |
| Offline | 190.24/122.27 | 2/2 | 10.21/7.69 | 229 |
| Full | 428.46/576.21 | 2/1 | 11.25/7.91 | 407 |
| Documentation | 1.11/1.21 | 2/2 | 7.17/7.32 | 0 |
| Isolated loop | 222.85/235.11 | 2/2 | 7.17/7.32 | 175 |
| Functional | 127.74/134.07 | 2/1 | 6.43/6.49 | 232 |
| Global | 686.53/350.48 | 1/2 | 6.50/4.67 | 407 |
| Uncertain | 365.96/360.73 | 2/2 | 10.90/7.42 | 407 |

Paired values are attempts one and two. Seconds are wall time from `/usr/bin/time -lp`. Workers are effective ceilings from metrics, with the offline default shown. Load is the one-minute `uptime` reading immediately before execution. Tests are per attempt. Total descendant process launches were unavailable. Both full `loop-tests` jobs took 286.069/440.412 seconds. Worker ceilings and load varied, so the pairs describe cost under the observed conditions.

## Offline evidence

`/bin/sh tools/ci/verify-offline.sh` passed twice. The network-denial probe returned `EPERM` both times. The offline run exercised the fast path and produced 229 test results per attempt. Fast and offline runs do not issue a full validation gate receipt.

## Selected work and mandatory evidence

Fast ran format, lint, types, Knip, docs, architecture and root tests. Documentation selected docs only. Isolated loop selected docs, architecture, loop-format, loop-types and loop-tests. Functional selected the fast jobs plus hooks-tests and local-filter. Full, global and uncertain each selected the union of functional and isolated loop, for 12 jobs. Static demo was explicitly skipped because it has no suite.

All 12 full and affected receipts and automatic gates passed. Instrumented root runs observed all 12 mandatory cases, including 11 filter cases and `ci-forced-false-negative`, and critical coverage of 267/267 lines. Full measured changed coverage of 0/0. Functional and global each recorded 0/0 measured lines and one unmeasured file. Changed coverage was unavailable for uncertain scope because the base was absent. Branch coverage was unavailable. Documentation and isolated loop produced no coverage or mandatory filter safety observation. Existing thresholds are 90% lines, 85% branches and 95% critical coverage.

## Hosted evidence

[PR #82 first attempt](https://github.com/Antazx/melian/actions/runs/52030414863) used head `6c1b03e69842fcc160a289700562ff0c236b1470`, with a tree identical to the measured revision, and develop base `c8916d918e2756963e3cbe841f5c83a4ccf22bed`. macOS 15 validation and integrity and the Ubuntu `ci-gate` passed. The verified artifact recorded 528.508 seconds for full evidence and 369.604 seconds for loop tests. From workflow start to update was 578 seconds. Four root shards contributed to 407 tests, with 12 mandatory safety cases, critical coverage of 267/267 and changed coverage of 0/0. Branch coverage and other hosted resources, load and cache observations were unavailable. No results were reused.

PRs #80 and #81 failed root tests on their first attempts. Their reruns do not count as clean first attempts. PRs #81 and #82 documented delayed reproductions. Precise historical causes are unknown.

## Observable guarantees

| Observable regression | Existing check | Boundary | Proposed replacement |
| --- | --- | --- | --- |
| Missing safety case, insufficient coverage or a receipt that does not match the candidate | `tools/ci/gate.test.ts`, `tools/ci/full.test.ts` | Test process, evidence artifact and admission decision | Test rejection rules directly and retain full evidence generation and artifact verification. |
| Affected scope skips required work or fails to select every job for an uncertain base or a hold | `tools/ci/impact.test.ts`, `tools/ci/weekly.test.ts` | Git revisions, routing decision and independent weekly run | Test scope decisions directly and retain Git fallback and independent scheduling checks. |
| Offline verification permits network access, or hooks or tool verification accept an unsafe environment | `tools/ci/supply-chain.test.ts`, `tools/ci/hooks.test.ts`, `tools/ci/offline.test.ts` | Process environment, executable provenance and network enforcement | Retain real hook, executable and network-denial checks. |
| Doctor deadlines, release or promotion fail to stop safely or restore state | `tools/ci/doctor.test.ts`, `tools/ci/release.test.ts`, `tools/ci/promotion.test.ts` | Time limits and persisted state across processes | Test decision rules directly and retain an exercised deadline, release and restoration path. |
| A candidate publishes with stale or missing hosted evidence | `tools/ci/hosted.test.ts`, `tools/loop/publish.test.ts` | Workflow, artifact and exact revision at publication | Test receipt decisions directly and retain independent hosted checks and a publish rejection path. |
| A stale claim or grant permits work, or a handoff crosses isolation | `tools/loop/authority.test.ts`, `tools/loop/claim.test.ts`, `tools/loop/handoff.test.ts`, `tools/loop/review.test.ts` | Authorized runner, implementer and independent review | Test pure claim and grant decisions directly and retain real isolation and independent rejection checks. |
| Interrupted writes corrupt recovery, or integration omits a parent or closes early | `tools/loop/recovery.test.ts`, `tools/loop/integrate.test.ts` | Disk state, real Git parentage and final closure | Retain real interruption, recovery, two-parent integration and closure checks. |

Decision-only loop tests can repeat fixture, pilot, candidate, Git, claim, implementation and commit setup before reaching the decision. Measure direct contract tests as a replacement for that setup, with failing controls for each protection moved. Keep process-level evidence where authority, isolation, recovery, publication or Git state determines the result. The inventory was 7,591 lines across 14 CI test files and 4,014 lines across 11 loop test files, counted with `wc -l` on tracked `tools/ci/*.test.ts` and `tools/loop/*.test.ts`. Repeat the inventory as context for the measurements.

## Before-and-after protocol

For the paired comparison in [#91](https://github.com/Antazx/melian/issues/91), compare the same eight routes and edits at the recorded baseline and candidate revisions, with pinned versions, full history, the same native host, fresh isolated checkouts and matching dependency and cache preparation. Separate setup, impact preview, timed validation, offline denial and hosted delivery. Fix the worker ceiling per route for both revisions and record the effective ceiling. Keep the documented coverage and safety requirements, and record selection, wall time, test counts, process counts when observable, receipts and verdicts.

Use controlled load. Choose and record a one-minute load band during a calibration run, pause other planned work, sample `uptime` every ten seconds for one minute before launch and start only while the readings stay in that band. Record load at start and finish. Keep and flag any run that drifts after launch. Alternate baseline and candidate order for paired measurements. Report medians and ranges with sample counts. Track advisory targets of 10 s for fast, 30 s for affected or documentation, 120 s for an ordinary PR, 300 s for integration and 900 s for release.

Record every attempt with no retries. Investigate failures, preserve their evidence and restart the final sequence only after a fix on a new candidate revision. Require ten consecutive local `check:full` passes on one unchanged candidate, including controlled load, without alternating other revisions during that streak. Run the first seven without synthetic load. For runs eight through ten, start one local CPU worker (`/bin/sh -c 'while :; do :; done'`) one minute before validation. Use the same worker count and warm-up for each loaded run. The worker performs no file or network I/O. Track its PID, stop it after each run or on interruption, and reap it on wrapper exit. Bound its lifetime with a 20-minute watchdog and record any watchdog termination as an interrupted attempt.

Verify offline and hosted checks independently on the final candidate. Keep raw timings and logs outside Git and share only safe aggregates and stable failure codes. Require independent reviews and fresh human approval of protected controls and merge.

Changing either frozen record requires independent comparison against the original evidence before updating `verify-baseline.sh`. The digest check establishes byte identity only.
