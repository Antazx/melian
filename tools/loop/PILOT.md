# Supervised bootstrap acceptance

[Mission #23](https://github.com/Antazx/melian/issues/23) covers a single
[bootstrap ticket](https://github.com/Antazx/melian/issues/3) belonging to
[CI #2](https://github.com/Antazx/melian/issues/2). Stop the runner after
verified closure. The presence of a new eligible ticket grants no authority.

## Reproduction

Use a separate runner and target on macOS ARM64. Follow the [runner setup
and operating instructions](README.md). From `tools/loop`, verify the pinned
dependencies and run these checks before the live trial.

```sh
node_modules/.bin/tsc --noEmit
node_modules/.bin/prettier --check '*.ts' tsconfig.json
node_modules/@oven/bun-darwin-aarch64/bin/bun test --parallel=4
```

The tests use disposable repositories, synthetic issues and local substitutes
for external services. They cannot establish GitHub permissions, provider
availability, human approval or live integration.

## Story evidence

Each row names the CLI test file or independent check exercising the
corresponding story. Live observations are recorded separately.

| # | Behavior exercised in the rehearsal | Evidence |
| --- | --- | --- |
| 1 | Reject a different ticket or repository | mission.test.ts |
| 2 | Reject identity drift and permission denials before writes | authority.test.ts |
| 3 | Refuse changed requirements or a widened grant | mission.test.ts, authority.test.ts |
| 4 | Leave blocked, assigned and unready issues untouched | mission.test.ts |
| 5 | Exclude a competing claimant and reconcile a lost response | claim.test.ts |
| 6 | Check the fetched base and preserve unrelated files and branches | claim.test.ts |
| 7 | Supply scoped skills, criteria and a recovery checkpoint | implement.test.ts |
| 8 | Start with a clean target and the independently provisioned runner | mission.test.ts |
| 9 | Exercise a real failing type check, correction and verification with a substitute worker | implement.test.ts |
| 10 | Dispatch separate standards and specification reviews for sensitive work | review.test.ts |
| 11 | Reject an obsolete candidate, changed base or missing check | review.test.ts |
| 12 | Distinguish deferred checks, unavailable tools and failures | implement.test.ts, review.test.ts |
| 13 | Publish one scoped branch and one draft with sanitized evidence | publish.test.ts |
| 14 | Reject absent or stale approval and a changed destination | integrate.test.ts |
| 15 | Check the actual merge tree, reproduce checks and suspend on confirmed regression | integrate.test.ts |
| 16 | Verify the evidence comment, operator and issue closure | integrate.test.ts |
| 17 | Restrict writes to the approved mission and stop on completion | mission.test.ts, integrate.test.ts |
| 18 | Expose the next action and distinguish waits from failures | report.test.ts, recovery.test.ts |
| 19 | Preserve manual changes through pause, stop, recovery and restart | recovery.test.ts |
| 20 | Reconcile interrupted push, draft, merge, comment and closure without duplicate writes | publish.test.ts, integrate.test.ts |
| 21 | Account for attempts and elapsed budget, including interrupted verification | implement.test.ts, integrate.test.ts, report.test.ts |
| 22 | Deny protected reads and writes even when a worker accepts untrusted instructions | authority.test.ts |
| 23 | Interrupt a stalled worker and require explicit incident resolution | authority.test.ts |
| 24 | Exclude raw content, secrets and private identifiers from reports | report.test.ts |
| 25 | Run the tooling suite without product code and reject direct and transitive product imports | boundaries.test.ts |

The architecture check walks every JavaScript and TypeScript source under
`tools` except installed dependencies. It resolves literal imports, type
references, re-exports and require calls with Bun, allowing built-ins,
tool sources, installed packages and the root `package.json` and
`package-lock.json`. The check resolves symlinks before comparing paths.
Computed module names fail. Runtime file reads and the contents of future
product packages remain outside this check. There is no application,
demo or release archive to inspect yet.

## Live pilot on 2026-12-23

The trusted runner at `d5105c3c43638452fd7c2172db99ab05e8d8b8f5` ran on
macOS 27.0.1 ARM64. Before the live claim its synthetic suite passed
165 tests with 1,509 assertions in 198.24 seconds. Separate strict type
checking and the formatting check passed.

The runner verified that #3 was open, ready, unassigned, unblocked and
still a child of #2. It confirmed sole assignment after claiming it and
prepared a clean checkout at `5a0df11477ccd113ca1ea69922f8aba249101e53`.
The checkout had no installed dependencies. The operator downloaded six
public npm archives independently and verified the SHA-512 digests and
package metadata. Fresh Codex contexts received the supervised handoff.
The runner executed the implementation scripts inside the native
sandbox with no network, credentials or access to the runner's packages.

The first candidate `c29348572424bd62f8760bbdae0f12848292377c` passed the
local checks. After control approval, an independent reviewer identified
a gap between verifying and extracting a cached archive. A new regression
changed a disposable cache entry after verification. The old installer
failed that test. The follow-up `02c1dbab20af415b68f65f852edbbb8756f4455d`
verified and extracted the same private copy. The regression passed.
A separate sandbox check rejected a symlink to a valid archive without
changing the target or creating an installation.

To reproduce, use a clean checkout of the candidate or merge commit.
Follow the [bootstrap instructions](../../README.md) to prepare the six
archives and set `MELIAN_ARCHIVES` to their absolute directory. From the
repository root, use a private scratch directory for the verifier.

```sh
base=5a0df11477ccd113ca1ea69922f8aba249101e53
candidate=02c1dbab20af415b68f65f852edbbb8756f4455d
scratch=$(mktemp -d) || exit 1
HOME="$scratch" TMPDIR="$scratch" /bin/sh ./verify-bootstrap.sh "$base" "$candidate"
```

The runner checks the actual checkout separately. The verifier echoes the
supplied revisions. Two clean installations and a repeat in the second directory
passed with Bun 1.3.14 and TypeScript 5.9.3. Each clean run checked both
versions, ran Bun Test and invoked strict TypeScript separately. The verifier
also rejected manifest drift, lockfile drift, a damaged archive, a non-file
cache entry, a runtime version mismatch and unexpected local files. The
local marker survived. No global installation, Docker, product scaffolding
or live message data was needed. Linux remains unverified.

### Integration and closure

The maintainer renewed control approval for the corrected revision.
Both fresh reviewers passed it, with the security finding resolved.
The runner published the mission branch and opened
[PR #44](https://github.com/Antazx/melian/pull/44) as a draft against
`develop`, then marked it ready. GitHub had no active workflows, published
checks or required statuses. Hosted CI was unavailable.

The maintainer explicitly approved merging #44 at
`02c1dbab20af415b68f65f852edbbb8756f4455d` into
`5a0df11477ccd113ca1ea69922f8aba249101e53`. The resulting commit
[`df327db87f14feb8db8b1030dfc216014f900517`](https://github.com/Antazx/melian/commit/df327db87f14feb8db8b1030dfc216014f900517)
had those two parents in base-first order and the exact reviewed tree.
In a separate checkout the runner reran the verifier with the original
base and the merge commit. All three criteria passed. It posted the
[closure evidence](https://github.com/Antazx/melian/issues/3#issuecomment-8000522345)
and confirmed #3 closed as completed. The pilot ended at `next: complete`
with #2 open. It claimed no other ticket.

### Measurements and limits

The final local report recorded two implementation attempts, four
two-reviewer rounds and 1,233,637 ms charged against the time budget.
The audit spanned 8,530 seconds including waits. CPU, peak memory, token
usage and monetary cost were unavailable. Reports used outcomes and
finding codes. The published evidence omitted payloads, private paths,
credentials and raw logs. Synthetic interruption and incident tests
remain the evidence for failure paths that were unsafe to force live.

The next experiment is to time local validation on a clean checkout
and check that a broken link, type error and forbidden dependency fail
[the fast command](https://github.com/Antazx/melian/issues/4). That work
belongs to the separate CI effort.

## Delivery review

On 2026-12-23 Melian was the only consumer. The supervised handoff uses the
same Codex provider, GitHub tracker and approval policy. No repeated waiting
for a second runner, measured capacity constraint or need for unattended
recovery was established. Keep the runner internal, serial and supervised.
Review the [five triggers](../../docs/adr/0009-keep-development-tools-extractable.md)
again at the next delivery or by 2026-12-30, whichever comes first.
