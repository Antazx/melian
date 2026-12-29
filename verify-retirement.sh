#!/bin/sh
set -eu
[ "$#" -eq 2 ] || exit 2
[ "${#1}" = 40 ] && [ "${#2}" = 40 ] || exit 2
case "$1$2" in *[!0-9a-f]*) exit 2 ;; esac
case "${MELIAN_ARCHIVES:-}" in /*) ;; *) exit 2 ;; esac
case "${HOME:-}" in /*) ;; *) exit 2 ;; esac
umask 077
root=$(pwd -P)
cd -P "$HOME"
work=$(mktemp -d "$HOME/retirement.XXXXXXXX")
cleanup() {
  cd -P "$HOME" || exit 1
  case "$work" in
    "$HOME"/retirement.????????) rm -r -- "$work" ;;
    *) exit 1 ;;
  esac
}
trap cleanup 0
trap 'exit 1' HUP INT TERM
cd -P "$work"
mkdir -p tools/loop
mkdir -p .agents/skills/code-review
cp "$root"/AGENTS.md .
cp "$root"/.agents/skills/code-review/SKILL.md .agents/skills/code-review/
cp "$root"/package.json "$root"/package-lock.json "$root"/bootstrap.sh .
cp "$root"/tools/bootstrap.ts tools/
cp "$root"/tools/loop/*.ts "$root"/tools/loop/tsconfig.json tools/loop/
export BUN_JSC_useJIT=0
/bin/sh ./bootstrap.sh --filter >&2
bun=./node_modules/@oven/bun-darwin-aarch64/bin/bun
"$bun" --no-install node_modules/typescript/lib/tsc.js --noEmit -p tools/loop/tsconfig.json >&2
export TMPDIR="$work"
if ! "$bun" --no-install test --test-name-pattern '^offline retirement ' \
    ./tools/loop/integrate.test.ts > "$work/results" 2>&1; then
  cat "$work/results" >&2
  exit 1
fi
cat "$work/results" >&2
grep -Eq '^[[:space:]]*3 pass([[:space:]]|$)' "$work/results" || exit 1
trap - 0 HUP INT TERM
cleanup
printf '{"base":"%s","candidate":"%s","criteria":[1,2,3,4,5],"result":"passed"}\n' "$1" "$2"
