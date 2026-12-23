#!/bin/sh
set -eu

[ "$#" -eq 2 ] || exit 2
[ "${#1}" -eq 40 ] && [ "${#2}" -eq 40 ] || exit 2
case "$1$2" in *[!0-9a-f]*) exit 2 ;; esac
case "${MELIAN_ARCHIVES:-}" in /*) ;; *) exit 2 ;; esac

source_dir=$(pwd -P)
cd -P "$HOME"
work=$(mktemp -d "$HOME/melian-check.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
export BUN_JSC_useJIT=0
bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
tsc=./node_modules/typescript/lib/tsc.js

check_project() {
  mkdir -p "$1/tools"
  cd -P "$1"
  cp "$source_dir/bootstrap.sh" "$source_dir/package.json" "$source_dir/package-lock.json" "$source_dir/tsconfig.json" .
  cp "$source_dir/tools/bootstrap.ts" "$source_dir/tools/bootstrap.test.ts" tools/
  /bin/sh ./bootstrap.sh
  [ "$("$bun" --version)" = 1.3.14 ]
  [ "$("$bun" --no-install "$tsc" --version)" = 'Version 5.9.3' ]
  "$bun" --no-install test ./tools/bootstrap.test.ts
  "$bun" --no-install "$tsc" --noEmit
}

expect_rejection() {
  expected=$1
  shift
  status=0
  "$@" || status=$?
  [ "$status" = "$expected" ]
}

cd -P "$work"
check_project first >/dev/null 2>&1
cd -P "$work"
check_project second >/dev/null 2>&1
/bin/sh ./bootstrap.sh >/dev/null 2>&1

# Replace only the disposable Bun archive after verification, before extraction.
digest=$(sed -n 's/^  \([0-9a-f]\{128\}\)$/\1/p' bootstrap.sh)
[ "${#digest}" = 128 ]
mkdir -p changed
cat <"$MELIAN_ARCHIVES/$digest.tgz" >"changed/$digest.tgz"
sed '/^  \/usr\/bin\/tar /i\
  if [ "$1" = "$runtime" ]; then\
    echo changed >"changed/$digest.tgz"\
    MELIAN_ARCHIVES=$original\
  fi
' bootstrap.sh >changed-cache.sh
original=$MELIAN_ARCHIVES MELIAN_ARCHIVES=$PWD/changed /bin/sh ./changed-cache.sh >/dev/null 2>&1
grep -qx changed "changed/$digest.tgz"

printf 'keep\n' >node_modules/local-marker
expect_rejection 15 /bin/sh ./bootstrap.sh >/dev/null 2>&1
grep -qx keep node_modules/local-marker

sed 's/--version)" != 1\.3\.14/--version)" != 1.3.13/' bootstrap.sh >wrong-version.sh
expect_rejection 14 /bin/sh ./wrong-version.sh >/dev/null 2>&1
mkdir -p bad
printf 'corrupt\n' >"bad/$digest.tgz"
MELIAN_ARCHIVES=$PWD/bad expect_rejection 13 /bin/sh ./bootstrap.sh >/dev/null 2>&1
mkdir -p "nonregular/$digest.tgz"
MELIAN_ARCHIVES=$PWD/nonregular expect_rejection 13 /bin/sh ./bootstrap.sh >/dev/null 2>&1
printf '\n' >>package-lock.json
expect_rejection 11 /bin/sh ./bootstrap.sh >/dev/null 2>&1
cp "$source_dir/package-lock.json" .
printf '{"devDependencies":{}}\n' >package.json
expect_rejection 10 /bin/sh ./bootstrap.sh >/dev/null 2>&1

printf '{"base":"%s","candidate":"%s","criteria":[1,2,3],"result":"passed"}\n' "$1" "$2"
