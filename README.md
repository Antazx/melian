# Melian

Melian is an open-source, local-first security project for AI agents. Its goal is to detect spam, phishing, and malicious instructions in email, SMS, and other messages before they reach an agent.

## Status

Melian is in the planning stage. No software is available yet.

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

For offline runs, set `MELIAN_ARCHIVES` to an absolute directory containing
all six registry archives named `<lowercase SHA-512 hex>.tgz`. The hashes
are the hexadecimal equivalents of the lockfile's base64 integrity values.
Without that directory each run downloads the pinned archives again.

Run the CI regression and strict type check separately:

```sh
export BUN_JSC_useJIT=0
bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
"$bun" --no-install test ./tools/bootstrap.test.ts
"$bun" --no-install ./node_modules/typescript/lib/tsc.js --noEmit
```

Verified on macOS 27.0.1 ARM64 with Bun 1.3.14, TypeScript 5.9.3,
`@types/bun` and `bun-types` 1.3.14, `@types/node` 26.6.12 and
`undici-types` 8.9.0. Linux is unverified. These checks cover development
tooling only. The independently provisioned `tools/loop` is unchanged.

## License

Melian is licensed under the [Apache License 2.0](LICENSE).

## Author

Created by [Guillermo Anta](NOTICE).
