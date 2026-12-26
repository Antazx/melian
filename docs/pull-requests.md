# Pull request and integration validation

[The PR workflow](../.github/workflows/pr.yml) listens to pull requests
against any base, including stacked branches. Opening, reopening, editing or pushing
to the PR starts a run. Edits include changes to the target branch. A title
or description edit also rechecks the PR. Each edit gets its own concurrency
group so the loop can update the evidence after a push without cancelling
the run for that commit. Both validations must succeed. A newer push can
still cancel a previous push on the same PR. No additional push trigger
runs the same plan. A conflict can prevent GitHub
from starting the workflow. Treat a missing check as pending.

## Which combination runs

| Event | Candidate and base | Command |
| --- | --- | --- |
| PR against a stack parent | PR head and the actual target tip | `check:affected --base "$base"` |
| PR against `develop` or `main` | PR head containing the current target tip | `check:full` |
| [Merge group](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#merge_group) targeting `develop` or `main` | Group head and its queue parent | `check:full` |

```text
event -> checkout + verify base -> one validation plan -> upload -+
      -> independent inventory + secret scan --------------------+-> ci-gate
```

For a PR the workflow checks the event head, even when GitHub supplies a
temporary merge commit as `GITHUB_SHA`. The fetched target must match the
event base. Update an outdated PR branch and rerun before merging.
After retargeting a stack to an integration branch, require the new full run.

For `merge_group.checks_requested` the candidate is `merge_group.head_sha`
and must equal `GITHUB_SHA`. The parent `base_sha` may already contain
earlier PRs. It must include the fetched tip of `base_ref`, and the candidate
must include that parent. Each group has a separate concurrency key by SHA.
A rebuilt group requires its own evidence. Groups skip the PR download cache.

The full plan runs every registered check, including the root, hook and
loop suites together. When filter code is present the root suite must exercise all
registered scenarios, with 95% critical line coverage. The filter job
bundles the entry point and checks the fixed alert. Successful validation
retains that bundle, LICENSE and NOTICE alongside the candidate and base,
lockfile and bundle digests, Bun version and platform in the immutable
validation artifact. The gate requires its ID and digest. This PR artifact
is for inspection only. Release promotion requires separate evidence.

The integration adapter checks both revisions. Removing the filter or
adding unregistered TypeScript under `src/`, E2E or migration paths,
Playwright configuration or root build, migration or E2E scripts blocks
integration. See [verified artifact promotion](adr/0003-promote-verified-artifacts.md).

## Local reproduction

Use a disposable clean macOS ARM64 checkout at the event head with full
history. Fetch the actual base before starting. Set `base` to the full
base commit from the event. Run this integrity check in a clean clone
without credentials. Verify the pinned archive commit against the approved
[workflow](../.github/workflows/pr.yml) before running it.

```sh
set -eu
HEAD_SHA=$(git rev-parse HEAD)
BASE_SHA="$base"
git merge-base "$BASE_SHA" "$HEAD_SHA"
RUNNER_TEMP=$(mktemp -d)
mkdir "$RUNNER_TEMP/ci-home"
mkdir "$RUNNER_TEMP/approved"
git archive e67c8723afcde4cc8118f07ee9379ac22658f562 | tar -xf - -C "$RUNNER_TEMP/approved"
env -i HOME="$RUNNER_TEMP/ci-home" TMPDIR="$RUNNER_TEMP" PATH=/usr/bin:/bin GIT_NO_REPLACE_OBJECTS=1 HEAD_SHA="$HEAD_SHA" BASE_SHA="$BASE_SHA" \
  APPROVED="$RUNNER_TEMP/approved" /bin/bash -eu <<'CHECK'
objects=$(git rev-parse --absolute-git-dir)
cd "$APPROVED"
/bin/sh ./bootstrap.sh
/bin/sh tools/ci/setup-gitleaks.sh
cd "$objects"
bun="$APPROVED/node_modules/@oven/bun-darwin-aarch64/bin/bun"
"$bun" --no-install --no-env-file "$APPROVED/tools/ci/supply-chain.ts" inventory "$HEAD_SHA" >/dev/null
errors=$("$APPROVED/.melian-tools/gitleaks" git --log-opts="$BASE_SHA..$HEAD_SHA" --ignore-gitleaks-allow --redact --no-banner --log-level=error --no-color . 2>&1 >/dev/null)
test -z "$errors"
CHECK
```

In a disposable trusted checkout, provision the candidate's tools and run
the command selected above. For integration use the exact up-to-date PR
head or group head and set `base` to its full event base SHA.

For a stack, the local command and adapter use local holds only. They do
not fetch [hosted audit history](weekly.md). To reproduce a hosted suspension
in this disposable clone, create a `.git/melian-audit-<scope>` marker for
each suspended scope before running either command. Use scope `all` when
the hosted history was unavailable.

```sh
/bin/sh ./bootstrap.sh
/bin/sh tools/ci/setup-gitleaks.sh
(cd tools/loop && npm ci --ignore-scripts --no-audit --no-fund)
bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
head=$(git rev-parse HEAD)
git merge-base --is-ancestor "$base" "$head"
MELIAN_TEST_SHARDS=4 MELIAN_FULL_JOBS=3 MELIAN_COVERAGE_BASE="$base" "$bun" --no-install run check:full
"$bun" --no-install test ./tools/ci/hosted.test.ts ./tools/ci/full.test.ts
```

Check each exit code. The local worker cap still applies. The tests parse the workflow and shell programs,
execute the final gate with simulated provider results and run the actual
adapter against synthetic commits. To reproduce the adapter, create a
private temporary directory outside the checkout, then run
`MELIAN_TEST_SHARDS=4 "$bun" --no-install --no-env-file tools/ci/hosted.ts check:full "$head" "$base" "$directory"`.
For a stack, substitute `check:affected` in the adapter invocation and
use [the affected command](impact.md) in place of the ancestry and full
checks above.
The adapter supplies a hosted environment to the child for parity. Keep simulated
results out of performance history.

## Evidence and permissions

Two fresh hosted macOS ARM64 runners check out the event head by SHA and
verify the base. The integrity job extracts an approved tooling revision
by full SHA into a separate directory and runs it against the Git object
store. Review the pinned commit before updating the archive reference.
The candidate supplies only data to this job. It checks the committed dependency and
action inventory and scans only `BASE_SHA..HEAD_SHA` with redacted Gitleaks
output. A nonzero exit or diagnostic on the scanner’s error channel blocks
integrity, including Git errors that leave the scanner exit code at zero.
The step discards the diagnostic to avoid revealing private content.
An inventory alone gives no current advisory verdict. See the separate
[supply-chain policy](supply-chain.md) for required external evidence.
The validation job selects the local plan, reruns the [gate](ci-gate.md)
against the original receipt and reports the job manifest, selection
reasons, outcomes, timings, tests and cache hits. The summary and evidence
JSON include the combined coverage counts, measurement gaps and fixed IDs
of passed safety cases when the gate has verified that evidence. A plan
that runs only the documentation check omits both fields. Integration runs
the tests even for documentation-only changes. A documentation-only stack
under an applicable `audit-hold` also runs the full suite and can include
both fields, including when unavailable hosted history suspends every scope.
When a suite fails, the log lists failure counts and the first failing
case position per registered file in manifest order. Positions start at
one within each file's JUnit report. Zero means no position was reported.
Reproduce with the same revision, test selection and order. The position
is diagnostic only. Test names, messages and raw reports stay out of CI logs.

Provisioning and early validation errors can leave no report. They block
the PR. Only a completed adapter write enables the summary. Upload requires
the summary step to verify both regular files. Failed jobs can still
produce diagnostic evidence.

Each runner has read-only contents access. The validation job also reads
Actions metadata to apply [weekly audit holds](weekly.md). Only a separate
metadata step receives the built-in read-only token. Checkout discards credentials
and the shell starts the project commands with an explicit environment.
No repository secrets, environment credentials, self-hosted runners,
deployment privileges or privileged PR triggers are needed. Treat code
from the same repository and from forks as untrusted. Avoid running it
on a developer machine with credentials. Same-repository PRs may reuse
npm downloads scoped by PR, OS, architecture and loop lockfile hash.
The frozen install checks integrity and ignores package scripts. Forks
skip that cache. The [local task cache](ci-cache.md) stays disabled.
Keep credentials and sensitive data out of every Actions cache.

The validation job uploads aggregate JSON with seven-day retention
and a unique run and attempt name. It contains `melian-evidence.json` and
[the metrics sample](ci-reports.md) in `melian-metrics.json`. The filter build adds only
`local-filter/filter.js`, `LICENSE` and `NOTICE` when applicable. It excludes
payloads, local paths, command
output, raw XML and the private receipt. A separate Linux job named
`ci-gate` runs even on dependency failure. It has no permissions, checkout
or artifact execution. It requires both provider jobs to succeed, an exact
match on both head and base and an artifact ID and digest from the upload
step. A missing, failed, cancelled or skipped job cannot satisfy it. Uploaded files remain
untrusted diagnostics. They cannot authorize a merge, deployment or release.

## Required repository settings

Protect `develop` and `main` with required pull requests, independent
review and the unique `ci-gate` check from GitHub Actions. Restrict direct
pushes and bypasses. Use a [merge queue](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-a-merge-queue)
only after verifying the workflow runs on the target and GitHub requests
the check for every new group. GitHub limits queues to organization-owned
repositories. Private repositories also require GitHub Enterprise Cloud.
Use exact branch names in branch protection rules, since wildcard patterns
cannot enable a queue. The PR precheck still requires an updated branch
before enqueueing. The supervised loop does not enqueue or merge queued PRs.

Without a queue, select **Require branches to be up to date before merging**.
Serialize integrations and confirm the current target, base SHA, reviewed
head and successful full run immediately before merging. Changes to the
base alone may not trigger a PR workflow. Remote protection must close
the race after checkout. A new combination needs a fresh run, even if a
previous run passed. A changed final commit cannot inherit release evidence
from a different revision.

Restrict changes to workflows, checkout and bootstrap code, lockfiles, hooks,
selectors, manifests and verification tools through protected ownership rules. Require review after
new commits and approval of first-time fork runs. For enforcement independent
of a PR's own workflow, require a trusted workflow through repository or
organization rules where supported. A contributor can change the workflow
or code in the PR and processes on one runner share an OS account.
Neither a checksum nor a same-runner receipt establishes independent trust.
Review sensitive diffs before relying on check results.

No settings are changed by this workflow. Confirm fork permissions, cancellation
on a second push, cache scope, artifact retention, check provenance, required
reviews and enforcement on GitHub. Local fixtures cannot prove those properties.
