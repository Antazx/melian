# Supervised mission start and claim (#24, #25)

Use a trusted runner checkout separate from the target clone. Run commands
from this directory with a trusted PATH, HOME, Git configuration and gh
session. Never load shell settings or dependencies from the target.
The only supported scope is Antazx/melian #3 under #2, targeting develop.
Start and status are read-only on GitHub. Only an explicitly approved claim
can add the verified operator as assignee. No command starts implementation,
publishes a branch, merges or closes an issue.

## Provision and test

On macOS ARM64 with npm, Git and shasum, install from the reviewed lockfile.
npm verifies package integrity. The launcher checks Bun's SHA-256 and version
before running TypeScript, with automatic installation disabled.

```sh
npm ci --ignore-scripts --no-audit --no-fund
node_modules/.bin/tsc --noEmit
node_modules/.bin/prettier --check '*.ts' tsconfig.json
node_modules/@oven/bun-darwin-aarch64/bin/bun test
```

Tests run the launcher against empty disposable Git repositories with a
simulated gh and no global Bun on PATH. No credentials or Docker required.
Verified on Darwin arm64 with Bun 1.3.14 and TypeScript 5.9.3. Linux is untested.

## Supervised use

Use a normal standalone clone with exactly one fetch and push URL,
`https://github.com/Antazx/melian.git`. Use authenticated gh with API
pagination and slurp support. Review the title and full body of #3 including
the acceptance checklist. Compute the revision from the same reviewed data.
The command below prints JSON for review and its digest, without writing policy.

```sh
gh api --hostname github.com --method GET repos/Antazx/melian/issues/3 |
  node -e 'const {title,body}=JSON.parse(require("fs").readFileSync(0,"utf8")); const text=JSON.stringify([title,body]); console.log(text,require("crypto").createHash("sha256").update(text).digest("hex"))'
```

In a private, unsynced directory outside Git at
`~/Library/Application Support/melian-loop/Antazx/melian` (mode 0700),
create `policy.json` with exactly these keys. Substitute the independently
authorized GitHub login and approved digest. Keep permissions at 0600.

```json
{"account":"YOUR_LOGIN","requirements":"APPROVED_SHA256"}
```

Only after authorization, run the following with an absolute clone path.

```sh
./loop start 3 /absolute/path/to/clean-clone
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

The pilot expects no native prerequisites. Any listed dependency, even
a closed issue, blocks startup until integration evidence can be verified
under [ADR 0005](../../docs/adr/0005-verify-ticket-completion.md).

## Claim and prepare a worktree

Use a trusted standalone clone and trusted Git configuration, hooks and
credential helpers. Review the ID, account, repository, requirements and
develop SHA printed by start. Only approve the real pilot when authorized.
Replace the placeholder with that exact mission UUID.

```sh
./loop claim MISSION_UUID /absolute/path/to/clone --approve-assignment
./loop status
```

The approval covers one additive GitHub assignment request for #3. GitHub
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

### Delivery review (#25)

The pilot still has one consumer, one tracker and one supervised mission.
Process recovery has been exercised locally with simulated assignments.
No need for scheduled recovery, parallel implementations or a separate
distribution was established. Revisit these decisions at the next delivery
or when an [extraction trigger](../../docs/adr/0009-keep-development-tools-extractable.md)
appears.
