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
"$bun" --no-install --no-env-file run check:release static-demo demo-v0.2.0 --rehearse linux-x64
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
contains only a fixed text fixture with its own digest, the checkout LICENSE
and NOTICE, a single-component software bill of materials, provenance and
synthetic observations. The provenance records HEAD, the CI file fingerprint,
the Bun version and host, manifest, lockfile and TypeScript configuration
digests, and synthetic filter, model and rules revisions. The observations
bind to this whole subject. Development tools and model weights stay outside
the artifact.

Both targets model **simulated** native runs. The host identifies where
the rehearsal ran. Selecting Linux on a Mac supplies no evidence of Linux
support. The filter fixture models offline inference on the same six inputs
from source and packaged JIT. Bun 1.3.14 exposes `--compile` and bytecode
caching. Neither demonstrates native AOT. The demo fixture models individual
analysis, bulk filtering and reset offline. All counts including zero network
requests are fixture values. The command performs no product build, inference,
browser test, tag creation or publication.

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
for inspecting previously approved bytes without rebuilding them or
requiring the current HEAD. Use `checkRelease` for current validation.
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
