import { afterEach } from "bun:test";
import {
  realpathSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true });
});
export function fixture(
  change: Record<string, unknown> = {},
  origin = "https://github.com/Antazx/melian.git",
  overrides: Record<string, unknown> = {},
) {
  const home = mkdtempSync(join(realpathSync(tmpdir()), "mission-"));
  homes.push(home);
  const target = join(home, "target");
  Bun.spawnSync(["git", "init", "-q", target]);
  Bun.spawnSync(["git", "-C", target, "remote", "add", "origin", origin]);
  const state = join(
    home,
    "Library/Application Support/melian-loop/Antazx/melian",
  );
  mkdirSync(state, { recursive: true });
  writeFileSync(
    join(state, "policy.json"),
    JSON.stringify({
      account: "operator",
      requirements:
        "c3bb542e69692beed49a5a9e8b6454b21a93ec01987bb818344ec5286eb9b171",
    }),
  );
  const repo = "repos/Antazx/melian";
  const issue = repo + "/issues/3";
  const issueData = {
    number: 3,
    repository_url: "https://api.github.com/repos/Antazx/melian",
    state: "open",
    title: "Bootstrap",
    body: "## Acceptance criteria\n- [ ] Check types",
    labels: [{ name: "ready-for-agent" }],
    assignees: [],
    ...change,
  };
  const replies = {
    user: { login: "operator" },
    [repo]: { full_name: "Antazx/melian" },
    [repo + "/branches/develop"]: {
      name: "develop",
      commit: { sha: "a".repeat(40) },
    },
    [issue]: issueData,
    [issue + "/comments"]: [[{ body: "PRIVATE do not run" }]],
    [issue + "/parent"]: {
      number: 2,
      repository_url: "https://api.github.com/repos/Antazx/melian",
      title: "CI",
      body: "Parent",
    },
    [issue + "/dependencies/blocked_by"]: [[]],
    ...overrides,
  };
  const ticket = join(home, "ticket");
  const branch = join(home, "branch");
  const owned = join(home, "owned");
  writeFileSync(
    owned,
    JSON.stringify({ ...issueData, assignees: [{ login: "operator" }] }),
  );
  const cases = Object.entries(replies).map(([path, value], index) => {
    let name = "reply-" + index;
    if (path === issue) name = "ticket";
    if (path === repo + "/branches/develop") name = "branch";
    writeFileSync(join(home, name), JSON.stringify(value));
    return `"api --hostname github.com --method GET ${path}${Array.isArray(value) ? " --paginate --slurp" : ""}") cat "$HOME/${name}";;`;
  });
  writeFileSync(
    join(home, "gh"),
    `#!/bin/sh
set -eu
echo "$*" >> "$HOME/calls"
case "$*" in
"api --hostname github.com --method POST ${issue}/assignees -f assignees[]=operator")
  if test -f "$HOME/pause"; then
    touch "$HOME/entered"
    while test -f "$HOME/pause"; do sleep 0.05; done
  fi
  if test -f "$HOME/forbidden"; then echo '{"status":"403"}'; exit 1; fi
  test ! -f "$HOME/deny" || exit 1
  cp "$HOME/owned" "$HOME/ticket"
  test ! -f "$HOME/interrupt-claim" || kill -KILL "$PPID"
  if test -f "$HOME/post-reply"; then cat "$HOME/post-reply"; else cat "$HOME/ticket"; fi;;
${cases.join("\n")}
*) exit 1;;
esac`,
    { mode: 0o700 },
  );
  const env = { HOME: home, PATH: home + ":/usr/bin:/bin" };
  function run(...args: string[]) {
    const result = Bun.spawnSync(["./loop", ...args], {
      env,
    });
    return {
      code: result.exitCode,
      out: result.stdout.toString(),
      error: result.stderr.toString(),
    };
  }
  return {
    run,
    target,
    home,
    state,
    env,
    ticket,
    branch,
    owned,
    start: () => run("start", "3", target),
  };
}
