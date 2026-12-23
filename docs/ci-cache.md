# Reuse deterministic static work

Use a dedicated private directory for a trusted local checkout. After
[provisioning the tools](../README.md#full-local-validation), run the same
command twice without changing the inputs.

```sh
cache=$(mktemp -d /private/tmp/melian-format.XXXXXXXX)
bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
"$bun" --no-install run check:full --local-cache "$cache"
"$bun" --no-install run check:full --local-cache "$cache"
```

The first successful `loop-format` check writes a private entry. The second
reports `cached` with no test counts. Both runs schedule the same obligations,
run all required suites and produce new evidence. Without the option every
job executes normally. CI and GitHub Actions ignore local reuse requests.

## Trust and invalidation

- Bootstrap verifies dependency archives from `MELIAN_ARCHIVES` against
  pinned digests. The loop uses a separate frozen npm installation. Keep
  these dependency stores separate from static entries, job evidence and
  distributable artifacts.
- The static key includes the physical checkout, candidate file digest
  (including both lockfiles and CI configuration), the loop TypeScript
  inputs even when ignored, tsconfig, Bun and Prettier bytes, file modes,
  command, fixed environment, OS and architecture. A detected Prettier or EditorConfig
  configuration disables reuse so the original command still applies it.
  The key includes the loop ignore files. The runner rechecks the key after
  formatting and saves only after the gate accepts the unchanged candidate. A changed
  input requires a new successful check.
- Only a successful format check can populate this cache. Entries contain
  a version, job, key and outcome. They contain no source, environment
  values, tool output or credentials. Tests, services, model responses,
  migrations and release artifacts are never cached here.
- Use only a directory owned by the current user, inaccessible to group
  and others, outside the checkout. Never import entries or share the
  directory with another trust domain. Same-user code can write files
  as you. Keep fork work isolated and leave this option off there.
- Unreadable, changed or nonregular entries trigger execution. No entry
  is overwritten. For recovery, omit the option or use a fresh directory.
  Reprovision missing dependencies before retrying. An unsuccessful check
  still blocks validation.
