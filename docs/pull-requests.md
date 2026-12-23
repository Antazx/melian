# Pull request validation

[The PR workflow](../.github/workflows/pr.yml) listens to pull requests
against any base, including stacked branches. Opening, reopening, editing or pushing
to the PR starts a run. Edits include changes to the target branch. A title
or description edit also rechecks the PR. A newer run cancels only runs for that PR. No
additional push trigger runs the same plan. A conflict can prevent GitHub
from starting the workflow. Treat a missing check as pending.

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
the same [affected command](impact.md) used by the validation job. This
local command and the adapter below use local holds only. They do not
fetch [hosted audit history](weekly.md). To reproduce a hosted suspension
in this disposable clone, create a `.git/melian-audit-<scope>` marker for
each suspended scope before running either command. Use scope `all` when
the hosted history was unavailable.

```sh
/bin/sh ./bootstrap.sh
/bin/sh tools/ci/setup-gitleaks.sh
(cd tools/loop && npm ci --ignore-scripts --no-audit --no-fund)
bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
head=$(git rev-parse HEAD)
"$bun" --no-install run check:affected --base "$base"
"$bun" --no-install test ./tools/ci/hosted.test.ts
```

Check each exit code. The tests parse the workflow and shell programs,
execute the final gate with simulated provider results and run the actual
adapter against synthetic commits. To reproduce the adapter, create a
private temporary directory outside the checkout, then run
`"$bun" --no-install --no-env-file tools/ci/hosted.ts check:affected "$head" "$base" "$directory"`.
It supplies a hosted environment to the child for parity. Keep simulated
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
that runs only the documentation check omits both fields. A documentation
change under an applicable `audit-hold` runs the full suite and can include
both fields, including when unavailable hosted history suspends every scope.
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

The validation job uploads only aggregate JSON with seven-day retention
and a unique run and attempt name. It contains `melian-evidence.json` and
[the metrics sample](ci-reports.md) in `melian-metrics.json`. It excludes
payloads, paths, command
output, raw XML and the private receipt. A separate Linux job named
`ci-gate` runs even on dependency failure. It has no permissions, checkout
or artifact execution. It requires both provider jobs to succeed, an exact
head match and an artifact ID and digest from the upload step. A missing,
failed, cancelled or skipped job cannot satisfy it. Uploaded files remain
untrusted diagnostics. They cannot authorize a merge, deployment or release.

## Required repository settings

Require the GitHub Actions `ci-gate` check, up-to-date integration evidence
and independent review on protected branches. Restrict changes to workflows,
checkout and bootstrap code, lockfiles, hooks, selectors, manifests and
verification tools through protected ownership rules. Require review after
new commits and approval of first-time fork runs. For enforcement independent
of a PR's own workflow, require a trusted workflow through repository or
organization rules where supported. A contributor can change the workflow
or code in the PR and processes on one runner share an OS account.
Neither a checksum nor a same-runner receipt establishes independent trust.
Review sensitive diffs before relying on check results.

No settings are changed by this workflow. Confirm fork permissions, cancellation
on a second push, cache scope, artifact retention, check provenance, required
reviews and enforcement on GitHub. Local fixtures cannot prove those properties.
