# Rehearse promotion and recovery

Use a trusted, clean macOS ARM64 checkout after [bootstrap](../README.md#local-bootstrap-macos-arm64).
The [reusable workflow](../.github/workflows/promotion.yml) and the local
command exercise [ADR 0003](adr/0003-promote-verified-artifacts.md) with
synthetic envelopes only. The simulation changes an in-memory offer or site.
It cannot publish, create an environment or tag, or replace installed software.

## Prepare and approve

Generate two [candidate receipts](release-candidates.md) outside the
promotion step. For a first local exercise use the same clean checkout.

```sh
bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
"$bun" --no-install --no-env-file run check:release static-demo demo-v0.2.0 --rehearse darwin-arm64
"$bun" --no-install --no-env-file run check:release static-demo demo-v0.2.1 --rehearse darwin-arm64
```

Retain each original file and its separate receipt outside the checkout.
The second must verify against the exact current revision, files, distribution
terms, toolchain, observations and review deadlines. The first can come from
an earlier revision. Check its evidence and retained digest, platform, data
compatibility and current vulnerability and compromise reports before
approving recovery. Stop on unknowns. The simulator additionally requires
a lower stable patch in the same major and minor series, including 0.x.
Build metadata does not change order. This conservative policy proves
neither data compatibility nor absence of vulnerabilities.

A reviewer supplies one independent approval for the destination and the
two complete file digests, including final newlines. Never derive approval
from incoming bytes. An approval here models a decision. It does not
authenticate a reviewer, scan for vulnerabilities or enable a release.

## Run locally

For Pages confirm zero additional cost before proceeding. In the following
shell session enter the two retained paths, then the two independently
approved SHA-256 values, always current first and previous second.

```sh
read -r current
read -r previous
read -r approved_current
read -r approved_previous
export MELIAN_DESTINATION=pages
export MELIAN_CANDIDATE="$(/usr/bin/base64 -i "$current")"
export MELIAN_PREVIOUS="$(/usr/bin/base64 -i "$previous")"
export MELIAN_APPROVAL="$(printf '{"destination":"pages","sha256":"%s","previousSha256":"%s","security":"clear","compatibility":"verified","cost":"free"}' "$approved_current" "$approved_previous")"
MELIAN_SCENARIO=healthy "$bun" --no-install --no-env-file run ci:promote
MELIAN_SCENARIO=timeout "$bun" --no-install --no-env-file run ci:promote
MELIAN_SCENARIO=smoke-failure "$bun" --no-install --no-env-file run ci:promote
```

For GitHub Releases prepare `local-filter filter-v0.1.9` and
`local-filter filter-v0.1.10`. Repeat the approval and encoding steps with
the new receipts, set `MELIAN_DESTINATION=releases` and use this approval.

```sh
export MELIAN_APPROVAL="$(printf '{"destination":"releases","sha256":"%s","previousSha256":"%s","security":"clear","compatibility":"verified"}' "$approved_current" "$approved_previous")"
```

## Observe recovery

- `promoted` exits 0. Check `active` against the approved current digest
  and `retained` against the previous digest.
- `restored` exits 1. A simulated timeout exhausts three immediate probes
  and skips smoke. A simulated smoke failure follows the first ready probe.
  Compare `failed` and `active` with the approved current and previous digests.
  The simulator switches back to the retained bytes and checks their SHA-256.
  No received code runs and no build occurs.
- For `restore-site`, the previous site becomes active. For `offer-previous`,
  the compatible earlier download becomes available. A real user would
  first back up local state, verify the offered executable and target,
  explicitly choose the downgrade and recheck local operation before
  restoring compatible data. Never silently replace an installed filter.
- `blocked` exits 1. Stop and investigate. Retain the last known safe
  version. Correct the evidence or obtain a new review before retrying.
  Never rebuild a rollback artifact to stand in for missing bytes.

## Workflow boundary

Only a manually dispatched caller in `Antazx/melian` on `main` can run
the reusable job. Before checkout a shell guard compares the event and
exact branch spelling, including case. There is no caller enabled here.
Pass the values below through `with`. Do not pass or inherit secrets.
Treat workflow inputs and logs as public and use synthetic data only.

| Input | Environment variable | Contract |
| --- | --- | --- |
| `destination` | `MELIAN_DESTINATION` | `releases` for Local filter or `pages` for Static demo |
| `approval` | `MELIAN_APPROVAL` | Compact JSON as above with unique keys and both reviews |
| `candidate` | `MELIAN_CANDIDATE` | Current file as single-line Base64, at most 32,768 characters |
| `previous` | `MELIAN_PREVIOUS` | Retained file with the same encoding and limit |
| `scenario` | `MELIAN_SCENARIO` | `healthy` by default, `timeout` or `smoke-failure` |

The runner reads the caller SHA with a read-only token and disables
credential persistence. Bootstrap reads pinned packages. The promotion
process receives only the specified variables, local paths and an OS
network denial. The OS also limits its file writes to a private temporary
directory and the null device. The simulator removes its local copies.
No deployment credentials, write scopes, uploads or provider APIs are
needed by the simulator. The job has a 15-minute limit. Each destination
has its own concurrency group with cancellation of active runs disabled.
Do not depend on pending runs being preserved or ordered.

## Verify isolation

After exporting the approved inputs above, run the [same step as the
workflow](../tools/ci/rehearse-promotion.sh) on macOS outside an existing
sandbox. The OS does not allow nested profiles.

```sh
MELIAN_SCENARIO=healthy /bin/sh ./tools/ci/rehearse-promotion.sh
MELIAN_SCENARIO=smoke-failure /bin/sh ./tools/ci/rehearse-promotion.sh
```

Before launching Bun, the sandboxed process must observe `EPERM` both
when opening a disposable writable probe outside its private directory for
writing and when attempting a TCP connection to loopback port 1. Any
other result aborts the step before promotion. The probe never addresses
an external host. The wrapper removes its scratch directory on exit.
Expect the same JSON and exit codes as the local command.

Run `"$bun" --no-install --no-env-file test ./tools/ci/promotion.test.ts`
for local command and workflow contract tests. Provider-side permissions,
serialization, real service health, installation and publication remain
untested. No real product is available.
