# Melian

Melian is an open-source, local-first security project for AI agents. Its goal is to detect spam, phishing, and malicious instructions in email, SMS, and other messages before they reach an agent.

## Status

The development tools and CI are available on macOS ARM64. The
[local filter](src/filter/README.md) runs offline on synthetic EML and SMS
with scripted predictions or pinned local Laya CPU inference. The static demo is planned. Follow the
[CI acceptance guide](docs/ci-acceptance.md) to check a contribution and
rehearse a release with synthetic inputs.

## Local bootstrap (macOS ARM64)

From the root of a clean clone, run:

```sh
/bin/sh ./bootstrap.sh
```

This installs only the development tools in `node_modules`. It needs the
standard macOS command-line utilities and HTTPS access to the public npm
registry on first use. No global Bun or Node, credentials, Docker or app
configuration are required. The installer checks the frozen `package.json`
and `package-lock.json` digests, verifies each archive with SHA-512 before
extraction and checks Bun's version. Repeating the command verifies an
existing installation without replacing it. If it differs, keep your files
and use a clean clone.

For offline installation, set `MELIAN_ARCHIVES` to an absolute directory
containing the 148 registry archives for macOS ARM64 named
`<lowercase SHA-512 hex>.tgz`. Convert the lockfile's base64 integrity
values to hex. Omit packages whose `os` or `cpu` list excludes this platform.
Without that directory each installation downloads the pinned archives again.

## Fast local validation

After bootstrap, run this from the repository root, even when offline.

```sh
./node_modules/@oven/bun-darwin-aarch64/bin/bun --no-install run check:fast
```

The command prints each result, the working directory and command for
each failure, total elapsed time and a path to the
[offline metrics report](docs/ci-reports.md). Any failure makes the command exit
nonzero. It runs two checks at a time by default. Set `MELIAN_FAST_JOBS`
to an integer from 1 to 4 to adjust concurrency.

- Prettier checks TypeScript, MJS and JSON. Typed ESLint, strict
  `tsc --noEmit` and Knip cover the root TypeScript project.
- The [architecture check](tools/loop/boundaries.ts) rejects imports
  from development tools into product code, including through helpers.
- Markdown checks require a single top-level title, no skipped heading
  levels, no trailing spaces and a final newline. They verify local
  links, images and Markdown heading fragments without fetching URLs.
  Third-party skill examples are excluded and no file is reformatted.
- `check:fast` runs the root suite. [Impact selection](docs/impact.md)
  is available through `check:affected`. The [supervised loop](tools/loop/README.md) retains
  its own installation, formatting, type checks and tests.

To isolate the bootstrap regression and strict type check, run separately.

```sh
bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
"$bun" --no-install test ./tools/bootstrap.test.ts
"$bun" --no-install ./node_modules/typescript/lib/tsc.js --noEmit
```

The ten-second target is informational. At initial bootstrap on macOS 27.0.1 ARM64 with
Bun 1.3.14 and TypeScript 5.9.3, three consecutive runs took 3.33, 3.38
and 3.34 seconds with default concurrency. A clean installation from
cached archives took 4.05 seconds separately. These measurements cover
the initial tooling only. With 175 root tests on the #20 candidate, the
network-denied fast run took 85.852 seconds. Linux is unverified.

## Pull request checks

See [pull request validation](docs/pull-requests.md) for local reproduction,
artifact contents, fork handling and recommended branch protections.

## Optional Git hooks

Use a trusted macOS ARM64 clone after bootstrap. Provision the
[standalone loop tools](tools/loop/README.md#provision-and-test) too.
Install [Gitleaks 8.30.1](https://github.com/gitleaks/gitleaks/releases/tag/v8.30.1)
([MIT](https://github.com/gitleaks/gitleaks/blob/v8.30.1/LICENSE)) from
the root. The installer verifies the release archive's SHA-256 before
extracting the binary to the ignored `.melian-tools` directory. For an
offline install, pass the path to `gitleaks_8.30.1_darwin_arm64.tar.gz`
as the script's only argument.

```sh
/bin/sh ./tools/ci/setup-gitleaks.sh
./node_modules/@oven/bun-darwin-aarch64/bin/bun --no-install test ./tools/ci/hooks.integration.ts
git config --show-origin --get core.hooksPath
```

The last command exits 1 if unset. Check for existing hooks in the
configured directory or `.git/hooks` before opting in. The following
setting replaces the active hooks directory for this clone and its
linked worktrees. It leaves global configuration alone. Each worktree
needs the tracked hooks and local tools.

```sh
git config --local core.hooksPath .githooks
```

- Pre-commit verifies the scanner's SHA-256 and scans the complete
  indexed contents of added, modified, renamed or type-changed files
  with the built-in rules. Deleted files have no content to scan.
  It runs Prettier and typed ESLint on staged files in the scope of
  `check:fast`, plus Prettier for the loop. It uses a private temporary
  copy of the index and leaves partial edits, untracked files and the
  actual index alone. No automatic fixes or stashing.
- Pre-push requires a clean checkout of the revision being pushed.
  [Offline validation](#offline-validation-on-macos-arm64) runs
  `check:fast` under network isolation. The hook then inspects the
  [dependency and action inventory](tools/ci/supply-chain.ts) of that
  exact commit and runs [`check:affected`](docs/impact.md). Fetch the
  target before pushing. For a stacked PR use
  `MELIAN_PUSH_BASE=origin/parent git push` with its real target.
  Uncertain scope runs all jobs once through the affected runner.
  The inventory checks action pins locally. External advisory evidence
  remains unavailable.
- Failures and missing tools block the operation. Hooks report the
  failed stage only. Raw tool output and scanner reports are suppressed
  to avoid exposing sensitive values. Inspect the staged changes locally.
  Secret detection covers known patterns and does not guarantee that all
  secrets are found. These optional hooks require trusted project code
  and configuration and cannot enforce server policy.

## Full local validation

Use the [weekly audit](docs/weekly.md) to compare affected and full checks
on a single candidate and investigate selection discrepancies.

Bootstrap the root first. The [loop](tools/loop/README.md#provision-and-test)
also needs its own pinned Bun and dependencies, Git, npm and the macOS
sandbox. Install from the loop lockfile in a clean checkout. Add `--offline`
to `npm ci` when its separate npm cache is warm. Provision the
[verified Gitleaks binary](#optional-git-hooks) even if hooks are disabled.
For offline setup pass the cached release archive to the installer.

```sh
(cd tools/loop && npm ci --ignore-scripts --no-audit --no-fund)
/bin/sh ./tools/ci/setup-gitleaks.sh
./node_modules/@oven/bun-darwin-aarch64/bin/bun --no-install run check:full
```

The checks need no network access or credentials after setup. Run them in a
trusted checkout. Each run gives jobs a temporary home, a restricted set of
environment variables and Bun's `--no-env-file` option. The command does not
block network access. The [offline verifier](#offline-validation-on-macos-arm64)
tests the root checks with a network denial policy. Run full validation where
macOS allows loop tests to start their own sandbox.
Local jobs share a limit of two workers by default. Set
`MELIAN_FULL_JOBS=1` for serial execution or choose a ceiling from 1 to 4.
At startup the local runner reserves one logical CPU and 512 MiB of free memory,
then budgets 512 MiB per worker, falling back to one worker on small machines.
Dedicated GitHub runners default to three workers, capped by available
cores and one slot per 2 GiB of total RAM, with a minimum of one. The
weekly comparison still requests one worker. These estimates limit concurrent jobs. Each tool manages its own threads and
memory allocations. Workers have separate temporary homes and JUnit paths.
A separate required `hooks-tests` job
runs the integration tests with the real scanner. It fails if the scanner
is missing or modified. No check installs tools. The loop checks formatting,
types and tests. Its test job runs alone and caps Bun's worker pool at the
same limit. In `check:full` and `check:affected`, each instrumented root
test worker has four minutes. Other root jobs have two minutes each.
Loop formatting and type checks have ten minutes each. The loop test suite has twenty minutes
to accommodate serial runs on constrained hosted workers. To diagnose a failure, rerun `check:fast`,
[hook integration](#optional-git-hooks) or the corresponding loop command.

Before starting any job, the command prints a private temporary directory
containing `manifest.json`. This versioned plan identifies the Git HEAD,
a digest of tracked and non-ignored untracked working files, a fresh run ID,
required jobs, suites, shards and expected JSON artifacts. Use a regular Git
checkout with a commit and regular files. Changing the candidate or manifest
during execution invalidates the run. Each artifact binds its outcome,
reason, queue time (`queueMs` since plan publication), execution time
(`durationMs`) and test counts to the candidate and the
SHA-256 of the exact manifest bytes. Keep the directory for inspection before
the system clears temporary files. The system `/usr/bin/xmllint` verifies Bun's
JUnit reports offline. Test counts include a row for each required file and
a separate aggregate for additional files. Raw test output is excluded.

Full checks report `passed`, `failed` or `infrastructure_failure`.
The Local filter build and safety cases become required when its source or
test suite appears. The Static demo remains `intentionally_skipped`. The result schema also distinguishes
`not_affected` and `flaky`. Full runs execute every required job by default.
The [private format cache](docs/ci-cache.md) can report `cached` for loop
formatting on trusted local runs. All tests still execute. Exit 0 requires all
required jobs and the [independent gate](docs/ci-gate.md) to pass. The gate
runs automatically after the runner writes the receipt, even on a job failure.
Exit 1 indicates an unsuccessful job. Exit 2 indicates invalid invocation,
candidate, plan or evidence, a gate failure after successful jobs, or
an unavailable metrics artifact after successful validation.

The root suite records [coverage and mandatory safety evidence](docs/ci-gate.md#coverage-and-mandatory-safety-evidence).
For a stacked change with `check:full`, set `MELIAN_COVERAGE_BASE` to the
actual base commit SHA before validation and again when replaying the gate.
[check:affected](docs/impact.md) uses its own selected merge base for both
coverage and gate replay.

Register new commands in [commands.ts](tools/ci/commands.ts) and required
test files in [manifest.ts](tools/ci/manifest.ts). Bun also discovers new
test files automatically. Declare prerequisites in `execution[job].after`.
All their workers must pass before the dependent job starts. Set
`exclusive: true` for heavy inference. A timeout or failed prerequisite
records an infrastructure failure and independent checks continue.
On timeout the runner kills the worker's process group. If it cannot
confirm shutdown within 1.5 seconds, it stops scheduling new work and
blocks validation. A process that creates a separate session can leave
the group. Run these checks only in a trusted checkout.
The [runner tests](tools/ci/full.test.ts) exercise two and four shards of
synthetic files in disposable repositories. Shard one discovers additional
tests and excludes files assigned to other shards. Counts are merged only
when every worker reports. Pull requests use [four root shards](docs/ci-benchmark.md)
when the root suite is required. Set `MELIAN_TEST_SHARDS=4` or `2` for one
local full or affected run. Leave it unset to keep the suite together.
Run the [synthetic benchmark laboratory](docs/ci-benchmark.md) with
`ci:benchmark` to compare partitions and cache policies independently.
When introducing a product, replace its explicit
exclusion with required checks in the same change. A missing, empty or entirely
skipped required file fails validation even when other tests pass. Local validation
does not authorize a release.

## Release candidates

Run [check:release](docs/release-candidates.md) for one product and its
own semantic tag. Both real products are unavailable. Explicit rehearsals
create synthetic, digest-bound candidates locally without publishing.
[Rehearse promotion and recovery](docs/promotion.md) with two retained
candidates and an independent approval for their digests.

## Deferred CI reviews

Run `./node_modules/@oven/bun-darwin-aarch64/bin/bun --no-install run ci:doctor`
to inspect performance triggers and product prerequisites. Full validation
also prints this report. [Record new reviews](docs/ci-doctor.md) in Git
so release deadlines survive a fresh clone.

## Offline validation on macOS ARM64

Use a clean checkout without credentials or local dotenv files. First
provision the root tools with `/bin/sh ./bootstrap.sh` as described above.
Disconnect from the network if desired. From a normal terminal, run

```sh
/bin/sh ./tools/ci/verify-offline.sh
```

Before starting Bun the verifier checks the paths of all regular files
in the root installation, including internal modules. Bootstrap verifies
the contents. When changing the lockfile, regenerate the path digest in
[the verifier](tools/ci/verify-offline.sh) from a freshly bootstrapped
macOS ARM64 checkout with a reviewed lockfile.

```sh
find node_modules -type f | LC_ALL=C sort | /usr/bin/shasum -a 256
```

The verifier creates a fresh temporary home and starts a new process with
an empty environment except for local paths and offline settings. macOS
`sandbox-exec` denies network operations for that process and its descendants.
The probe must observe `EPERM` when connecting to numeric loopback on TCP
port 1. A timeout or connection refusal does not qualify. The same sandbox
then runs `check:fast`. No download
or account is needed. A missing runtime, required package, local tool or
unavailable sandbox produces an infrastructure error (exit 2). Reprovision
in a clean tree if assets are missing. Check failures propagate to the caller.

On macOS ARM64 the probe observed `EPERM` and all seven fast checks passed
in 3.65 seconds on the initial four-test suite. This measures a cold process
with an empty home. It does not flush the OS file cache, trace every attempted
connection or isolate arbitrary code from the filesystem. Use a trusted
checkout. This exercise excludes the independent loop suite, which starts
its own sandbox, real inference, delivery and hosted checks. The command
reports external evidence as unavailable. Exit zero covers local checks
only. A required external check still needs current verified evidence.

## License

Melian is licensed under the [Apache License 2.0](LICENSE).

## Author

Created by [Guillermo Anta](NOTICE).
