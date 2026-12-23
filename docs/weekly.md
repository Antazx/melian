# Weekly validation audit

From a clean, trusted macOS ARM64 checkout, follow the
[full setup](../README.md#full-local-validation) including Gitleaks and the
loop dependencies. After provisioning, the comparison runs offline. Keep the
output outside the repository. Use a fetched branch or a full commit ID.

```sh
bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
"$bun" --no-install --no-env-file run ci:weekly --base "$(git rev-parse HEAD^1)"
"$bun" --no-install --no-env-file test tools/ci/weekly.test.ts
```

The [schedule](../.github/workflows/weekly.yml) uses the same first-parent
comparison on Mondays at 04:17 UTC. It starts only when present on the
default branch `main`. It audits that revision, so it cannot reproduce every
historical PR. Use another base locally to investigate a specific stack.

## Reading the result

Both passes use the same head, tree digest, merge base, pinned runtime and
one worker, with separate run IDs and no task cache. The audit checks each
manifest and reruns the [gate](ci-gate.md) against its original receipt.
A dirty checkout, moving base, invalid evidence or mismatched platform
prevents a valid comparison. Exit 2 indicates unavailable audit evidence.
Exit 1 includes failures, instability and unresolved holds. Exit 0 requires
both passes and applicable security checks to succeed.

- `missed` lists omitted jobs that failed or were flaky in the full pass.
  A failure shared by both runs cannot hide another missed job.
- `unstable` records disagreements on shared job outcomes, reasons or test
  counts. A failure followed by a pass is flagged as `flaky` and still blocks.
  This comparison covers overlapping jobs. A single execution of an
  omitted suite cannot establish repeatability.
- The two metric samples include platform, duration, queueing, CPU, peak
  memory where available and test counts. `durationDeltaMs` subtracts the
  selected duration from the full duration. It is a single observation.
  Compare like cohorts using [CI reports](ci-reports.md). Linux and other
  product platforms remain unverified. Every audit requires `ci:doctor`
  to read this pair with a separate UUID for the selector comparison.
  A missing or empty command, a failed diagnosis or an invalid report
  fails the audit with `doctor: "failed"`.
- The local security pass checks the committed dependency and action
  inventory and verifies the Gitleaks binary before scanning the candidate
  and its ancestors. Unrelated refs are excluded. The hosted integrity job
  stages the approved tools outside the checkout and runs them against the
  object store on a separate runner. The comparison still runs after a
  security failure so it can retain any simultaneous selector miss.
  Only a successful integrity job for this SHA supplies security evidence.
  External advisory evidence remains unavailable under the
  [supply-chain policy](supply-chain.md). The full pass includes the hook
  integration tests. Absent products keep their declared exclusions.

## Review the diagnosis

The report, hosted artifact and workflow summary retain the selector
diagnosis in `doctor`, new topic IDs in `openings`, each known topic's
status in `reviews` and the release decision in `releaseBlocked`. Statuses
are `scheduled`, `warning`, `escalated` or `overdue`. An overdue review
blocks release. Reviews alone never fail the audit or suspend selection.
A failed diagnosis supplies no review verdict.

The audit leaves the decision ledger unchanged. To reproduce an opening,
use a trusted checkout at the audited revision. Set `report` to the path
of its verified `weekly.json` outside the checkout. With jq installed,
reconstruct just the two observations in a private directory.

```sh
set -eu
history=$(mktemp -d)
jq -ec '.affectedMetrics' "$report" > "$history/affected.json"
jq -ec --arg id "$(uuidgen | tr A-F a-f)" \
  '. as $audit | .fullMetrics + {run: $id, selectorMiss: $audit.selectorMiss}' \
  "$report" > "$history/comparison.json"
bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
"$bun" --no-install --no-env-file run ci:doctor --history "$history"
```

Review deadlines use the current UTC day. To persist a confirmed opening,
follow [the recording procedure](ci-doctor.md#record-the-first-warning)
on a trusted task branch with `--history "$history" --record`. Preserve
the original observation date when recording later. Review the change to
`tools/ci/doctor.json` before committing it.

## Retention and resolution

A local miss writes the first aggregate report to
`$(git rev-parse --git-common-dir)/melian-audit-<scope>`, shared across
linked worktrees. The [selector](impact.md) and its gate require the full
plan for every change touching the suspended class (`documentation`,
`functional` or `loop`). For mixed changes the selector checks every
component. Later successes preserve the hold. Local metrics follow normal
history retention. Fresh clones have independent local history. To resolve a local
hold, reproduce the miss in an isolated clean checkout, fix the selection,
add a regression and compare again. After review, archive the corresponding
marker outside the Git directory and rerun the comparison.

The hosted workflow retains aggregate JSON for 30 days, subject to repository
limits. It carries unresolved scopes forward in the immutable artifact name
bound to the scheduled run ID and attempt. Its fresh checkout probes normal
selection even during a hold. A later successful comparison alone cannot
clear the previous hold. Each PR reads only scheduled run and artifact
metadata using the built-in token with read-only Actions permission.
Candidate commands run without that token. PR artifacts never supply audit
state. No job writes branches, settings or issues.

The first scheduled run can start without history. Missing, invalid,
expired, rerun or older-than-nine-day evidence forces full selection across
all scopes. A failed security scan or shared test failure still fails the
workflow. A valid artifact with no selector miss preserves normal selection
unless there is an earlier unresolved hold.
PRs use full selection until the first usable scheduled result. When a
discrepancy appears, preserve the summary, affected scopes, run ID and
candidate in the reviewed fix before the artifact expires. After resolving
**all** outstanding holds, set `resolvedThrough` in
[weekly-history.ts](../tools/ci/weekly-history.ts) to the immediately
preceding schedule number in the reviewed fix on main. Only its successor
can start a fresh chain. PRs remain conservative until that audit succeeds.
If this first recovery audit fails, its report and artifact name record
`all` even if it detected no new miss. This keeps every scope suspended
for later schedules and for stacked PRs whose older policy has no record
of the attempted recovery. Inspect the new evidence before another reviewed
resolution. Outside this recovery step, a verified failure with no pending
holds and no miss leaves selection enabled.
