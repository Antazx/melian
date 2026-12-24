import { test, expect } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fixture } from "./fixture";
test("the launcher rejects a missing or modified Bun before executing it", () => {
  const { home } = fixture();
  copyFileSync("loop", join(home, "loop"));
  const launch = () =>
    Bun.spawnSync(["/bin/sh", "./loop", "status"], { cwd: home });
  expect(launch().success).toBe(false);
  const bin = join(home, "node_modules/@oven/bun-darwin-aarch64/bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "bun"), "#!/bin/sh\ntouch ran\necho 1.3.14\n", {
    mode: 0o700,
  });
  expect(launch().success).toBe(false);
  expect(existsSync(join(home, "ran"))).toBe(false);
});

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
      scope: { issue: 3, parent: 2, prerequisites: [] },
      requirements:
        "4d3739d4fd52f7b5bd0ca941e989ee33aa615fd3835cc2e18ef8e779b4cab705",
    }),
  );
  expect(start().code).toBe(1);
});

test("a new scope authorizes one child and cannot rotate unfinished work", () => {
  const p = fixture({}, undefined, {}, undefined, undefined, {
    issue: 67,
    parent: 66,
  });
  expect(p.run("start", "3", p.target).code).toBe(1);
  const result = p.start();
  expect(result.code).toBe(0);
  const record = JSON.parse(result.out);
  expect(record).toMatchObject({ issue: 67, parent: 66 });
  expect(p.run("archive", record.id).code).toBe(1);
  expect(p.run("status")).toEqual(result);
});
