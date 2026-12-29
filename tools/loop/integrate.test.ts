import { strict as assert } from "node:assert";
import { tmpdir } from "node:os";
import * as ts from "typescript";
import { project } from "./authority";
import {
  reconcileRemoval,
  retirementReport,
  verifyClosure,
  verifyInventory,
} from "./retirement";
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { z } from "zod";
import { fixture, runAt } from "./fixture";
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  renameSync,
  cpSync,
  symlinkSync,
  appendFileSync,
  mkdirSync,
  copyFileSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { candidate, passing } from "./candidate";

function ready(script = passing, hosted = false, retirement = true) {
  const p = candidate({}, script, undefined, false, false, 60, [
    "claim",
    "implement",
    "commit",
    "review",
    "publish",
    "integrate",
    ...(retirement ? ["retire"] : []),
  ]);
  expect(p.review().code).toBe(0);
  if (hosted) {
    p.signal("required");
    p.signal("passed");
  }
  expect(
    p.run("publish", p.id, p.target, "--approve-publication", p.sha, p.head)
      .code,
  ).toBe(0);
  const integrate = (...args: string[]) =>
    p.run("integrate", p.id, p.target, ...args);
  const approve = () => integrate("--approve-merge", "42", p.sha, p.head);
  const calls = () => readFileSync(join(p.home, "calls"), "utf8");
  function external() {
    p.git(
      p.remote,
      "-c",
      "user.name=Other",
      "-c",
      "user.email=other@ci.example",
      "merge",
      "--no-ff",
      "--no-edit",
      "codex/mission-" + p.id,
    );
    const revision = p.git(p.remote, "rev-parse", "develop");
    writeFileSync(
      join(p.home, "branch"),
      JSON.stringify({ name: "develop", commit: { sha: revision } }),
    );
    const file = join(p.home, "pr");
    writeFileSync(
      file,
      JSON.stringify({
        ...JSON.parse(readFileSync(file, "utf8")),
        merged: true,
        state: "closed",
        merge_commit_sha: revision,
      }),
    );
    return revision;
  }
  return { ...p, integrate, approve, calls, external };
}

test("only fresh explicit approval of the reviewed PR, base and candidate can merge", () => {
  const p = ready();
  expect(p.integrate().code).toBe(1);
  expect(p.integrate("--approve-merge", "43", p.sha, p.head).code).toBe(1);
  expect(p.integrate("--approve-merge", "42", p.sha, p.sha).code).toBe(1);
  p.signal("review-required");
  expect(p.approve().code).toBe(1);
  expect(p.calls()).not.toContain("PUT repos/Antazx/melian/pulls/42/merge");
  expect(p.git(p.remote, "rev-parse", "develop")).toBe(p.sha);
  p.signal("approved");
  p.signal("interrupt-merge");
  p.approve();
  expect(p.git(p.remote, "rev-parse", "develop^2")).toBe(p.head);
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    integration: { stage: "merging" },
  });
  p.signal("offline");
  expect(p.integrate().code).toBe(1);
  const interrupted = JSON.parse(p.run("report").out);
  expect(interrupted).toMatchObject({
    integration: { historical: true, stage: "merging", outcome: "unconfirmed" },
    waits: [],
  });
  expect(interrupted.outcomes.at(-1)).toEqual({
    operation: "integrate",
    outcome: "unconfirmed",
  });
}, 60000);

test("recover after merge, evidence and closure, without repeating a write", () => {
  const p = ready('case "$PWD" in */recheck) exit 18;; esac\n' + passing);
  p.signal("interrupt-merge");
  p.approve();
  const revision = p.git(p.remote, "rev-parse", "develop");
  const resume = () => p.run("resume", p.id, p.target);
  expect(JSON.parse(resume().out)).toMatchObject({
    integration: { stage: "merged", revision },
  });
  p.signal("interrupt-comment");
  p.integrate();
  expect(JSON.parse(resume().out)).toMatchObject({
    integration: { stage: "commented", comment: 71 },
  });
  const evidence = readFileSync(join(p.home, "reply-4"), "utf8");
  expect(evidence).toContain(revision);
  expect(evidence).toContain("unavailable");
  expect(evidence).not.toContain("verify.sh");
  expect(evidence).not.toContain(p.home);
  p.signal("interrupt-close");
  p.integrate();
  expect(JSON.parse(resume().out)).toMatchObject({
    integration: { stage: "done", revision },
    next: "complete",
  });
  const completed = p.run("report");
  expect(JSON.parse(completed.out)).toMatchObject({
    integration: { historical: true, stage: "done", outcome: "closed" },
    unavailable: ["cpu", "peakMemory", "tokens", "cost"],
    estimates: [],
  });
  for (const item of [
    p.home,
    p.id,
    p.sha,
    p.head,
    revision,
    "verify.sh",
    "PRIVATE",
    "operator",
  ])
    expect(completed.out).not.toContain(item);
  expect(p.integrate().code).toBe(0);
  const before = JSON.parse(p.run("status").out).elapsedMs;
  expect(p.integrate("--confirm-regression", revision).code).toBe(1);
  expect(JSON.parse(p.run("status").out).elapsedMs).toBeGreaterThan(before);
  expect(p.calls()).not.toContain("state=open");
  expect(p.calls().match(/PUT .*\/merge/g)).toHaveLength(1);
  expect(p.calls().match(/POST .*\/issues\/3\/comments/g)).toHaveLength(1);
  expect(p.calls().match(/PATCH .*\/issues\/3 /g)).toHaveLength(1);
  expect(p.calls()).not.toMatch(/(POST|PUT|PATCH) .*\/issues\/(?!3\b)/);
  expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(p.head);
  const resumeSnapshot = p.run("status").out;
  const missionBranch = p.git(p.tree, "branch", "--show-current");
  const writesBeforeArchive = p.calls().match(/ (POST|PATCH|PUT) /g) ?? [];
  const completedArchive = p.run("archive", p.id, p.target);
  expect(completedArchive.code).toBe(0);
  expect(JSON.parse(completedArchive.out)).toMatchObject({
    state: "archived",
    retirement: {
      state: "removed",
      resources: [
        { name: "candidate", state: "removed" },
        { name: "integrated", state: "removed" },
        { name: "recheck", state: "removed" },
        { name: "branch", state: "removed" },
      ],
    },
  });
  const remainingTrees = p.git(p.target, "worktree", "list", "--porcelain");
  for (const root of [
    p.tree,
    join(p.tree, "..", "integrated"),
    join(p.tree, "..", "recheck"),
  ])
    expect(remainingTrees).not.toContain(`worktree ${root}\n`);
  expect(p.git(p.target, "branch", "--list", missionBranch)).toBe("");
  expect(p.calls().match(/ (POST|PATCH|PUT) /g) ?? []).toEqual(
    writesBeforeArchive,
  );
  expect(p.run("status").code).toBe(1);
  const repo = "repos/Antazx/melian";
  const { closedAt } = JSON.parse(resumeSnapshot).integration;
  const next = fixture(
    {},
    undefined,
    {
      [repo + "/issues/4/dependencies/blocked_by"]: [
        [
          {
            number: 3,
            repository_url: "https://api.github.com/" + repo,
            state: "closed",
            state_reason: "completed",
            closed_at: closedAt,
          },
        ],
      ],
      [repo + "/compare/" + revision + "..." + "a".repeat(40)]: {
        status: "ahead",
        merge_base_commit: { sha: revision },
      },
    },
    undefined,
    undefined,
    { issue: 4, parent: 2 },
  );
  const policy = join(next.state, "policy.json");
  const approved = JSON.parse(readFileSync(policy, "utf8"));
  approved.scope.prerequisites = [{ issue: 3, mission: p.id }];
  writeFileSync(policy, JSON.stringify(approved));
  expect(next.start().code).toBe(1);
  const completedDir = "completed-" + p.id;
  mkdirSync(join(next.state, completedDir), { mode: 0o700 });
  copyFileSync(
    join(p.state, completedDir, "mission.sqlite"),
    join(next.state, completedDir, "mission.sqlite"),
  );
  expect(JSON.parse(next.start().out).prerequisites).toEqual([
    { issue: 3, revision },
  ]);
  // Restore private copies at both possible interruptions between renames.
  for (const moved of [["policy.json"], ["policy.json", "recovery.sqlite"]]) {
    const interrupted = fixture();
    copyFileSync(
      join(p.state, "control.sqlite"),
      join(interrupted.state, "control.sqlite"),
    );
    mkdirSync(join(interrupted.state, completedDir), { mode: 0o700 });
    for (const name of ["policy.json", "recovery.sqlite", "mission.sqlite"]) {
      const path = join(
        interrupted.state,
        moved.includes(name) ? completedDir : "",
        name,
      );
      if (name === "policy.json")
        renameSync(
          join(interrupted.state, name),
          join(interrupted.state, "fixture-policy.json"),
        );
      copyFileSync(join(p.state, completedDir, name), path);
    }
    expect(interrupted.run("archive", p.id).code).toBe(0);
  }
}, 60000);

test("late CI obligations and a changed develop block integration", () => {
  const p = ready();
  writeFileSync(
    join(p.home, "branch"),
    JSON.stringify({ name: "develop", commit: { sha: "b".repeat(40) } }),
  );
  expect(p.approve().code).toBe(1);
  writeFileSync(
    join(p.home, "branch"),
    JSON.stringify({ name: "develop", commit: { sha: p.sha } }),
  );
  expect(
    p.run("publish", p.id, p.target, "--approve-publication", p.sha, p.head)
      .code,
  ).toBe(0);
  p.signal("required");
  p.signal("running");
  expect(p.approve().code).toBe(1);
  p.signal("disappeared");
  expect(p.approve().code).toBe(1);
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    next: "check-ci",
    publication: { ci: { result: "pending" } },
  });
  expect(p.calls()).not.toContain("PUT repos/Antazx/melian/pulls/42/merge");
  expect(p.posts()).toBe(2);
}, 60000);

test("failed checks on the actual external merge preserve evidence and block closure", () => {
  const p = ready('case "$PWD" in */integrated) exit 1;; esac\n' + passing);
  const revision = p.external();
  const result = p.integrate();
  expect(result.code).toBe(1);
  expect(JSON.parse(result.out)).toMatchObject({
    next: "operator-review",
    integration: {
      stage: "failed",
      revision,
      checks: [{ result: "failed" }, { result: "unavailable" }],
    },
  });
  expect(p.posts()).toBe(2);
  expect(p.calls()).not.toMatch(/(PUT|PATCH) /);
  expect(JSON.parse(p.run("report").out)).toMatchObject({
    integration: { stage: "failed", outcome: "failed" },
    failures: [{ operation: "integrate", outcome: "failed" }],
  });
  expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(p.head);
  expect(p.run("archive", p.id).code).toBe(1);
}, 60000);

test("external merge needs no second merge, regression needs explicit confirmation on that revision", () => {
  const p = ready(`case "$PWD" in */recheck)
  printf '{"base":"%s","candidate":"%s","criteria":[1],"result":"failed"}' "$1" "$2"
  exit 0;;
esac
${passing}`);
  expect(p.run("pause", p.id).code).toBe(0);
  const revision = p.external();
  const resumed = p.run("resume", p.id, p.target);
  expect(resumed.code).toBe(0);
  expect(JSON.parse(resumed.out)).toMatchObject({
    integration: { stage: "merged", revision },
  });
  expect(p.integrate().code).toBe(0);
  expect(p.calls()).not.toContain("PUT ");
  p.signal("required");
  p.signal("failed");
  expect(p.integrate().code).toBe(1);
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    next: "operator-review",
    integration: { stage: "done", ci: { result: "failed" } },
  });
  expect(JSON.parse(p.run("report").out).next).toBe("operator-review");
  const confirm = (sha: string) => p.integrate("--confirm-regression", sha);
  expect(confirm(p.head).code).toBe(1);
  expect(p.calls()).not.toContain("state=open");
  p.signal("interrupt-reopen");
  confirm(revision);
  expect(JSON.parse(p.run("resume", p.id, p.target).out)).toMatchObject({
    integration: {
      stage: "regression",
      revision,
      ci: { result: "failed" },
      regression: [{ result: "regression" }, { result: "unavailable" }],
    },
    next: "suspended",
  });
  const reopened = JSON.parse(p.run("report").out);
  expect(reopened.integration).toEqual({
    historical: true,
    stage: "regression",
    outcome: "regression",
  });
  expect(reopened.failures).toContainEqual({
    operation: "integrate",
    outcome: "regression",
  });
  expect(p.integrate().code).toBe(1);
  expect(p.calls().match(/PATCH .*\/issues\/3 .*state=open/g)).toHaveLength(1);
  expect(p.calls()).not.toMatch(/(POST|PUT|PATCH) .*\/issues\/(?!3\b)/);
  expect(p.git(p.remote, "rev-parse", "develop")).toBe(revision);
}, 60000);

test("a merged PR can lose its run link only for previously verified runs", () => {
  const p = ready(passing, true);
  const revision = p.external();
  p.signal("wrong-pr");
  expect(p.integrate().code).toBe(1);
  renameSync(join(p.home, "wrong-pr"), join(p.home, "detached-run"));
  const root = join(p.home, "recovery");
  const runner = join(root, "tools/loop");
  cpSync(import.meta.dir, runner, {
    recursive: true,
    filter: (path) => !path.endsWith("/node_modules"),
  });
  symlinkSync(
    join(import.meta.dir, "node_modules"),
    join(runner, "node_modules"),
  );
  for (const name of ["AGENTS.md", ".agents"])
    symlinkSync(join(import.meta.dir, "../..", name), join(root, name));
  const engine = join(runner, "hosted.ts");
  appendFileSync(engine, "\n// Reviewed recovery version\n");
  const approved = z
    .string()
    .parse(JSON.parse(p.run("fingerprint", runner).out));
  const finish = (sha: string) =>
    Bun.spawnSync(
      [
        process.execPath,
        "--no-install",
        "mission.ts",
        "integrate",
        p.id,
        p.target,
        "--verify-merged-with",
        import.meta.dir,
        sha,
        approved,
      ],
      { cwd: runner, env: p.env },
    ).exitCode;
  expect(finish(p.head)).toBe(1);
  const reviewed = readFileSync(engine);
  appendFileSync(engine, "// Unapproved edit\n");
  expect(finish(revision)).toBe(1);
  expect(p.posts()).toBe(2);
  writeFileSync(engine, reviewed);
  expect(finish(revision)).toBe(0);
  expect(JSON.parse(p.run("report").out).next).toBe("complete");
  expect(p.calls()).not.toContain("PUT ");
}, 60000);

test("an unknown run without a PR link blocks closure after merge", () => {
  const p = ready(passing, true);
  p.external();
  p.signal("detached-run");
  p.signal("other-run");
  expect(p.integrate().code).toBe(1);
  expect(JSON.parse(p.run("status").out).integration.ci).toMatchObject({
    result: "missing",
    runs: [],
    seen: expect.arrayContaining(["run-180", "run-80"]),
  });
  expect(p.posts()).toBe(2);
}, 60000);

test("a successful hosted merge still requires the operator's unchanged evidence comment", () => {
  const p = ready(passing, true);
  p.signal("interrupt-comment");
  p.signal("detach-after-merge");
  p.approve();
  const file = join(p.home, "reply-4");
  const original = readFileSync(file, "utf8");
  expect(original).toContain("Hosted CI on candidate: passed");
  writeFileSync(file, original.replace("operator", "other"));
  expect(p.integrate().code).toBe(1);
  expect(p.calls()).not.toContain("PATCH ");
  expect(p.posts()).toBe(3);
  writeFileSync(file, original);
  expect(p.integrate().code).toBe(0);
  expect(p.posts()).toBe(3);
  expect(p.calls().match(/PUT .*\/merge/g)).toHaveLength(1);
  const ticket = JSON.parse(readFileSync(p.ticket, "utf8"));
  writeFileSync(
    p.ticket,
    JSON.stringify({ ...ticket, closed_at: "2020-01-01T00:00:00Z" }),
  );
  expect(p.run("resume", p.id, p.target).code).toBe(1);
  expect(p.calls()).not.toContain("state=open");
}, 60000);

test("a retarget on the final gate blocks an otherwise identical base SHA", () => {
  const p = ready();
  p.signal("retarget");
  expect(p.approve().code).toBe(1);
  expect(p.calls().match(/query Integration /g)).toHaveLength(2);
  expect(p.calls()).not.toContain("PUT ");
}, 60000);

test("new failed checks on an external merge cannot disappear on recovery", () => {
  const p = ready();
  p.external();
  p.signal("required");
  p.signal("failed");
  expect(p.integrate().code).toBe(1);
  p.signal("disappeared");
  expect(p.run("resume", p.id, p.target).code).toBe(1);
  expect(p.integrate().code).toBe(1);
  expect(p.posts()).toBe(2);
  expect(p.calls()).not.toContain("PATCH ");
}, 60000);

test("a late check obligation after an interrupted comment blocks closing", () => {
  const p = ready();
  p.external();
  p.signal("interrupt-comment");
  p.integrate();
  p.signal("required");
  expect(p.run("resume", p.id, p.target).code).toBe(1);
  expect(p.integrate().code).toBe(1);
  expect(p.posts()).toBe(3);
  expect(p.calls()).not.toContain("PATCH ");
}, 60000);

test("an ambiguous close by another actor cannot authorize a reopen", () => {
  const p = ready();
  p.external();
  p.signal("foreign-close");
  p.signal("interrupt-close");
  p.integrate();
  expect(p.run("resume", p.id, p.target).code).toBe(1);
  expect(p.integrate().code).toBe(1);
  expect(p.calls()).not.toContain("state=open");
}, 60000);

test("interrupted checkouts charge elapsed time before retry", () => {
  const p = ready();
  const before = JSON.parse(p.run("status").out).elapsedMs;
  p.external();
  p.signal("interrupt-tree");
  p.integrate();
  const resumed = runAt(p, Date.now() + 61_000, "resume", p.id, p.target);
  expect(resumed.exitCode).toBe(0);
  expect(JSON.parse(resumed.stdout.toString()).elapsedMs).toBeGreaterThan(
    before + 60_000,
  );
  expect(p.integrate().code).toBe(1);
  expect(p.posts()).toBe(2);
  expect(JSON.parse(p.run("report").out)).toMatchObject({
    waits: [{ operation: "integrate", outcome: "budget" }],
    failures: [],
  });
}, 60000);

test("an inconsistent stage, missing proof of closure or next action cannot report completion", () => {
  const p = ready();
  p.external();
  expect(p.integrate().code).toBe(0);
  using db = new Database(
    join(
      p.home,
      "Library/Application Support/melian-loop/Antazx/melian/mission.sqlite",
    ),
  );
  const { record } = z
    .object({ record: z.string() })
    .parse(
      db
        .query("SELECT record FROM execution ORDER BY rowid DESC LIMIT 1")
        .get(),
    );
  const checkpoint = z
    .looseObject({ integration: z.looseObject({}) })
    .parse(JSON.parse(record));
  for (const change of [
    { integration: { stage: "done" } },
    { integration: { ...checkpoint.integration, closedAt: undefined } },
    { integration: { ...checkpoint.integration, comment: undefined } },
    { next: "verify-integration" },
  ]) {
    const malformed = JSON.stringify({ ...checkpoint, ...change });
    const proof = new Bun.CryptoHasher("sha256")
      .update(malformed)
      .digest("hex");
    db.run("INSERT INTO execution(record,proof) VALUES (?,?)", [
      malformed,
      proof,
    ]);
    expect(p.run("status").code).toBe(1);
  }
}, 60000);

for (const [effect, stage] of [
  ["merge", "merging"],
  ["close", "closing"],
] as const) {
  test(
    "direct recovery preserves failed CI after interrupted " + effect,
    () => {
      const p = ready();
      p.signal("interrupt-" + effect);
      p.approve();
      p.signal("required");
      p.signal("failed");
      expect(p.run("resume", p.id, p.target).code).toBe(1);
      expect(JSON.parse(p.run("status").out)).toMatchObject({
        integration: { stage, ci: { result: "failed" } },
      });
      if (effect === "close") expect(p.integrate().code).toBe(1);
      p.signal("disappeared");
      expect(p.integrate().code).toBe(1);
      expect(JSON.parse(p.run("status").out)).toMatchObject({
        integration: { stage, ci: { result: "missing" } },
      });
      expect(JSON.parse(p.run("report").out).integration).toMatchObject({
        stage,
        outcome: "unconfirmed",
      });
      expect(p.calls().match(/PUT .*\/merge/g)).toHaveLength(1);
      expect(p.posts()).toBe(effect === "merge" ? 2 : 3);
      expect(p.calls().match(/PATCH .*\/issues\/3 /g) ?? []).toHaveLength(
        effect === "merge" ? 0 : 1,
      );
    },
    60000,
  );
}

test("partial and changed green inventories after closure require operator review", () => {
  const p = ready();
  p.external();
  expect(p.integrate().code).toBe(0);
  p.signal("required");
  p.signal("passed");
  expect(p.integrate().code).toBe(1);
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    next: "operator-review",
    integration: { stage: "done", ci: { result: "passed" } },
  });
  p.signal("new-rule");
  p.signal("rules-outage");
  expect(p.run("resume", p.id, p.target).code).toBe(1);
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    next: "operator-review",
    integration: { stage: "done", ci: { result: "unverified" } },
  });
  expect(p.calls()).not.toContain("state=open");
}, 60000);

test("archiving a verified mission retires its worktrees and local branch", () => {
  const p = ready();
  const branch = p.git(p.tree, "branch", "--show-current").trim();
  expect(branch).not.toBe("");
  p.approve();
  const archived = p.run("archive", p.id, p.target);
  expect(archived.code).toBe(0);
  expect(JSON.parse(archived.out)).toMatchObject({
    state: "archived",
    retirement: {
      state: "removed",
      resources: [
        { name: "candidate", state: "removed" },
        { name: "integrated", state: "removed" },
        { name: "recheck", state: "absent" },
        { name: "branch", state: "removed" },
      ],
    },
  });
  const registered = p.git(p.target, "worktree", "list", "--porcelain");
  expect(registered).not.toContain(`worktree ${p.tree}\n`);
  expect(registered).not.toContain(
    `worktree ${join(p.tree, "..", "integrated")}\n`,
  );
  expect(p.git(p.target, "branch", "--list", branch).trim()).toBe("");
  p.git(p.target, "branch", branch, p.head);
  const repeated = p.run("archive", p.id, p.target);
  expect(repeated.code).toBe(0);
  expect(JSON.parse(repeated.out)).toEqual(JSON.parse(archived.out));
  expect(p.git(p.target, "rev-parse", branch)).toBe(p.head);
}, 60000);

test("resuming interrupted retirement preserves a replacement branch at the same commit", () => {
  const p = ready();
  const branch = p.git(p.tree, "branch", "--show-current").trim();
  const head = p.git(p.tree, "rev-parse", "HEAD").trim();
  p.approve();
  p.signal("interrupt-retirement");
  p.run("archive", p.id, p.target);
  expect(p.git(p.target, "worktree", "list", "--porcelain")).not.toContain(
    `worktree ${p.tree}\n`,
  );
  renameSync(join(p.home, "interrupt-retirement"), join(p.home, "interrupted"));
  p.git(p.target, "branch", "-m", branch, "saved-mission");
  p.git(p.target, "branch", branch, head);
  const resumed = p.run("archive", p.id, p.target);
  expect(resumed.code).toBe(0);
  expect(JSON.parse(resumed.out)).toMatchObject({
    state: "archived",
    retirement: {
      state: "retained",
      reason: "verify-ownership-and-local-work",
    },
  });
  expect(p.git(p.target, "branch", "--list", branch).trim()).toBe(branch);
  expect(p.git(p.target, "rev-parse", "saved-mission").trim()).toBe(head);
}, 60000);

test("retirement does not retry a refused removal after the refusal disappears", () => {
  const p = ready();
  const branch = p.git(p.tree, "branch", "--show-current");
  p.approve();
  p.signal("refuse-retirement");
  const refused = p.run("archive", p.id, p.target);
  expect(refused.code).toBe(0);
  expect(JSON.parse(refused.out)).toMatchObject({
    state: "archived",
    retirement: { state: "retained", reason: "git-refused" },
  });
  renameSync(join(p.home, "refuse-retirement"), join(p.home, "refused"));
  const repeated = p.run("archive", p.id, p.target);
  expect(JSON.parse(repeated.out)).toMatchObject({
    retirement: { state: "retained", reason: "previous-refusal" },
  });
  expect(p.git(p.tree, "branch", "--show-current")).toBe(branch);
  expect(p.git(p.target, "rev-parse", branch)).toBe(p.head);
}, 60000);

test("retirement resumes after removal without touching a detached peer", () => {
  const p = ready();
  const peer = join(p.home, "peer");
  const branch = p.git(p.tree, "branch", "--show-current");
  p.approve();
  p.git(p.target, "worktree", "add", "--detach", peer, p.head);
  const writes = p.calls().match(/ (POST|PATCH|PUT) /g) ?? [];
  p.git(
    p.remote,
    "-c",
    "user.name=Other",
    "-c",
    "user.email=other@ci.example",
    "commit",
    "--allow-empty",
    "-m",
    "followup",
  );
  writeFileSync(
    join(p.home, "branch"),
    JSON.stringify({
      name: "develop",
      commit: { sha: p.git(p.remote, "rev-parse", "develop") },
    }),
  );
  p.signal("interrupt-retirement");
  p.run("archive", p.id, p.target);
  expect(p.git(p.target, "worktree", "list", "--porcelain")).not.toContain(
    `worktree ${p.tree}\n`,
  );
  renameSync(join(p.home, "interrupt-retirement"), join(p.home, "interrupted"));
  const resumed = p.run("archive", p.id, p.target);
  expect(resumed.code).toBe(0);
  expect(JSON.parse(resumed.out)).toMatchObject({
    state: "archived",
    retirement: { state: "removed", reason: "complete" },
  });
  expect(p.git(peer, "rev-parse", "HEAD")).toBe(p.head);
  expect(p.calls().match(/ (POST|PATCH|PUT) /g) ?? []).toEqual(writes);
  expect(p.git(p.target, "branch", "--list", branch)).toBe("");
}, 60000);

test("archive without a retirement grant leaves the exact checkout usable", () => {
  const p = ready(passing, false, false);
  p.approve();
  const archived = p.run("archive", p.id, p.target);
  expect(archived.code).toBe(0);
  expect(JSON.parse(archived.out)).toMatchObject({
    state: "archived",
    retirement: { state: "retained", reason: "permission-required" },
  });
  expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(p.head);
}, 60000);

test("a missing target and unavailable origin defer cleanup, then ignored dependency lookalikes block it", () => {
  const p = ready();
  p.approve();
  const archived = p.run("archive", p.id);
  expect(archived.code).toBe(0);
  expect(JSON.parse(archived.out)).toMatchObject({
    retirement: { state: "pending", reason: "target-required" },
  });
  p.signal("fail-fetch");
  const offline = p.run("archive", p.id, p.target);
  expect(JSON.parse(offline.out)).toMatchObject({
    retirement: { state: "pending", reason: "verify-remote-integration" },
  });
  expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(p.head);
  renameSync(join(p.home, "fail-fetch"), join(p.home, "fetch-restored"));
  const dependency = join(p.tree, "node_modules", "synthetic");
  mkdirSync(dependency, { recursive: true });
  const sentinel = join(dependency, "index.js");
  writeFileSync(sentinel, "locally edited");
  appendFileSync(
    join(p.target, ".git", "info", "exclude"),
    "\nnode_modules/\n",
  );
  expect(p.git(p.tree, "status", "--porcelain")).toBe("");
  const retained = p.run("archive", p.id, p.target);
  expect(JSON.parse(retained.out)).toMatchObject({
    retirement: {
      state: "retained",
      reason: "verify-ownership-and-local-work",
    },
  });
  expect(readFileSync(sentinel, "utf8")).toBe("locally edited");
  expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(p.head);
}, 60000);

test("a Git operation in the primary checkout preserves every mission resource", () => {
  const p = ready();
  p.approve();
  const lock = join(p.target, ".git", "index.lock");
  writeFileSync(lock, "busy");
  const archived = p.run("archive", p.id, p.target);
  expect(archived.code).toBe(0);
  expect(JSON.parse(archived.out)).toMatchObject({
    retirement: {
      state: "retained",
      reason: "verify-ownership-and-local-work",
    },
  });
  expect(readFileSync(lock, "utf8")).toBe("busy");
  expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(p.head);
  expect(
    p.git(join(p.tree, "..", "integrated"), "rev-parse", "--show-toplevel"),
  ).toBe(join(p.tree, "..", "integrated"));
}, 60000);

test("a protected branch remains retained when its rule later disappears", () => {
  const p = ready();
  const branch = p.git(p.tree, "branch", "--show-current");
  p.approve();
  p.signal("protected");
  const denied = p.run("archive", p.id, p.target);
  expect(denied.code).toBe(0);
  expect(JSON.parse(denied.out)).toMatchObject({
    state: "archived",
    retirement: { state: "retained", reason: "verify-branch-protection" },
  });
  renameSync(join(p.home, "protected"), join(p.home, "unprotected"));
  const repeated = p.run("archive", p.id, p.target);
  expect(JSON.parse(repeated.out)).toMatchObject({
    retirement: { state: "retained", reason: "previous-refusal" },
  });
  expect(p.git(p.tree, "branch", "--show-current")).toBe(branch);
  expect(p.git(p.target, "rev-parse", branch)).toBe(p.head);
}, 60000);

test("a same-revision replacement checkout never inherits the creation receipt", () => {
  const p = ready();
  const branch = p.git(p.tree, "branch", "--show-current");
  p.approve();
  p.git(p.target, "worktree", "remove", "--", p.tree);
  p.git(p.target, "worktree", "add", p.tree, branch);
  const archived = p.run("archive", p.id, p.target);
  expect(archived.code).toBe(0);
  expect(JSON.parse(archived.out)).toMatchObject({
    retirement: {
      state: "retained",
      reason: "verify-ownership-and-local-work",
    },
  });
  expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(p.head);
}, 60000);

test("hidden edits in a detached checkout preserve the whole mission", () => {
  const p = ready();
  p.approve();
  const integrated = join(p.tree, "..", "integrated");
  p.git(integrated, "update-index", "--assume-unchanged", "base");
  writeFileSync(join(integrated, "base"), "locally edited");
  expect(p.git(integrated, "status", "--porcelain")).toBe("");
  const archived = p.run("archive", p.id, p.target);
  expect(archived.code).toBe(0);
  expect(JSON.parse(archived.out)).toMatchObject({
    retirement: {
      state: "retained",
      reason: "verify-ownership-and-local-work",
    },
  });
  expect(readFileSync(join(integrated, "base"), "utf8")).toBe("locally edited");
  expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(p.head);
}, 60000);

for (const interruption of ["interrupt-before-branch", "interrupt-branch"]) {
  test(`archive reconciles ${interruption} without replaying publication`, () => {
    const p = ready();
    const branch = p.git(p.tree, "branch", "--show-current");
    p.approve();
    const writes = p.calls().match(/ (POST|PATCH|PUT) /g) ?? [];
    p.signal(interruption);
    const stopped = p.run("archive", p.id, p.target);
    expect(stopped.code).not.toBe(0);
    const registrations = p.git(p.target, "worktree", "list", "--porcelain");
    expect(registrations).not.toContain(`worktree ${p.tree}\n`);
    expect(registrations).not.toContain(
      `worktree ${join(p.tree, "..", "integrated")}\n`,
    );
    expect(p.git(p.target, "branch", "--list", branch)).toBe(
      interruption === "interrupt-before-branch" ? branch : "",
    );
    renameSync(join(p.home, interruption), join(p.home, "interrupted"));
    const resumed = p.run("archive", p.id, p.target);
    expect(resumed.code).toBe(0);
    expect(JSON.parse(resumed.out)).toMatchObject({
      state: "archived",
      retirement: { state: "removed", reason: "complete" },
    });
    expect(p.git(p.target, "branch", "--list", branch)).toBe("");
    expect(p.calls().match(/ (POST|PATCH|PUT) /g) ?? []).toEqual(writes);
  }, 60000);
}

test("an unavailable archived backup defers retirement without losing completion", () => {
  const p = ready();
  p.approve();
  expect(p.run("archive", p.id).code).toBe(0);
  const folder = join(p.state, "completed-" + p.id);
  const backup = join(folder, "recovery.sqlite");
  const saved = join(folder, "saved.sqlite");
  renameSync(backup, saved);
  const deferred = p.run("archive", p.id, p.target);
  expect(deferred.code).toBe(0);
  expect(JSON.parse(deferred.out)).toMatchObject({
    state: "archived",
    retirement: { state: "pending", reason: "verify-control-and-archive" },
  });
  expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(p.head);
  renameSync(saved, backup);
  const resumed = p.run("archive", p.id, p.target);
  expect(JSON.parse(resumed.out)).toMatchObject({
    state: "archived",
    retirement: { state: "removed", reason: "complete" },
  });
}, 60000);

test("retirement preserves a clean mission branch with a new unpublished tip", () => {
  const p = ready();
  p.approve();
  p.git(
    p.tree,
    "-c",
    "user.name=Local",
    "-c",
    "user.email=local@ci.example",
    "commit",
    "--allow-empty",
    "-m",
    "unpublished",
  );
  const changed = p.git(p.tree, "rev-parse", "HEAD");
  expect(changed).not.toBe(p.head);
  const archived = p.run("archive", p.id, p.target);
  expect(JSON.parse(archived.out)).toMatchObject({
    retirement: {
      state: "retained",
      reason: "verify-ownership-and-local-work",
    },
  });
  expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(changed);
}, 60000);

test("a locked mission checkout keeps staged and untracked work", () => {
  const p = ready();
  p.approve();
  p.git(p.target, "worktree", "lock", p.tree);
  writeFileSync(join(p.tree, "base"), "staged edit");
  p.git(p.tree, "add", "--", "base");
  writeFileSync(join(p.tree, "local.txt"), "untracked edit");
  const archived = p.run("archive", p.id, p.target);
  expect(JSON.parse(archived.out)).toMatchObject({
    retirement: {
      state: "retained",
      reason: "verify-ownership-and-local-work",
    },
  });
  expect(p.git(p.tree, "show", ":base")).toBe("staged edit");
  expect(readFileSync(join(p.tree, "local.txt"), "utf8")).toBe(
    "untracked edit",
  );
  expect(p.git(p.target, "worktree", "list", "--porcelain")).toContain(
    "locked",
  );
}, 60000);

test("retirement rechecks the candidate after inspecting the detached checkout", () => {
  const p = ready();
  p.approve();
  appendFileSync(join(p.target, ".git", "info", "exclude"), "\nlate.local\n");
  writeFileSync(join(p.home, "late-ignored"), `${p.tree}\n`);
  const archived = p.run("archive", p.id, p.target);
  expect(archived.code).toBe(0);
  expect(readFileSync(join(p.tree, "late.local"), "utf8")).toBe(
    "pending local work",
  );
  expect(JSON.parse(archived.out)).toMatchObject({
    state: "archived",
    retirement: {
      state: "retained",
      reason: "verify-ownership-and-local-work",
    },
  });
  expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(p.head);
}, 60000);

test("pending archive reports preserve confirmed removals and leave unresolved intent pending", () => {
  const p = ready();
  p.approve();
  p.signal("interrupt-before-branch");
  expect(p.run("archive", p.id, p.target).code).not.toBe(0);
  const resources = [
    { name: "candidate", state: "removed" },
    { name: "integrated", state: "pending" },
    { name: "recheck", state: "absent" },
    { name: "branch", state: "pending" },
  ];
  const pending = p.run("archive", p.id);
  expect(pending.code).toBe(0);
  expect(JSON.parse(pending.out)).toMatchObject({
    state: "archived",
    retirement: { state: "pending", reason: "target-required", resources },
  });
  const folder = join(p.state, "completed-" + p.id);
  const backup = join(folder, "recovery.sqlite");
  const saved = join(folder, "saved.sqlite");
  renameSync(backup, saved);
  const unavailable = p.run("archive", p.id, p.target);
  expect(unavailable.code).toBe(0);
  expect(JSON.parse(unavailable.out)).toMatchObject({
    state: "archived",
    retirement: {
      state: "pending",
      reason: "verify-control-and-archive",
      resources,
    },
  });
  renameSync(saved, backup);
  renameSync(
    join(p.home, "interrupt-before-branch"),
    join(p.home, "interrupted"),
  );
  expect(JSON.parse(p.run("archive", p.id, p.target).out)).toMatchObject({
    retirement: { state: "removed", reason: "complete" },
  });
}, 60000);

for (const resource of ["candidate", "integrated", "recheck", "branch"]) {
  test(`interruption immediately before removing ${resource} preserves unresolved work`, () => {
    const p = ready();
    const branch = p.git(p.tree, "branch", "--show-current");
    p.approve();
    if (resource === "recheck") {
      const revision = p.git(p.remote, "rev-parse", "develop");
      expect(p.integrate("--confirm-regression", revision).code).toBe(1);
      expect(p.git(join(p.tree, "..", "recheck"), "rev-parse", "HEAD")).toBe(
        revision,
      );
    }
    const writes = p.calls().match(/ (POST|PATCH|PUT) /g) ?? [];
    const signal = `before-remove-${resource}`;
    p.signal(signal);
    expect(p.run("archive", p.id, p.target).code).not.toBe(0);
    renameSync(join(p.home, signal), join(p.home, "interrupted"));
    const resumed = p.run("archive", p.id, p.target);
    expect(resumed.code).toBe(0);
    expect(JSON.parse(resumed.out)).toMatchObject({
      retirement: { state: "retained", reason: "verify-ownership" },
    });
    if (resource !== "branch") {
      const root =
        resource === "candidate" ? p.tree : join(p.tree, "..", resource);
      expect(p.git(root, "rev-parse", "--show-toplevel")).toBe(root);
    }
    expect(p.git(p.target, "rev-parse", branch)).toBe(p.head);
    expect(p.calls().match(/ (POST|PATCH|PUT) /g) ?? []).toEqual(writes);
  }, 60000);
}

test("interruption immediately after removing recheck resumes at the local branch", () => {
  const p = ready();
  const branch = p.git(p.tree, "branch", "--show-current");
  p.approve();
  const revision = p.git(p.remote, "rev-parse", "develop");
  expect(p.integrate("--confirm-regression", revision).code).toBe(1);
  const recheck = join(p.tree, "..", "recheck");
  expect(p.git(recheck, "rev-parse", "HEAD")).toBe(revision);
  const writes = p.calls().match(/ (POST|PATCH|PUT) /g) ?? [];
  p.signal("after-remove-recheck");
  expect(p.run("archive", p.id, p.target).code).not.toBe(0);
  expect(p.git(p.target, "worktree", "list", "--porcelain")).not.toContain(
    `worktree ${recheck}\n`,
  );
  expect(p.git(p.target, "rev-parse", branch)).toBe(p.head);
  renameSync(join(p.home, "after-remove-recheck"), join(p.home, "interrupted"));
  const resumed = p.run("archive", p.id, p.target);
  expect(resumed.code).toBe(0);
  expect(JSON.parse(resumed.out)).toMatchObject({
    retirement: { state: "removed", reason: "complete" },
  });
  expect(p.git(p.target, "branch", "--list", branch)).toBe("");
  expect(p.calls().match(/ (POST|PATCH|PUT) /g) ?? []).toEqual(writes);
}, 60000);

test("offline retirement verifies closure, inventory and interruption decisions", () => {
  const scratch = mkdtempSync(join(realpathSync(tmpdir()), "inventory-"));
  try {
    const closedAt = "2026-01-01T00:00:00Z";
    const issue = {
      number: 92,
      repository_url: `https://api.github.com/repos/${project.repository}`,
      state: "closed",
      state_reason: "completed",
      closed_at: closedAt,
      closed_by: { login: "operator" },
    };
    function check(value: unknown) {
      verifyClosure(value, 92, "operator", closedAt);
    }
    check(issue);
    for (const change of [
      { number: 93 },
      { repository_url: "https://example.invalid" },
      { state: "open" },
      { state_reason: "not_planned" },
      { pull_request: {} },
      { closed_by: { login: "other" } },
      { closed_at: "changed" },
    ])
      assert.throws(() => check({ ...issue, ...change }));

    assert.equal(reconcileRemoval(false, true, false), "pending");
    assert.equal(reconcileRemoval(false, false, true), "absent");
    assert.throws(() => reconcileRemoval(false, false, false));
    assert.throws(() => reconcileRemoval(true, true, false));
    assert.throws(() => reconcileRemoval(true, true, true));
    assert.equal(reconcileRemoval(true, false, false), "removed");
    assert.equal(reconcileRemoval(true, false, true), "removed");

    const root = join(scratch, "checkout");
    mkdirSync(join(root, "vendor"), { recursive: true });
    const file = join(root, "vendor", "dependency.js");
    writeFileSync(file, "reviewed");
    const tracked = "vendor/dependency.js\0";
    const inspect = (flag: string) =>
      verifyInventory(root, tracked, `${flag} ${tracked}`);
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
    const linked = join(scratch, "linked");
    mkdirSync(linked);
    symlinkSync(file, join(linked, "dependency.js"));
    assert.throws(() =>
      verifyInventory(linked, "dependency.js\0", "H dependency.js\0"),
    );
  } finally {
    rmSync(scratch, { recursive: true });
  }
});

test("offline retirement projects confirmed journal results and rejects ambiguous evidence", () => {
  const folder = mkdtempSync(join(realpathSync(tmpdir()), "journal-"));
  try {
    const id = "synthetic";
    const mark = (name: string) =>
      writeFileSync(join(folder, name), id, { mode: 0o600 });
    mark("candidate.removing");
    mark("candidate.removed");
    mark("integrated.removing");
    mark("recheck.absent");
    const pending = retirementReport(folder, id, {
      state: "pending",
      reason: "target-required",
    });
    expect(pending.resources).toEqual([
      { name: "candidate", state: "removed" },
      { name: "integrated", state: "pending" },
      { name: "recheck", state: "absent" },
      { name: "branch", state: "pending" },
    ]);
    expect(
      retirementReport(folder, id, { state: "removed", reason: "complete" })
        .state,
    ).toBe("pending");
    mark("integrated.removed");
    mark("branch.removing");
    mark("branch.removed");
    const complete = retirementReport(folder, id, {
      state: "removed",
      reason: "complete",
    });
    expect(complete.state).toBe("removed");
    expect(complete.resources.map((item) => item.state)).toEqual([
      "removed",
      "removed",
      "absent",
      "removed",
    ]);
    writeFileSync(join(folder, "candidate.removed"), "different mission");
    const invalid = retirementReport(folder, id, {
      state: "removed",
      reason: "complete",
    });
    expect(invalid.state).toBe("pending");
    expect(invalid.resources.every((item) => item.state === "pending")).toBe(
      true,
    );
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test("offline retirement checks the archive command returns the retirement decision", () => {
  const source = ts.createSourceFile(
    "mission.ts",
    readFileSync(join(import.meta.dir, "mission.ts"), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  function body(name: string) {
    for (const node of source.statements)
      if (
        ts.isFunctionDeclaration(node) &&
        node.name?.text === name &&
        node.body
      )
        return node.body;
    throw Error(`Missing ${name}`);
  }
  function calls(name: string, callee: string) {
    const found: ts.CallExpression[] = [];
    function visit(node: ts.Node) {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === callee
      )
        found.push(node);
      ts.forEachChild(node, visit);
    }
    visit(body(name));
    return found;
  }
  expect(calls("main", "archive").length).toBeGreaterThan(0);
  expect(calls("main", "archived").length).toBeGreaterThan(0);
  expect(
    calls("archive", "archived").some((call) =>
      ts.isReturnStatement(call.parent),
    ),
  ).toBe(true);
  const returned = calls("archived", "retire").some((call) => {
    const field = call.parent;
    return (
      ts.isPropertyAssignment(field) &&
      field.name.getText(source) === "retirement" &&
      ts.isObjectLiteralExpression(field.parent) &&
      ts.isReturnStatement(field.parent.parent)
    );
  });
  expect(returned).toBe(true);
  expect(calls("archived", "retirementReport").length).toBeGreaterThanOrEqual(
    3,
  );
});
