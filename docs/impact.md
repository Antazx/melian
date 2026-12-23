# Explain and run affected checks

After [local setup](../README.md), run these commands from the repository root.
Both read local Git history and the current checkout. Neither fetches a base.

```sh
bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
"$bun" --no-install run check:impact
"$bun" --no-install run check:affected
"$bun" --no-install run check:impact --base origin/parent
"$bun" --no-install run check:affected --base origin/parent
```

Use the actual PR target for a stack. An explicit `--base` accepts a local
branch (`parent` or `refs/heads/parent`), its remote-tracking ref
(`origin/parent` or `refs/remotes/origin/parent`) or a full commit SHA.
Only these namespaces participate in branch lookup. Tags cannot shadow a
branch. Abbreviated hashes and unsupported refs trigger full checks.
Use `refs/heads/` for a branch name that looks like a short hash.
Without an explicit base the command uses
`origin/$GITHUB_BASE_REF` when set and `origin/develop` locally. Fetch the
latest target before relying on the result. A local checkout cannot detect
an update that exists only on the remote. Use the proposed head checkout.

The [optional pre-push hook](../README.md#optional-git-hooks) retains the
offline fast checks and the inventory of the exact pushed HEAD. It then
runs `check:affected` once. The remote tip of the branch being pushed
does not identify the parent of a stacked PR. Set `MELIAN_PUSH_BASE` for
that push to override the default target. Fetch before running either step.

```sh
git fetch origin
"$bun" --no-install run check:impact --base origin/parent
MELIAN_PUSH_BASE=origin/parent git push
```

## Read the plan

`check:impact` writes JSON to stdout. The `impact` field includes the requested
base, its resolved commit, the unique merge base with HEAD, changed paths,
affected components and the selection reason. Paths include committed,
staged, unstaged and untracked work. Git ignores are respected for untracked
files. A rename contributes both paths, including the old owner.

`check:affected` recomputes and prints the plan before passing it directly to
the [full runner](../tools/ci/full.ts). Each invocation gets a new run ID.
The evidence directory contains `manifest.json` and a record per obligation.
Excluded jobs produce `not_affected`. Products without a suite retain
`intentionally_skipped` and `never-introduced`. A changed candidate, base or
plan during execution invalidates the run. Refresh the base and rerun after
a target update. The printed `Metrics` path opens in the
[offline report](ci-reports.md). Excluded jobs show zero queue time, and
the metrics omit the changed paths and branch names.

The [coverage comparison](ci-gate.md#coverage-and-mandatory-safety-evidence)
uses this same merge base, including when a stack overrides the default.
Neither affected checks nor their gate replay use `MELIAN_COVERAGE_BASE`.
An excluded job retains its registered files and safety cases in the plan.
Its record carries no execution, safety or coverage results.

The runner writes a separate receipt and invokes [ci:gate](ci-gate.md)
in another process, including after failed checks. The gate reconstructs
the selection with the same base and run ID. It rejects a moved base,
changed paths or obligations and accepts `not_affected` only for
`outside-scope` jobs. A documentation-only success reports zero tests
because the required Markdown check is a command rather than a test suite.

| Change | Required work |
| --- | --- |
| README, glossary, docs or loop guides without code consumers | Markdown formatting, headings and local links through `docs` |
| Isolated TypeScript under `tools/loop` | Loop formatting, types and tests, plus architecture and docs |
| Functional source, tests, fixtures or contracts | Root checks including the entire root suite for transversal safety, hook integration and loop jobs if connected |
| CI, the PR integrity recipe in `docs/pull-requests.md`, selector, architecture checker or its import parser, build and runtime inputs, shared events or images, migrations, package manifests or lockfiles | All jobs |
| Unknown or empty scope, deleted code, unresolved imports, shallow history, missing or multiple merge bases | All jobs |

Missing history is reported as `incomplete-history`. An invalid candidate
that cannot be fingerprinted blocks execution. A successful preview only
means a plan could be produced. Run the checks to obtain evidence.

## Register a component

Keep TypeScript and its tests in `src/<name>/` and `tests/<name>/`.
The same name explicitly owns `fixtures/<name>/` and `contracts/<name>/`
inputs, including JSON, text and synthetic EML. Use lowercase letters,
digits and hyphens, beginning with a letter. Reserve `docs` and `global`.
The selector parses source without executing it, resolves literal imports
with Bun and visits dependencies and consumers once per component, even in
cycles. This includes Markdown imported as text and literal calls through
`import.meta["require"]`. Dynamic loader paths select all jobs. Use explicit imports for cross-component data dependencies. Extend
[the mapping](../tools/ci/impact-graph.ts) and its command tests before
introducing a new layout or implicit cross-component input.

Selection works at the job level. Register every new mandatory safety test
file in [the manifest](../tools/ci/manifest.ts) and update the
[runner fixture](../tools/ci/full.test.ts) when that capability ships.
The current product examples are synthetic. Reproduce the selector tests with
`"$bun" --no-install test ./tools/ci/impact.test.ts`.
