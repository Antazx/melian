import { afterEach, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { manifest, evidence } from "./manifest";

const fixtures: string[] = [];
afterEach(() => {
  for (const cwd of fixtures.splice(0)) rmSync(cwd, { recursive: true });
});

function project() {
  const cwd = mkdtempSync(join(tmpdir(), "melian-full-"));
  fixtures.push(cwd);
  const file = (path: string) => join(cwd, path);
  const run = (...args: string[]) =>
    Bun.spawnSync(args, {
      cwd,
      env: { HOME: cwd, TMPDIR: cwd + "/tmp", PATH: "/usr/bin:/bin" },
    });
  mkdirSync(file("tools/ci"), { recursive: true });
  mkdirSync(file("tools/loop"), { recursive: true });
  for (const path of [
    "package.json",
    "tools/ci/full.ts",
    "tools/ci/manifest.ts",
    "tools/ci/commands.ts",
  ])
    copyFileSync(path, file(path));
  mkdirSync(file("tmp"));
  mkdirSync(file("node_modules"));
  for (const dependency of ["@oven", "zod"])
    symlinkSync(
      resolve("node_modules", dependency),
      file("node_modules/" + dependency),
    );
  writeFileSync(file(".gitignore"), "node_modules/\ntmp/\n");
  writeFileSync(
    file("tools/ci/full.test.ts"),
    `import { expect, test } from "bun:test";
test("synthetic", () => expect(Bun.file(process.env.MELIAN_MANIFEST).size).toBeGreaterThan(0));`,
  );
  for (const name of [
    "tools/ci/fast.test.ts",
    "tools/bootstrap.test.ts",
    "tools/ci/offline.test.ts",
    "tools/ci/supply-chain.test.ts",
  ])
    writeFileSync(file(name), "// separate required suite\n");
  expect(run("git", "init", "-q").exitCode).toBe(0);
  expect(run("git", "add", ".").exitCode).toBe(0);
  expect(
    run(
      "git",
      "-c",
      "user.name=CI",
      "-c",
      "user.email=ci@melian.example",
      "commit",
      "-qm",
      "fixture",
    ).exitCode,
  ).toBe(0);

  function check() {
    const result = run(process.execPath, "--no-install", "run", "check:full");
    const directory = result.stdout.toString().match(/^Evidence: (.+)$/m)?.[1];
    if (!directory) throw Error("missing evidence directory");
    const raw = (name: string) => readFileSync(join(directory, name), "utf8");
    const report = (job: string) =>
      evidence.parse(JSON.parse(raw(job + ".json")));
    const plan = manifest.parse(JSON.parse(raw("manifest.json")));
    return { result, plan, report, raw };
  }
  return {
    file,
    run,
    check,
    head: run("git", "rev-parse", "HEAD").stdout.toString().trim(),
  };
}

test("check:full declares the candidate, tests and absent products before execution", () => {
  const { check, head } = project();
  const { result, plan, report, raw } = check();
  expect(plan.version).toBe(1);
  expect(plan.candidate.head).toBe(head);
  expect(plan.obligations).toContainEqual({
    job: "tests",
    suite: "root",
    shard: 1,
    files: [
      "tools/bootstrap.test.ts",
      "tools/ci/fast.test.ts",
      "tools/ci/full.test.ts",
      "tools/ci/offline.test.ts",
      "tools/ci/supply-chain.test.ts",
    ],
    artifact: "tests.json",
    required: true,
    reason: "full",
  });
  expect(plan.obligations).toContainEqual({
    job: "local-filter",
    suite: null,
    shard: null,
    files: [],
    artifact: "local-filter.json",
    required: false,
    reason: "never-introduced",
  });
  for (const job of plan.obligations) {
    expect(report(job.job)).toMatchObject({
      version: 1,
      candidate: plan.candidate,
      plan: Bun.SHA256.hash(raw("manifest.json"), "hex"),
      job: job.job,
      suite: job.suite,
      shard: job.shard,
    });
  }
  expect(report("tests")).toMatchObject({
    outcome: "passed",
    counts: { passed: 1, failed: 0, skipped: 0 },
  });
  expect(report("local-filter")).toMatchObject({
    outcome: "intentionally_skipped",
    reason: "never-introduced",
  });
  expect(report("loop-tests")).toMatchObject({
    outcome: "failed",
    reason: "required-capability-missing",
  });
  expect(report("lint")).toMatchObject({
    outcome: "infrastructure_failure",
    reason: "missing-runtime",
  });
  expect(result.exitCode).toBe(1);
});

test("a failing test changes the candidate and cannot leak its output into evidence", () => {
  const { check, file } = project();
  const first = check();
  writeFileSync(
    file("added.test.ts"),
    'import {test} from "bun:test";test("PRIVATE",()=>{throw Error("PRIVATE")});',
  );
  const { result, plan, report, raw } = check();
  expect(plan.candidate.head).toBe(first.plan.candidate.head);
  expect(plan.candidate.files).not.toBe(first.plan.candidate.files);
  expect(report("tests")).toMatchObject({
    outcome: "failed",
    reason: "nonzero-exit",
    counts: { passed: 1, failed: 1, skipped: 0 },
  });
  expect(result.exitCode).toBe(1);
  expect(
    result.stdout.toString() + result.stderr.toString() + raw("tests.json"),
  ).not.toContain("PRIVATE");
});

test("removing a required test file blocks the suite even when other tests still pass", () => {
  const { check, file } = project();
  rmSync(file("tools/ci/fast.test.ts"));
  const { report } = check();
  expect(report("tests")).toMatchObject({
    outcome: "failed",
    reason: "required-capability-missing",
  });
});

test("versioned evidence rejects malformed fields and distinguishes each outcome", () => {
  const valid = project().check().report("tests");
  for (const patch of [
    { version: 2 },
    { extra: true },
    { durationMs: -1 },
    { counts: { passed: 0, failed: -1, skipped: 0 } },
    { plan: "invalid" },
    { outcome: "unknown" },
    { reason: "retry-passed" },
  ])
    expect(evidence.safeParse({ ...valid, ...patch }).success).toBe(false);
  for (const [outcome, reason] of [
    ["passed", "completed"],
    ["failed", "nonzero-exit"],
    ["cached", "cache-hit"],
    ["not_affected", "outside-scope"],
    ["intentionally_skipped", "never-introduced"],
    ["flaky", "retry-passed"],
    ["infrastructure_failure", "interrupted"],
  ])
    expect(evidence.safeParse({ ...valid, outcome, reason }).success).toBe(
      true,
    );
});

test("check:full rejects unexpected arguments without echoing input or running a plan", () => {
  const { run } = project();
  const result = run(
    process.execPath,
    "--no-install",
    "./tools/ci/full.ts",
    "PRIVATE",
  );
  expect(result.exitCode).toBe(2);
  expect(result.stdout.toString()).not.toContain("Evidence:");
  expect(result.stderr.toString()).not.toContain("PRIVATE");
});
