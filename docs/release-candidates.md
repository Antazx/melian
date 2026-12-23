# Rehearse a release candidate

Use a trusted Git checkout with the [local toolchain](../README.md#local-bootstrap-macos-arm64).
Run from its root without credentials. Each invocation selects one product.
The Local filter and Static demo have [independent versions](adr/0001-independent-releases.md)
starting at 0.x. Requests for the absent products exit 1 with
`product_unavailable`, even after a successful ordinary CI run.

```sh
bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
"$bun" --no-install --no-env-file run check:release local-filter filter-v0.1.0
"$bun" --no-install --no-env-file run check:release static-demo demo-v0.2.0
```

## Generate and inspect synthetic bytes

With [deferred reviews](ci-doctor.md) current, run either rehearsal.

```sh
"$bun" --no-install --no-env-file run check:release local-filter filter-v0.1.0 --rehearse darwin-arm64
"$bun" --no-install --no-env-file run check:release static-demo demo-v0.2.0 --rehearse darwin-arm64
```

Exit 0 prints a JSON receipt with `kind: "synthetic"`, the product, the tag,
a private temporary file path and its SHA-256. Keep the receipt separately
from the read-only file. Retain both before temporary storage expires.
Each run creates a new file without replacing an earlier candidate.
For the first example, set `path` and `sha256` from its retained receipt and run

```sh
"$bun" --no-install --no-env-file run check:release local-filter filter-v0.1.0 --verify "$path" "$sha256"
```

The digest covers the exact JSON file including the final newline. The file
contains the exact synthetic TypeScript source with its own digest, the checkout LICENSE
and NOTICE, a single-component software bill of materials, provenance and
observed fixture results. The provenance records HEAD, the CI file fingerprint,
the Bun version and host, manifest, lockfile and TypeScript configuration
digests, and synthetic filter, model and rules revisions. The observations
bind to this whole subject. Development tools and model weights stay outside
the artifact.

The current bootstrap pins Bun 1.3.14 for macOS ARM64. The command checks
the runtime version, OS, process architecture and system `uname -sm` before
running either fixture. A translated x64 process, a run marked emulated or
a request for `linux-x64` exits 1 with `unverified_target`. Linux remains
blocked pending a pinned native toolchain and native evidence.

The filter fixture runs the same six fixed predictions from source and
a temporary packaged JIT executable. Both ordered output batches must match
the expected decisions and each other. The command checks the executable
digest before and after the run, retains it with the outputs and removes
the temporary build. Bun's `--compile` and bytecode caching do not establish
native AOT support. The demo fixture runs in memory and checks individual
selection, bulk results and reset against fixed expectations.

Only the built-in fixture sources run. Verification never executes received
bytes. Both fixtures work with local inputs alone. These rehearsals measure
neither network traffic nor product performance. They establish no platform
support for the actual products. No real inference, browser test, Git tag
creation or publication takes place.

## Interpret the result

- Exit 1 blocks unavailable products, overdue evaluations and invalid or
  stale evidence. Verification checks the retained digest, product and tag,
  expected modes, target, observations, source and current inputs. A new
  HEAD invalidates an old receipt even if the files stayed identical.
- Exit 2 rejects malformed arguments, mismatched semantic tag prefixes and
  unknown rehearsal targets.
- Exit 0 verifies a synthetic rehearsal only. No JSON input can enable a
  production path. A digest identifies bytes and grants no approval.

The [reader](../tools/ci/release.ts) exposes `verifyCandidate(path, sha256)`
for inspecting retained bytes without rebuilding, executing them or
requiring the current HEAD or fixture source. The caller must supply an
independently approved digest. The reader checks integrity and the evidence
contract. It cannot grant approval. Use `checkRelease` for current validation.
Only the exact built-in source for that product is accepted as current,
which excludes development tools and other replacement programs.
Rollback still requires compatibility and security review. See
[ADR 0003](adr/0003-promote-verified-artifacts.md).

Before enabling a real product, replace its ordinary CI exclusion, reconcile
full evidence through the independent gate and obtain trusted native results
for each claimed platform and supported mode. Require actual offline inference
or demo checks, an inventory of shipped dependencies and licenses, separate
verified weights and explicit approval of the retained digest.

Run the regression tests against temporary repositories with

```sh
"$bun" --no-install --no-env-file test ./tools/ci/release.test.ts
```
