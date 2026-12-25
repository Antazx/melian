#!/bin/sh
set -eu
[ "$#" -eq 2 ]
[ "${#1}" = 40 ] && [ "${#2}" = 40 ] || exit 2
case "$1$2" in *[!0-9a-f]*) exit 2 ;; esac
case "${MELIAN_ARCHIVES:-}" in /*) ;; *) exit 2 ;; esac

# Only the checkout and scratch subtree are readable in the offline profile.
root=$(pwd -P)
cd -P "$HOME"
work=$(mktemp -d "$HOME/filter-check.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
cd -P "$work"
mkdir -p tools src/filter tests/filter ci
cd -P "$root"
cp package.json package-lock.json tsconfig.json bootstrap.sh "$work/"
printf '%s\n' '{"extends":"./tsconfig.json","include":["src","tests"]}' > "$work/filter.json"
cp tools/bootstrap.ts "$work/tools/"
cp src/filter/index.ts src/filter/filter.ts src/filter/laya.ts src/filter/laya_cpu.py src/filter/requirements.txt "$work/src/filter/"
cp tests/filter/filter.test.ts "$work/tests/filter/"
cp tools/ci/filter-build.ts "$work/tools/"
cp tools/ci/junit.ts tools/ci/manifest.ts tools/ci/commands.ts "$work/ci/"
cd -P "$work"
export BUN_JSC_useJIT=0
bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
/bin/sh ./bootstrap.sh --filter >&2
# Pin the reviewed asset manifest, bridge and wheel lock in the offline check.
"$bun" --no-install -e '
  for (const [file, expected] of [
    ["src/filter/laya_cpu.py", "0320d50692ec1d0fa7f2f709d258145857de76dce40d6cdecc028fd9a8c25f67"],
    ["src/filter/requirements.txt", "a791991dc5dbbbb4c0f516f40828c111288658ab9e95ef50e4dc99dc1136f095"],
  ]) {
    const actual = new Bun.CryptoHasher("sha256").update(await Bun.file(file).arrayBuffer()).digest("hex");
    if (actual !== expected) process.exit(1);
  }
'
"$bun" --no-install node_modules/typescript/lib/tsc.js --noEmit -p filter.json >&2
status=0
"$bun" --no-install test ./tests/filter/filter.test.ts --reporter=junit --reporter-outfile=result.xml >&2 || status=$?
result=$("$bun" --no-install -e '
  import {parseJUnit} from "./ci/junit";
  const report=parseJUnit(await Bun.file("result.xml").text(),["tests/filter/filter.test.ts"],".");
  console.log(report.failed ? "failed" : "passed");
')
[ "$status" = 0 ] || [ "$result" = failed ] || exit 1
if [ "$result" = passed ]; then
  mkdir "$work/evidence"
  MELIAN_MANIFEST="$work/evidence/manifest.json" "$bun" --no-install ./tools/filter-build.ts
fi
printf '{"base":"%s","candidate":"%s","criteria":[1,2,3],"result":"%s"}\n' "$1" "$2" "$result"
