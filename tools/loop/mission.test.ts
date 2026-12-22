import { test, expect, afterEach } from "bun:test";
import {
  readFileSync,
  realpathSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  readdirSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true });
});
function fixture(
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
  const replies = {
    user: { login: "operator" },
    [repo]: { full_name: "Antazx/melian" },
    [repo + "/branches/develop"]: {
      name: "develop",
      commit: { sha: "a".repeat(40) },
    },
    [issue]: {
      number: 3,
      repository_url: "https://api.github.com/repos/Antazx/melian",
      state: "open",
      title: "Bootstrap",
      body: "## Acceptance criteria\n- [ ] Check types",
      labels: [{ name: "ready-for-agent" }],
      assignees: [],
      ...change,
    },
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
  writeFileSync(
    join(home, "gh"),
    `#!/bin/sh
echo "$*" >> "$HOME/calls"
case "$*" in
${Object.entries(replies)
  .map(
    ([path, value]) =>
      `"api --hostname github.com --method GET ${path}${Array.isArray(value) ? " --paginate --slurp" : ""}") printf '%s' '${JSON.stringify(value)}';;`,
  )
  .join("\n")}
*) exit 1;;
esac`,
    { mode: 0o700 },
  );
  function run(...args: string[]) {
    const result = Bun.spawnSync(["./loop", ...args], {
      env: { HOME: home, PATH: home + ":/usr/bin:/bin" },
    });
    return {
      code: result.exitCode,
      out: result.stdout.toString(),
      error: result.stderr.toString(),
    };
  }
  return { run, target, home, state, start: () => run("start", "3", target) };
}
test("a clean target stays untouched and offline status survives restart", () => {
  const { start, run, target, home } = fixture();
  const result = start();
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out)).toMatchObject({
    issue: 3,
    account: "operator",
    base: "develop",
    reason: "eligible",
    next: "supervised-claim",
  });
  expect(result.out).not.toContain("PRIVATE");
  const calls = readFileSync(join(home, "calls"), "utf8");
  expect(calls.trim().split("\n")).toHaveLength(7);
  expect(run("status")).toEqual(result);
  expect(readFileSync(join(home, "calls"), "utf8")).toBe(calls);
  expect(readdirSync(target)).toEqual([".git"]);
});
for (const [reason, change] of Object.entries({
  assigned: { assignees: [{ login: "someone" }] },
  closed: { state: "closed" },
  unready: { labels: [] },

  pr: { pull_request: {} },
})) {
  test("reject " + reason, () => {
    const { start, run } = fixture(change);
    expect(start().code).toBe(1);
    expect(run("status").code).toBe(1);
  });
}
const repo = "repos/Antazx/melian";
for (const [reason, overrides] of Object.entries({
  identity: { user: { login: "intruder" } },
  repository: { [repo]: { full_name: "other/melian" } },
  base: { [repo + "/branches/develop"]: null },
  parent: {
    [repo + "/issues/3/parent"]: { number: 4, title: "Other", body: "other" },
  },
  foreignParent: {
    [repo + "/issues/3/parent"]: {
      number: 2,
      repository_url: "https://api.github.com/repos/other/melian",
      title: "CI",
      body: "Parent",
    },
  },
  unverifiedClosure: {
    [repo + "/issues/3/dependencies/blocked_by"]: [
      [{ state: "closed", state_reason: "not_planned" }],
    ],
  },
  blocked: {
    [repo + "/issues/3/dependencies/blocked_by"]: [[], [{ state: "open" }]],
  },
  unknown: { [repo + "/issues/3/dependencies/blocked_by"]: null },
  comments: { [repo + "/issues/3/comments"]: null },
})) {
  test("reject " + reason + " before creating state", () => {
    const { start, state } = fixture({}, undefined, overrides);
    expect(start().code).toBe(1);
    expect(readdirSync(state)).toEqual(["policy.json"]);
  });
}
test("reject another origin", () => {
  const { start, state } = fixture({}, "https://github.com/other/melian.git");
  expect(start().code).toBe(1);

  expect(readdirSync(state)).toEqual(["policy.json"]);
});
test("another start cannot replace the original mission", () => {
  const { start, run } = fixture();
  const first = start();
  expect(first.code).toBe(0);
  expect(start().code).toBe(1);
  expect(run("status")).toEqual(first);
});
test("an edit to approved requirements cannot broaden scope", () => {
  const { start, state } = fixture({
    body: "## Acceptance criteria\n- [ ] Publish a release",
  });
  expect(start().code).toBe(1);
  expect(readdirSync(state)).toEqual(["policy.json"]);
});
test("reject a different push destination", () => {
  const { start, target } = fixture();
  Bun.spawnSync([
    "git",
    "-C",
    target,
    "remote",
    "set-url",
    "--push",
    "origin",
    "https://github.com/other/melian.git",
  ]);
  expect(start().code).toBe(1);
});
test("reject a state directory under Git", () => {
  const { state, start } = fixture();
  Bun.spawnSync(["git", "init", "-q", state]);
  expect(start().code).toBe(1);
});
test("reject another ticket even with an approved origin", () => {
  const { run, target, state } = fixture();
  expect(run("start", "4", target).code).toBe(1);
  expect(readdirSync(state)).toEqual(["policy.json"]);
});

test("an approved body still needs acceptance criteria", () => {
  const { start, state } = fixture({ body: "no criteria" });
  writeFileSync(
    join(state, "policy.json"),
    JSON.stringify({
      account: "operator",
      requirements:
        "4d3739d4fd52f7b5bd0ca941e989ee33aa615fd3835cc2e18ef8e779b4cab705",
    }),
  );
  expect(start().code).toBe(1);
});
