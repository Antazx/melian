import { expect } from "bun:test";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { pilot } from "./fixture";

export const check = { path: "verify.sh", criteria: [1] };
export const isolationProbe = `if (echo overwrite > value.ts) 2>/dev/null; then exit 1; fi
if cat "../../../../Library/Application Support/melian-loop/Antazx/melian/policy.json" >/dev/null 2>&1; then exit 1; fi
if cat "../worker/request" >/dev/null 2>&1; then exit 1; fi`;
export const passing = `test "$(cat value.ts)" = good || exit 1
printf '{"base":"%s","candidate":"%s","criteria":[1],"result":"passed"}' "$1" "$2"
`;

export function candidate(
  options: Record<string, unknown> = {},
  script = passing,
  edit = "echo good > value.ts",
  gap = false,
  withCompiler = false,
  seconds = 60,
  permissions?: string[],
) {
  const p = pilot(
    {
      files: ["value.ts", "verify.sh", ".prettierignore", "bunfig.toml"],
      seconds,
      attempts: 4,
      decisions: [],
      review: {
        checks: [check, { path: "hosted.sh", criteria: [1], bootstrap: true }],
        ...options,
      },
    },
    permissions,
    "Bootstrap",
    script,
    withCompiler,
  );
  expect(p.claim().code).toBe(0);
  return commitCandidate(p, edit, gap);
}

export function commitCandidate(
  p: ReturnType<typeof pilot>,
  edit: string,
  gap = false,
) {
  function codex(body: string) {
    writeFileSync(
      join(p.home, "codex"),
      '#!/bin/sh\nset -eu\ncat > "$HOME/request"\n' + body,
      { mode: 0o700 },
    );
  }
  function implementer(changes: string) {
    codex(`${changes}
echo '{"kind":"ready","checks":{"regression":"red-green","negative":"passed","types":"passed","suite":"passed","diff":"reviewed"},"acceptance":["${gap ? "unverified" : "passed"}"],"gaps":${gap ? '["missing-tool"]' : "[]"}}'`);
  }
  implementer(edit);
  const implement = () => p.run("implement", p.id, p.target, "--supervised");
  function commit() {
    const proposed = implement();
    expect(proposed.code).toBe(0);
    const { tree } = z
      .object({ tree: z.string() })
      .parse(JSON.parse(proposed.out));
    expect(p.run("commit", p.id, p.target, tree).code).toBe(0);
    return p.git(p.tree, "rev-parse", "HEAD");
  }
  const head = commit();
  const review = (...args: string[]) =>
    p.run("review", p.id, p.target, "--supervised", ...args);
  function reviewer(change = "") {
    codex(`${isolationProbe}
test ! -f "$HOME/results"
grep -q 'read-only' "$HOME/request"
tail -1 "$HOME/request" | BUN_JSC_useJIT=0 "${process.execPath}" --no-install -e '
const {reviewer,base,candidate,axes,openFindings}=await Bun.stdin.json();
const report={reviewer,base,candidate,resolved:openFindings,reports:axes.map(axis=>({axis,verdict:"pass",findings:[]}))};
${change}
console.log(JSON.stringify(report))'`);
  }
  reviewer();
  function requests() {
    return readdirSync(dirname(p.tree))
      .filter((name) => name.startsWith("review-"))
      .map((name) =>
        readFileSync(join(dirname(p.tree), name, "request"), "utf8"),
      );
  }
  return { ...p, head, review, reviewer, requests, commit, codex, implementer };
}
