# CI acceptance from a clean clone

Use a disposable full clone of a reviewed revision on native macOS ARM64.
Keep reports outside the checkout. Use synthetic inputs throughout.
The Local filter and Static demo have no production builds yet.

```text
clean head + fetched target
  ├─ trusted scanner → committed inventory + redacted Git history scan
  └─ plan → required jobs → artifacts + separate receipt → local gate
       ├─ stacked PR → affected work, full when uncertain
       └─ develop, main or integration group → full work
both hosted jobs + head/base match + uploaded report → ci-gate
separate release request → absent product blocks
explicit rehearsal → synthetic bytes + reviewed digests → promote or recover in memory
```

## Reproduce a contribution

1. Fetch the target. For a PR, check out its exact head and set `base` to
   the target tip's full commit ID. For a stack, let the selector find the
   merge base. For a merge group, check out `merge_group.head_sha` and use
   `merge_group.base_sha` as `base`. That parent must include the target
   tip and may contain earlier PRs. Integration requires the base to be
   an ancestor of the head. Check `git status --porcelain` before and after.
2. Follow [bootstrap](../README.md#local-bootstrap-macos-arm64) and
   [full setup](../README.md#full-local-validation) through installation
   of the loop dependencies and Gitleaks. Only provisioning needs downloads
   when caches are cold. Use no mailbox, model, Docker service or secrets.
3. Run the following from the root. The offline verifier checks that macOS
   denies a TCP connection before invoking `check:fast`. Use a separately
   verified actionlint binary for the optional local workflow syntax check.

```sh
bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
"$bun" --no-install ./node_modules/typescript/lib/tsc.js --noEmit
/bin/sh tools/ci/verify-offline.sh
actionlint .github/workflows/*.yml
"$bun" --no-install run check:impact --base "$base"
```

Choose one execution path below. The [PR adapter](pull-requests.md) runs
`check:affected` or `check:full`, checks event identity and reconciles
results. Network denial and actionlint above are separate local checks.
Run the [independent integrity recipe](pull-requests.md#local-reproduction)
from a trusted copy before relying on the result.

| Context or change | Command | Expected result |
| --- | --- | --- |
| Stack with a README-only change and no consumers or holds | `check:affected --base "$base"` | Only `docs` required. Zero test cases is valid here |
| Isolated loop source | Same affected command | Loop checks, architecture and docs |
| Functional inputs and component contracts | Same affected command | Root safety tests, hooks and connected components |
| CI, lockfile, shared event, unknown impact, missing history or active global hold | Same affected command | Full selection |
| PR to develop or main, or an integration group | `check:full` | All registered work, even for documentation |
| Scheduled comparison or suspected selector error | `ci:weekly --base "$base"` | Compare affected and full on one clean candidate. Investigate any hold |

Pass the selected command to `"$bun" --no-install run`. For full validation
run `export MELIAN_COVERAGE_BASE="$base"` in the same shell before both
`check:full` and `ci:gate`. Affected runs use their own merge base.
Assign the printed Evidence, Receipt and Metrics paths from one run to
the variables below.
Weekly audits already repeat both gates and emit their own [report](weekly.md).

```sh
"$bun" --no-install run ci:gate "$evidence" "$receipt"
"$bun" --no-install run ci:report "$metrics" terminal
"$bun" --no-install run ci:report "$metrics" json
"$bun" --no-install run ci:report "$metrics" html
"$bun" --no-install run ci:doctor --release
```

## Diagnose a blocked run

| Observation | Action |
| --- | --- |
| Required suite has zero tests, or a file is missing | Check the JUnit file names relative to the job directory and restore test discovery. Extra cases cannot replace a required file |
| Service startup or runtime failed | Inspect the readiness deadline and pinned installation. Report infrastructure failure separately |
| Missing job or shard, changed candidate, stale receipt or corrupt report | Reject the evidence. Reproduce from a fresh checkout with the same base and the original plan |
| Retry passed after failure | Keep the flaky result blocking. Isolate the failing command before another run |
| Expired review | Evaluate and version the decision in [the ledger](ci-doctor.md). New clones inherit committed entries only |
| Missing advisory report | The [advisory check](supply-chain.md) exits 2. Require fresh authenticated evidence where applicable. Unwaived high or critical findings block |

The full run exercises these failures with disposable repositories and
synthetic provider data in [gate](../tools/ci/gate.test.ts),
[runner](../tools/ci/full.test.ts), [provider](../tools/ci/hosted.test.ts)
and [supply-chain](../tools/ci/supply-chain.test.ts) tests.
For redaction, check the [report tests](../tools/ci/report.test.ts) and
the mandatory false-negative sentinel. Keep raw logs, paths, fixtures,
private receipts and credentials out of uploaded evidence.

## Rehearse a release

Run both [product requests](release-candidates.md). Expect exit 1 and
`product_unavailable` for each. With current reviews, use `--rehearse darwin-arm64`
and verify each retained file against its independent digest. Follow
[the promotion exercise](promotion.md) with two compatible patches per
destination. Expect one successful probe for healthy bytes, three probes
on timeout and one on smoke failure. Both failures must return 1 and
identify the verified previous digest. Stop if approval is missing,
bytes differ or a safe previous version is unavailable.

## Add a suite

1. Map the [component and consumers](impact.md#register-a-component).
   For example, add a root regression to `requiredFiles.root` in
   [the manifest](../tools/ci/manifest.ts) and include it in the
   [disposable runner fixture](../tools/ci/full.test.ts).
2. For a separate job, register its command, working directory and limits
   in [commands](../tools/ci/commands.ts), bind its suite and mandatory
   safety IDs in the manifest, and update the selector and report schemas.
   Register product obligations before removing the integration guard.
3. Prove that a relevant change selects it and an unrelated change has
   the intended scope. Verify failure on deletion, empty discovery and
   missing evidence. Compare the affected and full results before adoption.

## Observations and remaining checks

| Measured reference | Result |
| --- | --- |
| [PR #62](https://github.com/Antazx/melian/pull/62), clean local weekly comparison | 361 tests in each pass. Affected took 701.377 s and full took 718.289 s with one worker. No selector miss |
| [PR #63](https://github.com/Antazx/melian/actions/runs/51462659388), native macOS ARM64 | 367 tests locally in 305.072 s with four workers and on Actions in 1205.221 s with one. Both covered 152 of 155 measured changed lines |
| Same rehearsal, synthetic Releases and Pages | Both restored the approved previous digest on timeout and smoke failure. Missing approval and substituted bytes were rejected. No publication |

The integration target of 300 s was exceeded. These individual measurements
do not establish a trend. No billing data was collected. The next experiment
is to measure the slowest suite at one, two and four workers. Keep the
[synthetic benchmark](ci-benchmark.md) separate from suite timings. Gather
hosted metrics separately with [doctor history](ci-doctor.md).
Branch coverage, real inference, Linux builds, native AOT and browser
behavior remain unverified.

Follow the [protection recommendations](pull-requests.md#required-repository-settings)
for independent review, required `ci-gate` and an up-to-date base when
a queue is unavailable. PR jobs use read-only provider permissions and
need no repository secrets. A green run covers inventory and Gitleaks.
Current external advisories require a separate source. Verify fork isolation,
cancellation, enforced rules, queue behavior, scheduled audits and Dependabot
on GitHub before relying on them. The reusable promotion workflow has no
active caller. Environment approval, actual health and recovery are simulated.
