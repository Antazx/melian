# Supervised mission, recovery and emergency controls (#24–31)

Use a trusted runner checkout separate from the target clone. Run commands
from this directory with a trusted PATH, HOME, Git configuration and gh
session. Never load shell settings or dependencies from the target.
Each mission targets one approved child in Antazx/melian and integrates into develop.
Start and status are read-only on GitHub. Only an explicitly approved claim
can add the verified operator as assignee. Implementation and publication each require
separate supervised invocations. Integration requires an explicit grant and
a fresh human decision before the runner can merge.

## Provision and test

On macOS ARM64 with npm, Git, shasum and the system `/usr/bin/openssl`, install from the reviewed lockfile.
npm verifies package integrity. The launcher checks Bun's SHA-256 and version
before running TypeScript, with automatic installation disabled.

```sh
npm ci --ignore-scripts --no-audit --no-fund
node_modules/.bin/tsc --noEmit
node_modules/.bin/prettier --check '*.ts' tsconfig.json
node_modules/@oven/bun-darwin-aarch64/bin/bun test
```

The standalone architecture test scans this directory and requires all
non-builtin imports to resolve inside it. Reproduce it from `tools/loop`
with `node_modules/@oven/bun-darwin-aarch64/bin/bun --no-install ./boundaries.ts --standalone`.
The [root validation command](../../README.md#fast-local-validation) scans
all of `tools` with the root dependencies and two dependency manifests
available. Neither run needs the other installation.

Tests run the launcher against empty disposable Git repositories with a
simulated gh and no global Bun on PATH. No credentials or Docker required.
Verified on Darwin arm64 with Bun 1.3.14 and TypeScript 5.9.3. Linux is untested.

## Supervised use

Use a normal standalone clone with exactly one fetch and push URL,
`https://github.com/Antazx/melian.git`. Use authenticated gh with API
pagination and slurp support. Review the title and full body of the child including
the acceptance checklist. Compute the revision from the same reviewed data.
The command below prints JSON for review and its digest, without writing policy.

```sh
gh api --hostname github.com --method GET repos/Antazx/melian/issues/67 |
  node -e 'const {title,body}=JSON.parse(require("fs").readFileSync(0,"utf8")); const text=JSON.stringify([title,body]); console.log(text,require("crypto").createHash("sha256").update(text).digest("hex"))'
```

In a private, unsynced directory outside Git at
`~/Library/Application Support/melian-loop/Antazx/melian` (mode 0700),
create `policy.json` with these keys. Add the optional implementation grant
below before starting if authorized. Substitute the independently
authorized GitHub login and approved digest. Keep permissions at 0600.

```json
{"account":"YOUR_LOGIN","requirements":"APPROVED_SHA256","scope":{"issue":67,"parent":66,"prerequisites":[]}}
```

Only after authorization, run the following with an absolute clone path.

```sh
./loop start 67 /absolute/path/to/clean-clone
./loop status
```

Success prints the same JSON on restart, including the verified develop SHA,
mission ID, read-only permissions, waiting reason and next action.
Adjacent mission.sqlite stores SHA-256 fingerprints of requirements, comment
bodies, parent context, target path and policy (including runner source).
These identify revisions without retaining tracker text. They cannot reconstruct
deleted content. Status reads locally even when GitHub is offline. A nonzero
exit means stop and inspect the policy, eligibility, connectivity and existing
state. Preserve existing or damaged state. Use the recovery steps below for a pending claim.

List every native prerequisite as an object with its numeric `issue` and
archived `mission` UUID. Each must still be closed as completed at the
recorded time, with its verified integration present in the current base
under [ADR 0005](../../docs/adr/0005-verify-ticket-completion.md).
Changed dependencies, missing proof or a reopened issue block work.

Once status shows `complete`, retain the final report and run
`./loop archive MISSION_UUID /absolute/path/to/primary-checkout`. The exclusive
operation moves the private policy, recovery snapshots and mission database
into `completed-MISSION_UUID`, moving the database last. The project incident
controls and evidence for later prerequisite checks remain in place. Never
overwrite an active policy.

### Automatic retirement after archive

Only a reviewed policy with the explicit `retire` permission authorizes
retirement. It is not a standalone command. Use the reviewed runner that
completed the mission and the original primary checkout. The stored target
digest alone cannot locate or authorize a checkout. `./loop archive MISSION_UUID`
still archives without a checkout. It leaves authorized retirement pending.
Legacy archives without a grant or creation receipts remain usable as evidence.

The runner checks the archived policy, recovery snapshot, completion record,
operator, closed issue, merged PR, exact merge parents and tree, branch rules
and a fresh fetch of `origin/develop`. Later commits on `develop` are allowed
if the recorded merge remains an ancestor. Before each removal it checks
ownership, worktree registration, revisions, locks and local files. It removes
only the mission checkout and its recorded detached `integrated` and optional
`recheck` checkouts. It then asks Git to delete the exact integrated local
mission branch with `branch -d`. It never forces removal, changes the primary
checkout, deletes a remote branch or searches for unrelated worktrees to remove.

The isolated worker installs dependencies outside these checkouts. A tracked
dependency must match its reviewed Git blob and mode, just like any other
tracked file. There is no provenance for a local dependency installation.
Untracked or ignored files, including `node_modules`, modified files, links,
nested repositories and unexpected directories require retention. Preserve
them for inspection. Do not delete files to make a check pass.

Read `state: archived` separately from `retirement`. Resource states distinguish
`removed`, `absent`, `retained` and `pending`. An absent optional checkout was
never created. A completed journal describes the original resources even if
their names have since been reused.

- For `target-required`, supply the original primary checkout. For pending
  verification, check the incident controls, worker lock, approved runner,
  account and origin availability before retrying.
- For a refusal or ownership mismatch, inspect the retained resources and
  preserve local work. A recorded refusal is terminal. Rerunning archive does
  not retry a refused deletion. Missing permission requires a separate review.
- After interruption, rerun the same archive command before provisioning a
  new policy. The runner finishes pending archive moves by identity, reconciles
  recorded removals and checks the remaining resources again. An unresolved
  removal intent with a present resource requires manual inspection. Recovery
  never republishes, merges or closes the issue again. `./loop recover UUID`
  is for a damaged active mission, not archived retirement.

Provision the next reviewed policy after archive. Keep the private archive,
creation receipts and journal with the project controls. The offline
`/bin/sh ./verify-retirement.sh BASE_SHA CANDIDATE_SHA` checks closure
validation, filesystem inventory and interruption decisions in scratch
storage. Run the native integration and recovery tests separately for actual
Git registration, authorization, remote evidence, branch deletion and
interruption behavior.

For the synthetic filter use `verify-filter.sh` for criteria 1–4 with the
pinned Bun, TypeScript, Bun and Node types, bun-types, undici-types and Zod
archives. It provisions the subset in scratch, checks types, runs the
filter suite and exercises the bundled entry point offline.

## Replace a stopped precommit mission

If a platform correction is needed before the first functional attempt,
return a scope wait and stop the old mission. Inspect and preserve its
worktree. After the correction is reviewed and integrated, use the new
trusted runner with the unchanged protected policy and the old trusted
runner directory available for fingerprint comparison.

```sh
./loop restart OLD_UUID /absolute/path/to/clone --approve-restart /previous/trusted/tools/loop NEW_DEVELOP_SHA
./loop claim NEW_UUID /absolute/path/to/clone
```

This transition requires a stopped scope wait, zero charged attempts,
the original HEAD and a current backup. It verifies the old grant and
rechecks ownership, requirements, comments, parent, prerequisites and
a new develop revision matching the approved SHA. Rejections are recorded
using the prior runner’s `unknown` operation for compatibility. It retains the old tables and snapshots
privately under their prior UUID in the same SQLite transaction. Only the
confirmed assignment carries over. Check status after interruption and
use the new UUID for a clean worktree and fresh reviews. Never use this
operation to resume a committed, reviewed or published candidate.

### Correct an omitted file before the first attempt (#95)

Use this route only after the recovery code is integrated into `develop`.
Keep the old runner, worktree and `policy.json` intact. Check `./loop status`
for a stopped scope wait with no functional attempt. Inspect the old
checkout, including ignored files. Pending work, missing creation receipts,
a stale backup or conflicting ownership block this route.

Fetch `origin/develop` in the primary clone. Review an independent, clean
copy of the runner at that exact revision. The base may be unchanged when
it already contains this recovery code. For each authorized replacement,
create a new private `files-OLD_UUID.json` alongside `policy.json` (0600,
single link). Supply only a nonempty JSON array of additional literal
paths, for example `["bootstrap.sh"]`. The combined limit is 64 distinct
files. No other policy fields can be supplied.

From the reviewed runner, inspect the proposed fingerprint separately.

```sh
./loop fingerprint /reviewed/copy/tools/loop --add-files OLD_UUID
```

Obtain approval for the old UUID and runner, the current develop SHA,
the exact additions and this fingerprint. Never derive the approved
argument from the executing checkout at restart time.

```sh
./loop restart OLD_UUID /absolute/path/to/clone --approve-files /previous/trusted/tools/loop DEVELOP_SHA APPROVED_FINGERPRINT
./loop status
./loop claim NEW_UUID /absolute/path/to/clone
```

The replacement starts at `claimed` with the verified assignment and
previously charged time. It keeps the old records and recovery snapshots
in the existing restart transaction. Inspect status after interruption.
If the new UUID is already present, continue with its indicated step.
If checkout creation stopped before writing ownership receipts, preserve
the checkout for inspection. Neither claim nor resume can adopt it.
Never repeat the assignment. Keep the additional files with the original
policy until archive moves them together. Reviews, publication and
integration still require their own checks and approvals.

## Replace an unpublished candidate after develop advances (#99)

Use this only for `review-blocked` with a `protected` result awaiting
`operator-review`. Record the current UUID, base, candidate, tree, charges
and review before stopping. Keep the prior runner, policy, file grants,
checkout and failed evidence. Inspect ignored files too. Stop the mission
with its trusted runner and verify `priorStep` with `./loop status`.

Fetch `origin/develop` in the primary clone. Review a separate clean runner
from that exact new tip. Compare `AGENTS.md` and the skills included in
the policy fingerprint with the previous runner. Stop if they changed.
This procedure retains the approved instructions. A mismatch during
verification can trigger the tampering stop.
From the new runner's `tools/loop` directory, preview the policy
with the unchanged grants and the time and attempts already spent.

```sh
./loop fingerprint "$PWD" --replace-candidate OLD_UUID
```

Obtain approval for the old UUID and runner, exact new develop SHA,
fingerprint and old candidate SHA. Run from the reviewed integrated runner.

```sh
./loop restart OLD_UUID /absolute/path/to/clone --approve-candidate /previous/trusted/tools/loop NEW_DEVELOP_SHA APPROVED_FINGERPRINT OLD_CANDIDATE_SHA
./loop status
./loop claim NEW_UUID /absolute/path/to/clone
```

The old base must be the common ancestor where the two histories split.
Pending files, missing ownership or current backup, exhausted budgets,
changed scope, a publication checkpoint, a remote mission branch, a PR
for it or an advertised ref pointing at the candidate block replacement.
Git cannot prove that a removed ref never existed. Stop for inspection
if there is other evidence of publication. Inspect status after interruption.
A successful
restart preserves the old tables and snapshots and reuses the assignment.
Claim prepares a clean checkout at the new base. Use the prior diff only
as a reference for a fresh supervised implementation. Revalidate, confirm
the new tree and repeat reviews and approvals for the new pair of commits.

## Claim and prepare a worktree

Use a trusted standalone clone and trusted Git configuration, hooks and
credential helpers. Review the ID, account, repository, requirements and
develop SHA printed by start. Only approve the real pilot when authorized.
Replace the placeholder with that exact mission UUID.

```sh
./loop claim MISSION_UUID /absolute/path/to/clone --approve-assignment
./loop status
```

The approval covers one additive GitHub assignment request for the approved child. GitHub
cannot reserve an unassigned issue atomically. The runner checks ownership
before and after the request and again before handoff. An unexpected owner,
multiple assignees or changed scope stops preparation. The project SQLite
writer lock excludes concurrent claim processes on this machine. A lock
file can remain after exit. The operating system releases the lock.

The runner fetches develop from origin and requires GitHub, FETCH_HEAD and
origin/develop to match the frozen SHA. It creates branch
`codex/mission-UUID` at that commit in
`~/.codex/worktrees/mission-UUID/melian`. The original checkout stays in
place. The prepared result names the path and branch. Status shows the last
local checkpoint and grants no permission to edit.

### Interrupted operations

Inspect status first. To reconcile a recorded intent, omit the approval.

```sh
./loop claim MISSION_UUID /absolute/path/to/clone
```

- `claiming` requires the approved account as sole assignee. An unknown
  response never results in an automatic second POST.
- `denied` and `contested` require operator review. The runner records a
  rejection if GitHub reports a refusal or the assignment response conflicts
  with the approved issue and sole owner. It will not repeat the write.
- `claimed` requires a fresh successful fetch before creating a worktree.
- `creating` reconciles the Git registration, branch, checkout and index.
  Creation can proceed if both the path and branch are absent.
- `verifying` rechecks a previously prepared checkout. A missing or
  conflicting checkout stops the handoff. Preserve it for manual inspection.
- `prepared` records a successful handoff. Repeating claim fetches develop again and revalidates it
  without resetting the branch or discarding edits.

A nonzero exit always stops work. Do not remove the database or retry
a write to recover. Inspect conflicting evidence with the maintainer.
Older read-only snapshots remain inspectable. Their policy fingerprints
do not authorize the updated runner.

The CLI tests use local Git remotes and a simulated tracker. They interrupt
the runner after each external effect and exercise concurrent claims,
fetch failure and preservation of local changes. No live assignment is tested.

## One supervised implementation

Use a reviewed runner checkout including its `.agents/skills` directory.
The minimal policy permits preparation only. For implementation add this
`implementation` property to the private policy **before start**. Replace
the synthetic example with the exact approved paths and relevant decisions
from the parent and ADRs. Pin dependencies in the scope above.

```json
{
  "implementation": {
    "files": ["check.sh", "value.ts"],
    "decisions": ["Test the public type check locally."],
    "seconds": 900,
    "attempts": 4
  }
}
```

Allow 1–64 literal relative paths, 1–7200 seconds of cumulative worker and
review time and 1–10 functional attempts including corrections. The review
timer includes local Git inspection and parallel review wall time. Tracker
reads and time between invocations are excluded. The approved policy, runner
and skill contents are fingerprinted. A changed scope stops work. Do not
change the policy under an active mission.

**Supervision is required.** The macOS runner launches the entire worker
under `/usr/bin/sandbox-exec` with a deny-by-default profile. It supplies
a separate scratch HOME next to the worktree and a fixed PATH. It permits
reads of the candidate, approved executable, runner dependencies, guards
and system libraries and tools. Only the scratch directory and exact
approved files in existing directories are writable. Diagnosis has scratch
access only. Do not put credentials in any of these locations. Git metadata
in the main clone, the operator's HOME, network and credential services
are outside the grant. The runner independently stages and checks the tree.
The worker cannot rely on Git commands needing the main clone.

Use disposable synthetic targets for rehearsals and a trusted runner,
PATH, clone, hooks, Git configuration and gh session. A networked,
authenticated Codex session cannot run inside this profile. The default
transport runs a local Codex executable and the tests use a substitute.
For the supervised pilot use the explicit handoff below. Neither mode
falls back when the native profile fails. Unattended execution remains disabled.

After claim, check the UUID, worktree and base. Each command runs once.

```sh
./loop implement MISSION_UUID /absolute/path/to/clone --supervised
./loop status
```

The runner supplies the approved skill texts and ticket. The
`skills` field identifies dispatched instructions. The JSON checks and
ordered acceptance results are agent reports. Inspect the worktree and
reproduce the checks before confirming. Neither a report nor a commit
authorizes approval. Tracker comments, raw reports, output, task contents
and finding text are excluded from execution history. Token usage and
monetary cost are unavailable. Status is a local checkpoint.

- For `proposed`, inspect `git diff --cached BASE_SHA` in the named worktree.
  Confirm the printed Git tree ID only after checking every staged file.
  A changed index, additional changes, wrong HEAD or stale scope stops the commit.
- For `committing`, use the same command to reconcile an interrupted result.
  The runner only accepts a direct child with the recorded tree. It never
  blindly repeats the commit. An ambiguous intent requires manual inspection.
- For `implemented`, compare `revision` (base) and `candidate` (commit).
  Gaps require verification. Otherwise return control for independent review.
  A returned finding must name the current candidate. Use only a short,
  sanitized finding suitable for shell history. If interrupted by a wait,
  handoff or functional failure, repeat `correct` with the same candidate and
  text. The runner checks its digest. Confirm the new tree separately.
- For `handoff`, retryable waits or functional failures, follow `next` and
  manually repeat the supervised invocation when appropriate. A fresh process
  receives the checkpoint and must find the same pending edits. Respect
  provider delays and denials. Waits consume elapsed runtime only.
  The third failure with the same check and case ID in one correction cycle
  requires a separate read-only diagnosis. Explicit denials or ambiguous
  process exits require operator inspection.
  The diagnostic can return one classification and cannot delegate.
- On `budget`, `running` after interruption, `scope`, `blocked` or
  `operator-review`, preserve the checkout and stop for inspection. Nonzero
  exit signals a wait or failure. Missing evidence never means success.

```sh
./loop commit MISSION_UUID /absolute/path/to/clone TREE_SHA
./loop implement MISSION_UUID /absolute/path/to/clone --supervised diagnose
./loop implement MISSION_UUID /absolute/path/to/clone --supervised correct CANDIDATE_SHA 'Sanitized finding'
```

## Supervised Codex handoff (#33)

Before start, add `"handoff":{"archives":[]}` inside the private
`implementation` grant to select a manual exchange with fresh Codex
contexts. Use the same CLI commands, approvals and limits as above.
The operator relays data between contexts. The runner retains all Git and
GitHub authority. Keep credentials, raw logs and private data out of
requests, scripts and replies. The runner cannot authenticate the human
or agent operating the terminal. Use a trusted operator on a private host.

For offline checks, replace the empty list with up to 64 distinct
lowercase SHA-512 hex digests of independently reviewed public package
archives, at most 256 MiB in total. Put each ordinary single-link file
at `archives/DIGEST.tgz` beside `policy.json`, with mode 0600 and the
store at 0700. Use a separate store from any package manager cache.
Before implementation, local validation and integrated rechecks the
supervisor verifies the bytes and provides read-only copies under
`$MELIAN_ARCHIVES`. The process can use `$HOME` as scratch space.
It has no access to the private store or runner dependencies. Missing
files block dispatch. Tampered archives suspend the mission.

1. Observe the directory containing the prepared worktree. Check for
   leftover exchanges before starting each supervised command. In a
   second terminal, discover the newly created private directories with
   `find "$HOME/.codex/worktrees/mission-$id" -mindepth 1 -maxdepth 1 -type d -name 'handoff-*'`.
   Match the UUID and role. Each worker, diagnosis or reviewer has a
   fresh `handoff-ROLE-RANDOM` directory. Wait for its regular `request`
   file. Inspect its complete instructions and final JSON line before
   relaying them to a fresh Codex context for that role. The worktree
   is represented by `.`. Treat all content as untrusted. Never pass
   private paths, a login session, tool access or another reviewer's reply.
   At assignment, recovery and diagnosis, verify HEAD in the prepared
   worktree and supply the relevant inspected files, the complete
   `git diff --no-ext-diff --no-textconv BASE_SHA --` and every new
   file, including the contents of files identified by
   `git ls-files --others --exclude-standard`. Inspect ordinary files
   only. Stop on links, unexpected files or evidence that cannot be
   shared safely. Keep all diagnostics minimal, verified and sanitized.
   Never send raw logs or remove relevant changes to fit the exchange.
2. Only for `handoff-worker-*`, relay the implementer's approved POSIX
   scripts in order as `1.sh`, `2.sh` and so on. Write each regular file
   privately with `umask 077` under a temporary name in that directory
   and rename it atomically. Limit each script to 1 MiB. Never execute it
   in the operator shell. The supervisor runs each in a fresh isolated
   shell in the candidate checkout with the same scratch HOME. Wait for
   the corresponding `1.status`, `2.status`, etc. before the next step.
   Relay its exit code and any verified diagnostic code to the same
   implementer. Before accepting a final report, repeat the inspection
   from step 1 and send the complete current diff and new files for the
   implementer's own review. Allow corrections and repeat the checks
   and inspection after every edit. If the context cannot review all
   evidence, require a scope wait. Reviewers and diagnosticians can
   only return a report. An incomplete diagnosis is inconclusive.
3. Deliver the actual agent response in `reply.json` using the same
   private write and atomic rename, at most 64 KiB including the wrapper.
   Set `dispatch` to the exact directory basename and `report` to the
   agent's JSON object. For example, a provider wait can be relayed as
   `{"dispatch":"handoff-worker-RANDOM","report":{"kind":"wait","reason":"provider"}}`.
   Every reviewer must answer its own request using its assigned ID,
   axes, base and candidate. The existing schemas apply. Stale replies
   or links suspend work. No report authorizes a GitHub operation.
4. The time limit covers the entire active dispatch, including operator
   relay time that the runner cannot measure separately from agent work.
   A reported provider, connectivity or approval wait consumes no
   functional attempt. Waiting between commands for approval or for
   `retryAt` consumes no dispatch time. Observe status after the command
   exits. The supervisor removes its exchange and verified
   copies on exit. If the supervisor itself is killed abruptly, protect
   any remnants, inspect the incident and never reuse a stale exchange.
   Use the existing stop and recovery procedures before another dispatch.

Reproduce an isolated synthetic lifecycle, concurrent independent review,
archive verification, interruption and rejected handoffs with the pinned
Bun binary and `test handoff.test.ts`. Synthetic responses exercise the
transport only. Live acceptance requires evidence from the supervised pilot.

## Validate and review one commit (#28)

Add a reviewed `review` object **inside** the private `implementation` grant
before start. Include `review` in the permission list if using one. Inventory
the actual local project checks and applicable repository requirements.
The following synthetic example uses a one-item acceptance checklist.

```json
{
  "risk": "ordinary",
  "minimumReviewers": 1,
  "checks": [
    {"path":"verify.sh","criteria":[1]},
    {"path":"future.sh","criteria":[1],"bootstrap":true}
  ]
}
```

Each path names a tracked POSIX shell validation in the target. The runner
executes it read-only as `/bin/sh ./verify.sh BASE_SHA CANDIDATE_SHA`, with
fresh scratch space and no network, credentials or runner dependencies.
Adapt actual project commands to this contract before authorizing them.
A successful command exits zero and emits only a JSON object such as
`{"base":"BASE_SHA","candidate":"CANDIDATE_SHA","criteria":[1],"result":"passed"}`
using the supplied full SHAs. Criteria are one-based in issue order.
A failing, empty, missing or mismatched result blocks the candidate.
Only an explicitly deferred script with no history can be unavailable.
Every criterion still needs a passing local check. The pilot checks the
contents and executable mode of each regular file against the Git tree
before and after review. Links, checkout filters that change bytes and
untracked or ignored dependencies are unsupported. For the offline compiler
test only, the fixture versions copies of Bun and TypeScript in a disposable
repository. No compiler or dependency is added to Melian. A clean target
can provision verified tools in scratch from the approved archives above.
The project owns the
checks. The runner validates their output and independently reviews changes
to checks. A script can misrepresent its work, so inspect its implementation.

After confirming the local commit, run the following command.

```sh
./loop review MISSION_UUID /absolute/path/to/clone --supervised
```

The runner rejects unresolved implementation gaps. For ordinary work a new
read-only Codex process receives the full diff, issue, decisions and rules
and returns separate standards and specification reports. Set `risk` to
`architecture`, `security`, `privacy`, `critical-ci` or `permissions` for
sensitive work. The runner dispatches the two axes of `$code-review` in
parallel. A stricter local minimum up to six adds reviewers covering both
axes. Each gets a separate scratch HOME and a unique request ID. The
implementer cannot submit a review. Independence here means fresh processes
and contexts, with no assurance about distinct human or provider accounts.

Declare risk in the trusted policy even when the change looks small.
Permissions and critical CI changes always require protected review. Diff
and path heuristics can raise the minimum and flag changed controls,
weakened checks or exclusions. They cannot establish semantic safety.
Review the full diff. A `protected` result requires separate operator
inspection of the controls. Only after explicit authorization for the
printed base and candidate, repeat the review with the following arguments.

```sh
./loop review MISSION_UUID /absolute/path/to/clone --supervised --approve-controls BASE_SHA CANDIDATE_SHA
```

A missing or invalid report leaves the review incomplete. On a rejection
or check failure, follow `supervised-implementation` with the original
`implement ... --supervised` command. The engine returns the finding codes
and affected criterion numbers to `$loop-implement`. Confirm a new tree
and repeat review. Each reviewer must explicitly report resolution of
every open finding on the assigned axes. Each finding has a distinct local
ID, even if its category and criterion repeat. A transport outage after review
preserves rejections and discards approval. Review time and assignments
remain visible after a timeout or transport failure. All obligations
and reviewer assignments run again. Base drift requires operator inspection
and a fresh authorized scope. Preserve the existing worktree.

`reviewed` records only the last successful local assessment. Status is
historical. Recheck the exact base and candidate before publication.
GitHub approvals and hosted checks remain unverified. Local review does
not authorize remote operations or satisfy any GitHub review requirement.

A paused or interrupted review requires manual resume. The CLI waits for
exclusive access to the worker lock during reconciliation. Run resume
again if the supervisors are still exiting. The runner verifies the exact
candidate, retains unresolved findings and requires fresh reports. Each
validated rejection is recorded immediately, even while another reviewer
is running. A rejection survives a CLI crash and requires correction. Never
use `--reviewed-edits` for a review. For abrupt CLI loss, the budget includes
downtime until reconciliation. Honor `retryAt` after transport failures.

## Publish one reviewed revision (#30)

Before start, explicitly include `publish` in the private policy. For example,
use `"permissions":["claim","implement","diagnose","commit","review","publish"]`
alongside the implementation and review grants. Omitting the list keeps
publication disabled. Use a trusted Git configuration, hooks and gh session
with access to the repository, rules and Actions. Check that the selected
account has write access. Only the runner may use those credentials.

Review the local result, base and candidate. Approve only that pair for
a normal push, one draft against develop, its evidence summary and the
transition to ready for review after the applicable checks.

```sh
./loop publish MISSION_UUID /absolute/path/to/clone --approve-publication BASE_SHA CANDIDATE_SHA
./loop status
```

The runner checks the frozen scope, sole assignee, identity, permissions,
protections and worktree before writes. The only destination is the mission
branch. Unknown classic wildcard protections block publication. The runner
records intent before each write. No command in this flow merges a PR.

- After an interruption use `resume` as shown below. It reads the remote
  branch and all PRs for the head, including closed ones. It checks the
  owner, repository, branch, base, candidate, draft state, summary digest
  and known PR IDs. It never writes to GitHub. Missing, conflicting or
  ambiguous effects require investigation. Do not retry an uncertain write.
- For a confirmed push, draft or pending check, repeat the approved command
  to continue or refresh CI. Inspect `publication.stage`, `number` and
  `ci`. The latter contains IDs and outcomes, excluding names, URLs and logs.
  Status is historical. A nonzero exit means stop and inspect.
- `missing`, `unverified` and `pending` block readiness. The pilot requires
  a matching push or PR run for each active workflow and every applicable
  check or status to succeed on the candidate. A required app must match.
  A candidate with workflow files but no matching run cannot claim bootstrap.
  Previously observed obligations cannot silently disappear. Missing
  run or check IDs for the same SHA block readiness, even on a rerun.
  A run that cannot be matched to the mission also blocks readiness. Inventories
  over 100 items, unsupported rules requiring organization workflows and
  unreadable evidence block progress. Workflows that skip drafts or filter
  out this change may require maintainer intervention.
- `unavailable` means no visible hosted CI during bootstrap. It permits
  human review with the verified local evidence. It never counts as a
  hosted pass. External systems without published checks or rules cannot
  be discovered. `human-review` still requires all GitHub reviews, fresh
  checks and separate human approval before integration.
- `failed` routes back to supervised implementation. Confirm the follow-up
  commit and repeat independent review. Publish with the new candidate SHA.
  The runner verifies the previous remote revision and PR before advancing
  the branch and updating that PR's local evidence summary. Changes to
  the PR by another actor require inspection. After a late failure on a
  ready PR, return it to draft manually before approving a corrected push.
  This runner never changes a ready PR back to draft on your behalf.

### Delivery review (#30)

Run the provision commands above and the pinned Bun binary with
`test publish.test.ts`. Git repositories and commits are real and disposable.
GitHub and Codex are process substitutes. The tests interrupt push, draft
creation and readiness, reject drift and exercise correction. No live pilot,
hosted validation, token usage or cost is measured by them. Keep one serial
runner for this single consumer. Revisit [ADR 0009](../../docs/adr/0009-keep-development-tools-extractable.md)
on the next delivery.

## Supervise integration and closure (#31)

Before starting the pilot, include `integrate` in the protected policy's
`permissions` array alongside `claim`, `implement`, `commit`, `review` and
`publish`. Grant it only for the full lifecycle of the selected child, including posting
evidence, closing and reopening after a confirmed regression. The operator
reviews the PR and authorizes one merge of the exact reviewed candidate
into the frozen base. Substitute the numeric PR and full 40-character SHAs.

```sh
./loop integrate MISSION_UUID /absolute/path/to/clone --approve-merge PR_NUMBER BASE_SHA CANDIDATE_SHA
```

At `human-review`, the runner compares the local checkout and tree, remote
head and PR identity, scope, operator, repository permissions and protections.
It requires clean mergeability, no merge queue, no outstanding review
request for changes and approvals on the exact candidate when required.
It refreshes the applicable hosted inventory and stops on drift, missing
or ambiguous evidence. Revisit `publish` after inspecting changed checks.
The merge API receives the candidate SHA and requests a merge commit.
GitHub has no matching base argument on this request. A concurrent change
to the base can still race the request. The runner checks both parents
afterwards and withholds closure on any discrepancy.

When someone else merged the PR, omit the approval. The same command
continues a confirmed integration after recovery. It can post the evidence
and close the selected child. It cannot initiate a merge.

```sh
./loop integrate MISSION_UUID /absolute/path/to/clone
./loop status
```

The runner fetches develop, requires its tip to match the PR's reported
merge commit and checks that its parents and tree match the frozen base,
candidate and reviewed tree. Squashes, rebases, a later develop tip and
unrelated merges need operator review. It checks out the merge detached
in `integrated` beside the mission worktree, verifies every tracked file
and runs the policy checks in the read-only sandbox with the original
base and the **merge SHA**. Results must match the independent review.
Explicit bootstrap gaps stay unavailable. The fixed comment identifies
the PR, revisions, checks by criterion, limitations and closure reason.
The runner confirms the author, exact comment and ID before closing the selected child
as completed, then confirms the operator and records the closure timestamp.
A different closer or a subsequent change of closure time blocks recovery.
After closure, a partial, failing or changed CI inventory requires operator
review. The historical closure remains recorded. Explicit regression checks
and recovery of a reopening still verify identity, scope and evidence even
when late CI fails.
The runner also refreshes hosted checks before the comment, before closure
and during recovery, including after an external merge. It retains newly
observed obligations even if the next API call fails. Only `next: complete` indicates
verified closure. The parent and other tickets remain untouched.

GitHub can return an empty `pull_requests` list for an Actions run after
merge. Only after confirming the merged PR, the runner accepts an empty
list for a run ID in that PR's approved inventory. The candidate, branch,
event, complete inventory and fresh results must still match. A nonempty
list must still include the verified PR.

If an earlier runner stopped at a recorded merge because of this missing
link, retain its checkout and protected policy. Verify the merge and both
parents. From a separate, independently reviewed and tested runner checkout
inspect the fingerprint of a clean copy of the exact reviewed recovery
commit. Keep the approved value separately. Never compute the approval
argument from the executing checkout at integration time.

```sh
./loop fingerprint /reviewed/copy/tools/loop
./loop integrate MISSION_UUID /absolute/path/to/clone --verify-merged-with /previous/trusted/tools/loop MERGE_SHA APPROVED_FINGERPRINT
```

This one invocation can verify acceptance, post evidence and confirm closure.
It cannot request a merge. It checks the original grant and records the
recovery runner fingerprint without replacing the mission policy. If
interrupted, inspect the recorded stage and use the same command to
reconcile pending effects. Keep the original runner for reporting and archive.

After interruption, use `resume MISSION_UUID /absolute/path/to/clone`
to reconcile the recorded merge, comment, closure or reopening with
GitHub. Inspect `integration.stage` and the stored revision. An ambiguous
result blocks further writes. Preserve the runner, SQLite evidence and
worktrees for investigation. No uncertain request is sent twice.

A failed post-merge check leaves the issue open. To confirm a regression
on a failed or completed integration, review its evidence and run

```sh
./loop integrate MISSION_UUID /absolute/path/to/clone --confirm-regression MERGE_SHA
```

This rechecks the verified merge in a separate `recheck` checkout. At
least one previously passing check must finish normally and return the
same strict revision and criteria envelope with `"result":"failed"`.
An unavailable tool, process error or timeout cannot trigger reopening.
Integration checks and rechecks share the mission budget. An interrupted
check is charged through its first recovery observation.
Confirmation preserves both results, suspends the mission and reopens
only that child if the runner had closed it. A nonzero exit indicates the
suspension. Investigate and prepare a separately authorized correction
without rewriting history.

### Delivery review (#31)

Run the provision steps and the pinned Bun binary with
`test integrate.test.ts`. Tests use real disposable Git repositories and
process substitutes for GitHub and Codex. They cover stale approval,
protection and check drift, external integration, failed acceptance,
altered evidence and interruption after each GitHub write. They measure
no live pilot, hosted cost or token usage. For [ADR 0009](../../docs/adr/0009-keep-development-tools-extractable.md),
one project, one provider set and manual recovery still suffice. Revisit
at the next delivery with evidence from the supervised pilot.

## Manual control and recovery (#29)

Run these from the approved runner with the mission ID from `status`.

```sh
./loop status
./loop pause MISSION_UUID
./loop stop MISSION_UUID
./loop resume MISSION_UUID /absolute/path/to/clone
./loop audit
```

Pause and stop preserve the checkout and prevent further dispatch.
`paused` and `stopped` retain the prior step. Stop takes precedence over
pause. The independent supervisor interrupts an active worker. A request
already submitted can still finish. For a security incident use
`emergency-stop` and the separate resolution procedure below.

Resume checks the frozen policy, clone, tracker identity, sole ownership,
scope, base and applicable Git state. It can observe a completed assignment,
checkout or commit. It never submits an assignment, creates a checkout,
runs a worker or commits. Follow the returned `next` with a separate
supervised command. A missing or ambiguous effect requires inspection.
A changed proposal loses its evidence. Preserve both the index and the
worktree for operator review. Never use a previous tree ID to authorize
a different candidate.

After abrupt CLI loss, inspect the branch, all pending edits and the worker
environment. Only for `running` from the primary implementer, acknowledge
the reviewed changes with the following command. The supervisor must have
released the worker lock. The fresh context must verify the edits. The
runner conservatively charges the time from interrupted dispatch through
acknowledgement against the remaining budget, including downtime.

```sh
./loop resume MISSION_UUID /absolute/path/to/clone --reviewed-edits
```

For tracker transport failures and worker-reported transient waits, `retryAt` is the
earliest dispatch time in Unix milliseconds. Consecutive waits use 30, 120,
300, 900 and then 1800 seconds, extended by a longer `retryAfterSeconds`.
There is no scheduled retry. Denials and ambiguous exits need inspection.

### Local continuation during an outage

After a verified handoff and a tracker transport failure, use a local
worker and a private, independently reviewed JSON file containing only
`title` and `body` from the approved issue. Its digest must match the frozen
requirements. The runner does not cache tracker text. Keep this file
outside Git, synced folders and worker access.

```sh
./loop implement MISSION_UUID /absolute/path/to/clone --supervised --offline /private/path/issue.json
```

This continues existing work without gh. It can stage a local proposal.
The mission retains `connectivity` and the local outcome in `prior`.
After the tracker delay expires, reconnect and resume to verify ownership and the exact candidate before
continuing. Offline mode grants no assignment or commit permission.

### Damaged state

```sh
./loop status
./loop recover MISSION_UUID
./loop status
```

The runner keeps the two latest consistent SQLite snapshots in private
`recovery.sqlite`. A transition invalidates the previous snapshot in the
same rollback-journal transaction. Recovery checks integrity, digest and
mission identity. It preserves the damaged file under
`mission.sqlite.damaged-UUID` and installs the checked copy by atomic rename.
A current copy waits for manual resume with evidence hidden. An older
copy is for inspection only (`unverified`). If the archive is unreadable,
there are SQLite sidecars or the control store is damaged, preserve the
directory and investigate. Never remove state or recreate an assignment.
Keep older missions on their approved runner. This version does not
migrate or grant execution to earlier snapshots.

## Local mission report (#32)

Run `./loop report` after any restart, including during an outage. It reads
the local mission in a single SQLite transaction. It never contacts GitHub,
invokes a worker or resumes work. A damaged mission still requires recovery.
The JSON contains validated codes and measurements only. Keep the underlying
databases private. Invalid evidence can still trigger the tampering stop.

- `state` and `next` reflect holds and suspension. `publication` shows the
  last recorded stage and CI result as historical evidence, even after
  manual edits. Recheck the candidate before acting. A null `ci` means no
  evidence was recorded. An `unavailable` result records an explicit observation.
- `integration` records only the last stage and its historical outcome.
  A merge, comment, closure or reopening awaiting confirmation stays
  `unconfirmed` during an outage. A verified closure is `closed`.
  Post-merge failures and confirmed regressions enter `failures` once,
  including when recovery observes the final state. The report omits
  commit and comment identifiers, timestamps, paths and raw check output.
- `outcomes` lists operations in order. A pending decision alone proves
  only authorization. `waits` separates connectivity and budget limits from
  `failures`. A failed attempt or blocked review can coincide with a wait.
  A remote write with an unknown outcome stays unconfirmed. `interventions`
  includes recovery. In `delegations`, interrupted work can have an
  unverified outcome and unavailable duration. Historical reviewer verdicts
  confer no approval.
- `observed.auditSpanSeconds` measures wall time between the earliest and
  latest audit events, including intervening waits, with one-second precision.
  `attempts` counts charged functional attempts. `chargedMs` is the recorded
  execution budget consumed, which can include downtime after interruption.
  Parallel reviewer times overlap. `missionBytes` measures the SQLite file
  alone. CPU, peak memory, tokens and provider cost are unavailable. The
  runner supplies no estimates. Restoring a stale backup limits all results
  to the surviving history. Treat an unverified recovery accordingly.

### Delivery review (#32)

[CI doctor](../../docs/ci-doctor.md#review-development-tools) monitors
the [ADR 0009 triggers](../../docs/adr/0009-keep-development-tools-extractable.md).
Record new signals with the same flags in the doctor and commit them.
The last recorded decision, reason and next UTC review date live in
[delivery.ts](delivery.ts). Update them in Git with the evidence for each
decision. The reminders apply immediately when a signal is supplied or
on the scheduled date. Flags describe this invocation only. They never
change permissions, weaken safety checks or replace CI validation.

- For a concrete workflow requested by a second project, use
  `./loop report --second-consumer` and test the shared behavior with that
  consumer before extracting it.
- When independent ready work repeatedly waits for the serial runner, use
  `./loop report --repeated-waits` and compare quality and cost for one and
  two implementers. Other entries list their own flags.

On 2026-12-23 the supervised runner still had one known consumer and no
evidence of repeated independent queue delays. Keep it internal and serial.
Reassess by 2026-12-30 or at the next delivery, whichever comes first.
Reproduce offline restart, corruption, recovery, rejection, correction and
due reminders with the pinned Bun binary and `test report.test.ts`. These
fixtures exercise local behavior with simulated services. No live mission
or provider billing was measured.

## Authorization and incidents

The private directory and policy must belong to the runner user and exclude
group and other access. Optional `permissions` in policy.json narrows the
existing supervised commands. For example, `["claim","implement"]` excludes
diagnosis and commit. An empty list denies all operations. Publication always requires an explicit entry. An implementation grant
is still required for every operation after preparation. Set
`MELIAN_LOOP_READ_ONLY=1` to veto mission work at runtime. Supplying any
value denies these operations. The operator can always stop the runner.

```sh
./loop emergency-stop
./loop status
./loop audit
./loop reactivate INCIDENT_UUID --resolved
```

Emergency stop persists in the project's private `control.sqlite` even
before start. It does not need the mission lock or the worker's cooperation.
An independent local supervisor checks for a stop or loss of the CLI
every 50 ms during execution and kills the controlled process group.
The supervisor bounds report size to 64 KiB and stops waiting for output
250 ms after the worker exits. The OS profile still applies to descendants.
Termination of processes that leave the group is unverified. Keep unattended
work disabled and inspect the environment before resuming.
A stop blocks subsequent dispatch, remote writes and Git mutations. An
already submitted request can still land. Inspect status and reconcile the
last intent before continuing. Inspect preserved edits and verify the
original policy. Treat a suspected disclosure as an incident and resolve
it outside the runner before attesting resolution with the exact current
incident ID. For an existing mission, reactivation takes the mission lock
and commits the state change and audit decision together. It never restarts work.
A blocked checkpoint still needs inspection. An interrupted implementation
with verifiable edits can resume from a supervised handoff.

Audit returns validated decisions and outcomes in order. An allowed command
can still fail or wait for a provider. Reconcile pending or unconfirmed
outcomes before taking further action.
Reports can signal an incident with a strict object such as
`{"kind":"incident","reason":"secret-exposure"}`. Other codes are
`tampering` and `unauthorized-effect`. Invalid worker reports suspend work.
No command accepts shell instructions as grants.

### Delivery review (#28)

Run the pinned Bun binary with `test review.test.ts` from this directory.
The CLI tests use real Git commits and shell checks with simulated GitHub
and Codex processes. They exercise both review paths, stale and incomplete
reports, disappeared checks, correction and protected review. No live pilot,
provider cost, hosted CI or publishing action is measured by these tests.
Keep the runner internal and supervised under [ADR 0009](../../docs/adr/0009-keep-development-tools-extractable.md).
There is still one project and one implementation at a time. Reconsider
extraction at the next delivery and test recovery around publication next.

### Delivery review (#29)

Use the provision commands above and run the pinned Bun binary with
`test recovery.test.ts`. The tests use disposable local Git repositories,
a synthetic tracker and a supervised worker substitute. They cover process
loss, manual interventions, provider delays, offline handoff, interrupted
assignment and commit, and damaged or stale state. No live mission,
hosted CI, model usage or monetary cost was measured. Check recovery
around publication and PR creation when those operations exist. One
consumer still needs a serial runner. Revisit the [ADR 0009 triggers](../../docs/adr/0009-keep-development-tools-extractable.md)
at the next delivery. Keep unattended recovery disabled.

### Delivery review (#27)

Run the provision and test commands above on macOS ARM64 outside any
sandbox that prevents applying the native worker profile. Run the same Bun
binary with `test authority.test.ts` to exercise live process interruption,
injected instructions, alternate paths, identity drift, policy changes,
loss of the CLI, audit failure and redaction. The simulated worker runs
the pinned TypeScript compiler with Bun's JIT disabled inside the profile.
No real account, mail, hosted CI, provider usage or cost was measured.
One supervised consumer still needs the internal serial runner. Revisit
[ADR 0009](../../docs/adr/0009-keep-development-tools-extractable.md) at the
next delivery. Verify a separate provider boundary before any live pilot.

### Delivery review (#26)

Run `node_modules/@oven/bun-darwin-aarch64/bin/bun test implement.test.ts`
for the CLI demonstration. A process substitute for Codex writes a real
TypeScript regression, observes TS2322, verifies the correction and rejects
a second invalid assignment. Tests inspect the skill request, actual Git
history, interrupted commit, failure limits, renewal and forbidden reports.
They prove the local protocol only. No live pilot, hosted CI, independent
mission review or publication was exercised. The next experiment is to test
independent review against the exact local candidate and returned findings.

One project still uses one supervised runner and one tracker. There is no
second consumer, measured capacity constraint or request for unattended
recovery. Keep the runner internal and serial. Recheck the
[extraction triggers](../../docs/adr/0009-keep-development-tools-extractable.md)
at the next delivery or sooner if a trigger appears.

### Delivery review (#25)

The pilot still has one consumer, one tracker and one supervised mission.
Process recovery has been exercised locally with simulated assignments.
No need for scheduled recovery, parallel implementations or a separate
distribution was established. Revisit these decisions at the next delivery
or when an [extraction trigger](../../docs/adr/0009-keep-development-tools-extractable.md)
appears.
