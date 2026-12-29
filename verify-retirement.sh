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
printf '%s' 'import { strict as assert } from "node:assert";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { project } from "./authority";
import { reconcileRemoval, verifyClosure, verifyInventory } from "./retirement";

const closedAt = "2026-01-01T00:00:00Z";
const issue = {
  number: 92, repository_url: `https://api.github.com/repos/${project.repository}`,
  state: "closed", state_reason: "completed", closed_at: closedAt,
  closed_by: { login: "operator" },
};
function check(value: unknown) {
  verifyClosure(value, 92, "operator", closedAt);
}
check(issue);
for (const change of [
  { number: 93 }, { repository_url: "https://example.invalid" },
  { state: "open" }, { state_reason: "not_planned" }, { pull_request: {} },
  { closed_by: { login: "other" } }, { closed_at: "changed" },
]) assert.throws(() => check({ ...issue, ...change }));

assert.equal(reconcileRemoval(false, true, false), "pending");
assert.equal(reconcileRemoval(false, false, true), "absent");
assert.throws(() => reconcileRemoval(false, false, false));
assert.throws(() => reconcileRemoval(true, true, false));
assert.throws(() => reconcileRemoval(true, true, true));
assert.equal(reconcileRemoval(true, false, false), "removed");
assert.equal(reconcileRemoval(true, false, true), "removed");

const root = join(process.cwd(), "checkout");
mkdirSync(join(root, "vendor"), { recursive: true });
const file = join(root, "vendor", "dependency.js");
writeFileSync(file, "reviewed");
const tracked = "vendor/dependency.js\0";
const inspect = (flag: string) => verifyInventory(root, tracked, `${flag} ${tracked}`);
inspect("H");
writeFileSync(file, "local edit");
assert.throws(() => inspect("h"));
assert.throws(() => inspect("S"));
assert.equal(readFileSync(file, "utf8"), "local edit");
const extra = join(root, "node_modules");
mkdirSync(extra);
assert.throws(() => inspect("H"));
writeFileSync(join(extra, "local.js"), "private");
assert.throws(() => inspect("H"));
assert.equal(readFileSync(join(extra, "local.js"), "utf8"), "private");
const linked = join(process.cwd(), "linked");
mkdirSync(linked);
symlinkSync(file, join(linked, "dependency.js"));
assert.throws(() => verifyInventory(linked, "dependency.js\0", "H dependency.js\0"));
process.stdout.write("verified");
' > tools/loop/retirement-offline.ts
"$bun" --no-install node_modules/typescript/lib/tsc.js --noEmit -p tools/loop/tsconfig.json >&2
result=$("$bun" --no-install tools/loop/retirement-offline.ts)
[ "$result" = verified ] || exit 1
trap - 0 HUP INT TERM
cleanup
printf '{"base":"%s","candidate":"%s","criteria":[1,2,3,4,5],"result":"passed"}\n' "$1" "$2"
