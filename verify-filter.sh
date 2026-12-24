#!/bin/sh
set -eu
[ "$#" -eq 2 ]
[ "${#1}" = 40 ] && [ "${#2}" = 40 ] || exit 2
case "$1$2" in *[!0-9a-f]*) exit 2 ;; esac
case "${MELIAN_ARCHIVES:-}" in /*) ;; *) exit 2 ;; esac

work=$(mktemp -d "$HOME/filter-check.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/tools" "$work/src/filter" "$work/tests/filter"
cp package.json package-lock.json tsconfig.json bootstrap.sh "$work/"
cp tools/bootstrap.ts "$work/tools/"
cp src/filter/index.ts src/filter/filter.ts "$work/src/filter/"
cp tests/filter/filter.test.ts "$work/tests/filter/"
cp tools/ci/filter-build.ts "$work/tools/"
cd "$work"
export BUN_JSC_useJIT=0
bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
/bin/sh ./bootstrap.sh --filter >&2
"$bun" --no-install node_modules/typescript/lib/tsc.js --noEmit >&2
"$bun" --no-install test ./tests/filter/filter.test.ts >&2
mkdir "$work/evidence"
MELIAN_MANIFEST="$work/evidence/manifest.json" "$bun" --no-install ./tools/filter-build.ts
printf '{"base":"%s","candidate":"%s","criteria":[1,2,3,4],"result":"passed"}\n' "$1" "$2"
