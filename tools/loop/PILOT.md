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
tool sources and installed packages. A computed module name fails the
check. This checks source dependencies, not arbitrary runtime file reads
or the contents of future product packages. There is no application,
demo or release archive to inspect yet.

## Delivery review

On 2026-12-23 Melian was the only consumer. The supervised handoff uses the
same Codex provider, GitHub tracker and approval policy. No repeated waiting
for a second runner, measured capacity constraint or need for unattended
recovery was established. Keep the runner internal, serial and supervised.
Review the [five triggers](../../docs/adr/0009-keep-development-tools-extractable.md)
again at the next delivery or by 2026-12-30, whichever comes first.
