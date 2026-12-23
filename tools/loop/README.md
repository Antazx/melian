# Supervised mission through local implementation (#24–26)

Use a trusted runner checkout separate from the target clone. Run commands
from this directory with a trusted PATH, HOME, Git configuration and gh
session. Never load shell settings or dependencies from the target.
The only supported scope is Antazx/melian #3 under #2, targeting develop.
Start and status are read-only on GitHub. Only an explicitly approved claim
can add the verified operator as assignee. Implementation requires a separate supervised invocation. No command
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
create `policy.json` with these keys. Add the optional implementation grant
below before starting if authorized. Substitute the independently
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

## One supervised implementation

Use a reviewed runner checkout including its `.agents/skills` directory.
The two-key policy permits preparation only. For implementation add this
`implementation` property to the private policy **before start**. Replace
the synthetic example with the exact approved paths and relevant decisions
from the parent and ADRs. No dependency is permitted in this pilot.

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

Allow 1–64 literal relative paths, 1–7200 seconds of cumulative Codex runtime
and 1–10 functional attempts including corrections. Git, tracker checks and
time between invocations are outside that timer. The approved policy, runner
and skill contents are fingerprinted. A changed scope stops work. Do not
change the policy under an active mission.

**Supervision is required.** Only run with an authorized Codex session,
trusted PATH, Git hooks and configuration in a controlled environment
where candidate commands cannot access secrets, protected state, privileged
tools or remote writes. Inspect project configuration first. The runner
requests ephemeral Codex with apps, web search, nested agents and sandbox
network disabled. The CLI receives HOME, a restricted command search path,
the base SHA and a denial of Git transports. The runner puts its own
`worker-bin` first on PATH to deny gh and allow only observational Git
commands. These guards do not cover absolute executable paths, shell
overrides or alternate clients. They cannot prove OS isolation, block
access to every file under HOME or verify termination of descendants. Keep unattended operation disabled. Use only disposable
synthetic targets until the environment has been independently verified.

After claim, check the UUID, worktree and base. Each command runs once.

```sh
./loop implement MISSION_UUID /absolute/path/to/clone --supervised
./loop status
```

The runner supplies the approved skill texts and ticket via stdin. The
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
