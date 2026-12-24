import { afterAll, afterEach, expect, test } from "bun:test";
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  existsSync,
  readdirSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { probe } from "./coverage-probe";
import { measurement } from "./metrics";
import { parseJUnit } from "./junit";
import {
  registry,
  evidenceFor,
  fullPlan,
  belowTarget,
  safetyCases,
} from "./manifest";
const { manifest, localPlan } = registry(false);
const evidence = evidenceFor(localPlan);
import { checkedShardCoverage, rootShards } from "./shards-fixture";

test("LCOV control exercises only the true branch", () => {
  expect(probe(true)).toBe(1);
});

const rootTests = [
  "tools/bootstrap.test.ts",
  "tools/ci/benchmark.test.ts",
  "tools/ci/doctor.test.ts",
  "tools/ci/fast.test.ts",
  "tools/ci/offline.test.ts",
  "tools/ci/full.test.ts",
  "tools/ci/hooks.test.ts",
  "tools/ci/hosted.test.ts",
  "tools/ci/impact.test.ts",
  "tools/ci/gate.test.ts",
  "tools/ci/promotion.test.ts",
  "tools/ci/release.test.ts",
  "tools/ci/report.test.ts",
  "tools/ci/supply-chain.test.ts",
  "tools/ci/weekly.test.ts",
];
const hookTests = ["tools/ci/hooks.integration.ts"];

const fixtures: string[] = [];
afterEach(() => {
  for (const cwd of fixtures.splice(0)) rmSync(cwd, { recursive: true });
});

function project(
  cacheArgs: string[] = [],
  settings: Record<string, string> = {},
  cleanup = fixtures,
) {
  const cwd = mkdtempSync(join(tmpdir(), "melian-full-"));
  cleanup.push(cwd);
  const file = (path: string) => join(cwd, path);
  const run = (...args: string[]) =>
    Bun.spawnSync(args, {
      cwd,
      env: {
        HOME: cwd,
        TMPDIR: cwd + "/tmp",
        PATH: "/usr/bin:/bin",
        GH_TOKEN: "synthetic-secret",
        ...settings,
      },
    });
  mkdirSync(file("tools/ci"), { recursive: true });
  mkdirSync(file("tools/loop"), { recursive: true });
  for (const path of [
    "package.json",
    "tools/ci/full.ts",
    "tools/loop/delivery.ts",
    "tools/ci/doctor.ts",
    "tools/ci/doctor-history.ts",
    "tools/ci/doctor.json",
    "tools/ci/scheduler.ts",
    "tools/ci/static-cache.ts",
    "tools/ci/gate.ts",
    "tools/ci/report.ts",
    "tools/ci/manifest.ts",
    "tools/ci/coverage.ts",
    "tools/ci/coverage-probe.ts",
    "tools/ci/coverage-preload.ts",
    "tools/ci/metrics.ts",
    "tools/ci/junit.ts",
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
  for (const name of [...rootTests, ...hookTests])
    writeFileSync(
      file(name),
      'import {test} from "bun:test";test("fixture",()=>{});',
    );
  writeFileSync(
    file("tools/ci/full.test.ts"),
    `import { expect, test } from "bun:test";
import {probe} from "./coverage-probe";
test("synthetic", () => { expect(probe(true)).toBe(1); expect(Bun.file(process.env.MELIAN_MANIFEST).size).toBeGreaterThan(0); });`,
  );

  writeFileSync(
    file("tools/ci/gate.test.ts"),
    'import {test,expect} from "bun:test";test("ci-forced-false-negative",()=>expect(Bun.file(process.env.MELIAN_MANIFEST).size).toBeGreaterThan(0));',
  );
  expect(run("git", "init", "-q").exitCode).toBe(0);
  function commit() {
    expect(run("git", "add", ".").success).toBe(true);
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
      ).success,
    ).toBe(true);
    return run("git", "rev-parse", "HEAD").stdout.toString().trim();
  }
  const head = commit();

  function execute() {
    const result = run(
      process.execPath,
      "--no-install",
      "run",
      "check:full",
      ...cacheArgs,
    );
    const directory = result.stdout.toString().match(/^Evidence: (.+)$/m)?.[1];
    if (!directory) throw Error("missing evidence directory");
    const raw = (name: string) => readFileSync(join(directory, name), "utf8");
    const report = (job: string) =>
      evidence.parse(JSON.parse(raw(job + ".json")));
    return { result, report, raw, directory };
  }
  function check() {
    const execution = execute();
    const plan = manifest.parse(JSON.parse(execution.raw("manifest.json")));
    return { ...execution, plan };
  }
  return {
    file,
    run,
    check,
    execute,
    head,
    commit,
  };
}

// Only readers share this failed run. Mutating tests own separate projects.
const shared: string[] = [];
afterAll(() => {
  for (const cwd of shared) rmSync(cwd, { recursive: true });
});
function baseline() {
  const { check, head } = project([], {}, shared);
  return { ...check(), head };
}
let snapshot: ReturnType<typeof baseline> | undefined;
function readBaseline() {
  return (snapshot ??= baseline());
}

test("check:full declares the candidate, tests and absent products before execution", () => {
  const { head, result, plan, report, raw } = readBaseline();
  expect(plan.version).toBe(1);
  expect(plan.coverageTargets).toEqual({
    changedLines: 90,
    changedBranches: 85,
    criticalLines: 95,
  });
  expect(plan.candidate.coverageBase).toBeNull();
  expect(report("tests").coverage?.changedLines).toBe("unavailable-no-base");
  expect(plan.candidate.head).toBe(head);
  expect(plan.obligations).toContainEqual({
    job: "tests",
    suite: "root",
    shard: 1,
    files: rootTests,
    safety: ["ci-forced-false-negative"],
    artifact: "tests.json",
    required: true,
    reason: "full",
  });
  expect(plan.obligations).toContainEqual({
    job: "hooks-tests",
    suite: "hooks",
    shard: 1,
    files: hookTests,
    safety: [],
    artifact: "hooks-tests.json",
    required: true,
    reason: "full",
  });
  expect(plan.obligations).toContainEqual({
    job: "local-filter",
    suite: null,
    shard: null,
    files: [],
    safety: [],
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
    counts: { passed: rootTests.length, failed: 0, skipped: 0 },
  });
  expect(report("hooks-tests")).toMatchObject({
    outcome: "passed",
    counts: { passed: hookTests.length, failed: 0, skipped: 0 },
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
    counts: {
      passed: rootTests.length,
      failed: 1,
      skipped: 0,
      additional: { passed: 0, failed: 1, skipped: 0 },
    },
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

test("missing hook integration blocks the full run independently of root tests", () => {
  const { check, file } = project();
  rmSync(file("tools/ci/hooks.integration.ts"));
  const { report } = check();
  expect(report("tests").outcome).toBe("passed");
  expect(report("hooks-tests")).toMatchObject({
    outcome: "failed",
    reason: "required-capability-missing",
  });
});

test("versioned evidence rejects malformed fields and distinguishes each outcome", () => {
  const { plan, report } = readBaseline();
  const valid = report("tests");
  const jobs = plan.obligations.map((item) =>
    item.job === "tests" ? { ...item, required: false, files: [] } : item,
  );
  expect(manifest.safeParse({ ...plan, obligations: jobs }).success).toBe(
    false,
  );
  for (const patch of [
    { version: 2 },
    { safety: [] },
    { counts: { ...valid.counts, failed: 1 } },
    { counts: { ...valid.counts, passed: 0 } },
    { counts: { ...valid.counts, passed: rootTests.length + 1 } },
    { counts: { ...valid.counts, byFile: [] } },
    { counts: null },
    { suite: "loop" },
    { outcome: "intentionally_skipped", reason: "never-introduced" },
    { extra: true },
    { durationMs: -1 },
    { queueMs: -1 },
    { counts: { passed: 0, failed: -1, skipped: 0 } },
    { plan: "invalid" },
    { outcome: "unknown" },
    { reason: "retry-passed" },
  ])
    expect(evidence.safeParse({ ...valid, ...patch }).success).toBe(false);
  expect(report("local-filter").outcome).toBe("intentionally_skipped");
  expect(report("lint").outcome).toBe("infrastructure_failure");
  expect(
    evidence.safeParse({
      ...valid,
      coverage: undefined,
      safety: undefined,
      outcome: "not_affected",
      reason: "outside-scope",
      counts: null,
    }).success,
  ).toBe(false);
  for (const [outcome, reason] of [
    ["passed", "completed"],
    ["failed", "nonzero-exit"],
    ["cached", "cache-hit"],
    ["flaky", "retry-passed"],
  ])
    expect(
      evidence.safeParse({
        ...valid,
        outcome,
        reason,
        coverage: outcome === "passed" ? valid.coverage : undefined,
        safety: outcome === "passed" ? valid.safety : undefined,
      }).success,
    ).toBe(true);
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

test("each required file must actually run a test", () => {
  const { check, file } = project();
  for (const [text, skipped] of [
    ["", 0],
    ['import {test} from "bun:test";test.skip("skipped",()=>{});', 1],
  ] as const) {
    writeFileSync(file("tools/ci/fast.test.ts"), text);
    const { report } = check();
    const root = report("tests");
    expect(root).toMatchObject({
      outcome: "failed",
      reason: "empty-suite",
      counts: { passed: rootTests.length - 1, failed: 0, skipped },
    });
    expect(root.counts?.byFile).toContainEqual({
      file: "tools/ci/fast.test.ts",
      passed: 0,
      failed: 0,
      skipped,
    });
  }
});

test("failed JUnit cases identify the first position within each file without copying test text", () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="4" failures="3" skipped="0" assertions="4">
<testsuite file="review.test.ts" tests="1" failures="1" skipped="0" assertions="1">
<testcase file="review.test.ts" name="PRIVATE" assertions="1"><failure/></testcase>
</testsuite>
<testsuite file="implement.test.ts" tests="3" failures="2" skipped="0" assertions="3">
<testcase file="implement.test.ts" assertions="1"/>
<testcase file="implement.test.ts" assertions="1"><failure/></testcase>
<testcase file="implement.test.ts" assertions="1"><failure/></testcase>
</testsuite>
</testsuites>`;
  const result = parseJUnit(
    xml,
    ["tools/loop/implement.test.ts", "tools/loop/review.test.ts"],
    "tools/loop",
  );
  expect(result.byFile).toMatchObject([
    { failed: 2, firstFailure: 2 },
    { failed: 1, firstFailure: 1 },
  ]);
  expect(JSON.stringify(result)).not.toContain("PRIVATE");
});

test("JUnit must be complete and agree with the individual cases, suites and totals", () => {
  const { run, file } = project();
  const result = run(
    process.execPath,
    "--no-install",
    "test",
    "--reporter=junit",
    "--reporter-outfile=real.xml",
    "./tools/ci/fast.test.ts",
  );
  expect(result.exitCode).toBe(0);
  const xml = readFileSync(file("real.xml"), "utf8");
  const files = ["tools/ci/fast.test.ts"];
  expect(parseJUnit(xml, files, ".")).toEqual({
    passed: 1,
    failed: 0,
    skipped: 0,
    additional: { passed: 0, failed: 0, skipped: 0 },
    byFile: [
      { file: "tools/ci/fast.test.ts", passed: 1, failed: 0, skipped: 0 },
    ],
  });
  expect(() => parseJUnit(xml, ["tools/ci/gate.test.ts"], ".")).toThrow();
  for (const damaged of [
    xml.slice(0, xml.indexOf("</testsuites>")),
    xml.replace('tests="1"', 'tests="2"'),
    xml.replaceAll('tests="1"', 'tests="2"'),
    xml.replaceAll('failures="0"', 'failures="1"'),
    xml.replace("<testsuites ", '<testsuites errors="1" '),
    xml.replace("<testsuite ", '<testsuite errors="1" '),
    xml.replace("<testcase ", '<testcase status="notrun" '),
    xml.replace("<testcase ", '<testcase extra="unexpected" '),
    xml.replace("<testcase ", "<other "),
    xml.replace(
      "<testsuites ",
      '<!DOCTYPE testsuites [<!ENTITY x "PRIVATE">]><testsuites ',
    ),
  ])
    expect(() => parseJUnit(damaged, files, ".")).toThrow();
});

test("child jobs get a temporary home without inherited or dotenv credentials", () => {
  const { file, check } = project();
  writeFileSync(file(".env"), "PRIVATE_ENV=synthetic-secret\n");
  writeFileSync(
    file("tools/ci/fast.test.ts"),
    `import {test,expect} from "bun:test";
 test("isolated",()=> {
   expect(process.env.GH_TOKEN).toBeUndefined();
   expect(process.env.PRIVATE_ENV).toBeUndefined();
   expect(process.env.HOME).not.toBe(process.cwd());
 });`,
  );
  expect(check().report("tests").outcome).toBe("passed");
});

test("full evidence records queue and execution time for each obligation", () => {
  const { plan, report } = readBaseline();
  for (const { job } of plan.obligations) {
    expect(report(job).queueMs).toBeGreaterThanOrEqual(0);
    expect(report(job).durationMs).toBeGreaterThanOrEqual(0);
  }
});

function scheduledProject(limit: string) {
  const environment = { MELIAN_FULL_JOBS: limit };
  const { file, check } = project([], environment);
  appendFileSync(
    file("tools/ci/commands.ts"),
    `
    import os from "node:os";
    os.availableParallelism = () => 6;
    os.freemem = () => 8 * 1024 ** 3;
  `,
  );
  function worker(name: string, path: string, peer?: string) {
    mkdirSync(dirname(file(path)), { recursive: true });
    writeFileSync(
      file(path),
      `
      const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs");
      writeFileSync(process.env.HOME + "/worker", "", { flag: "wx" });
      appendFileSync("tmp/events", "${name} start\\n");
      if (${Boolean(peer)} && existsSync("tmp/barrier")) {
        const deadline = performance.now() + 4000;
        while (!readFileSync("tmp/events", "utf8").includes("${peer} start")) {
          if (performance.now() > deadline) process.exit(1);
          Bun.sleepSync(10);
        }
      }
      appendFileSync("tmp/events", "${name} end\\n");
    `,
    );
  }
  worker("format", "node_modules/prettier/bin/prettier.cjs", "lint");
  worker("lint", "node_modules/eslint/bin/eslint.js", "format");
  const events = () =>
    readFileSync(file("tmp/events"), "utf8").trim().split("\n");
  return { file, check, worker, events, environment };
}

function metrics(directory: string) {
  return measurement.parse(
    JSON.parse(readFileSync(directory + ".metrics.json", "utf8")),
  );
}

test("dedicated hosted workers use the available cores within the memory budget", () => {
  const { file, execute } = project([], {
    GITHUB_ACTIONS: "true",
    MELIAN_TEST_SHARDS: "4",
  });
  appendFileSync(
    file("tools/ci/commands.ts"),
    `
    import os from "node:os";
    os.availableParallelism = () => 3;
    os.totalmem = () => 7 * 1024 ** 3;
    os.freemem = () => 512 * 1024 ** 2;
  `,
  );
  const sample = metrics(execute().directory);
  expect(sample.cohort.fullJobs).toBe(3);
  expect(sample.testShards).toBe(4);
  expect(
    sample.jobs
      .filter(({ job }) => job === "tests")
      .map((row) => row.executed)
      .sort(),
  ).toEqual([3, 4, 4, 4]);
  appendFileSync(
    file("tools/ci/commands.ts"),
    "os.totalmem = () => 3 * 1024 ** 3;",
  );
  expect(metrics(execute().directory).cohort.fullJobs).toBe(1);
});

test("full validation overlaps independent jobs in isolated homes with the same verdicts as serial execution", () => {
  const { file, check, events, environment } = scheduledProject("1");
  const serial = check();
  const ordered = ["format start", "format end", "lint start", "lint end"];
  expect(events()).toEqual(ordered);
  expect(serial.report("lint").queueMs).toBeGreaterThan(0);
  expect(metrics(serial.directory).cohort).toMatchObject({ fullJobs: 1 });
  writeFileSync(file("tmp/events"), "");
  writeFileSync(file("tmp/barrier"), "");
  environment.MELIAN_FULL_JOBS = "2";
  const parallel = check();
  expect(metrics(parallel.directory).cohort).toMatchObject({ fullJobs: 2 });
  expect(events().slice(0, 2).sort()).toEqual(["format start", "lint start"]);
  for (const { job } of serial.plan.obligations) {
    const { outcome, reason, counts } = serial.report(job);
    expect(parallel.report(job)).toMatchObject({ outcome, reason, counts });
  }
  rmSync(file("tmp/barrier"));
  for (const constraint of [
    "os.availableParallelism = () => 2;",
    "os.availableParallelism = () => 6; os.freemem = () => 1024 ** 3;",
  ]) {
    appendFileSync(file("tools/ci/commands.ts"), constraint + "\n");
    writeFileSync(file("tmp/events"), "");
    check();
    expect(events()).toEqual(ordered);
  }
}, 15000);

test("full validation refuses invalid process limits before starting jobs", () => {
  for (const value of ["0", "5", "1.5", "PRIVATE"]) {
    const { run } = project([], { MELIAN_FULL_JOBS: value });
    const result = run(process.execPath, "--no-install", "run", "check:full");
    expect(result.exitCode).toBe(2);
    expect(result.stdout.toString()).not.toContain("Evidence:");
    expect(result.stderr.toString()).not.toContain("PRIVATE");
  }
});

test("dependent jobs wait for success and heavy inference has an exclusive slot", () => {
  const { file, check, events, worker } = scheduledProject("4");
  writeFileSync(file("tmp/barrier"), "");
  appendFileSync(
    file("tools/ci/commands.ts"),
    `
    Object.assign(execution, {
      types: { exclusive: true },
      knip: { after: ["lint"] },
      docs: { after: ["types", "knip"] },
    });
  `,
  );
  worker("inference", "node_modules/typescript/lib/tsc.js");
  worker("knip", "node_modules/knip/bin/knip-bun.js");
  worker("docs", "tools/ci/docs.ts");
  expect(check().report("docs").outcome).toBe("passed");
  const trace = events();
  const start = trace.indexOf("inference start");
  expect(trace.slice(0, 2).sort()).toEqual(["format start", "lint start"]);
  expect(trace.slice(2, 4).sort()).toEqual(["format end", "lint end"]);
  expect(start).toBe(4);
  expect(trace[start + 1]).toBe("inference end");
  expect(trace.indexOf("lint end")).toBeLessThan(trace.indexOf("knip start"));
  expect(trace.slice(-2)).toEqual(["docs start", "docs end"]);
  writeFileSync(file("tmp/events"), "");
  appendFileSync(file("node_modules/eslint/bin/eslint.js"), "process.exit(1);");
  const failure = check();
  expect(events().slice(4)).toEqual(["inference start", "inference end"]);
  for (const job of ["knip", "docs"])
    expect(failure.report(job)).toMatchObject({
      outcome: "infrastructure_failure",
      reason: "dependency-failed",
      durationMs: 0,
    });
}, 15000);

test("a timeout stops the entire worker group before the next exclusive job", () => {
  const { file, check } = project();
  appendFileSync(
    file("tools/ci/commands.ts"),
    "execution.docs = { timeoutMs: 750 }; execution.tests = { exclusive: true };\n",
  );
  writeFileSync(
    file("tools/ci/docs.ts"),
    `
    process.on("SIGTERM", () => {});
    const child = Bun.spawn([process.execPath, "--no-install", "tmp/descendant.ts"], {
      stdout: "ignore", stderr: "ignore",
    });
    await child.exited;
    `,
  );
  writeFileSync(
    file("tmp/descendant.ts"),
    `
    process.on("SIGTERM", () => {});
    await Bun.write("tmp/descendant", String(process.pid));
    await Bun.sleep(8000);
    `,
  );
  writeFileSync(
    file("tools/ci/fast.test.ts"),
    `
    import { test, expect } from "bun:test";
    import { readFileSync } from "node:fs";
    test("the previous worker has stopped", () => {
      const pid = Number(readFileSync("tmp/descendant", "utf8"));
      expect(pid).toBeGreaterThan(1);
      expect(() => process.kill(pid, 0)).toThrow();
    });
  `,
  );
  const { report, result } = check();
  expect(result.stdout.toString()).toContain("ci-gate infrastructure_failure");
  expect(report("docs")).toMatchObject({
    outcome: "infrastructure_failure",
    reason: "timeout",
  });
  expect(report("tests").outcome).toBe("passed");
  expect(report("tests").queueMs).toBeLessThan(6000);
}, 15000);

test("a malformed shard count cannot remove a required suite from the plan", () => {
  const settings: Record<string, string> = { MELIAN_TEST_SHARDS: "PRIVATE" };
  const { file, run } = project([], settings);
  const invalid = run(process.execPath, "--no-install", "run", "check:full");
  expect(invalid.exitCode).toBe(2);
  expect(invalid.stdout.toString()).not.toContain("Evidence:");
  expect(invalid.stderr.toString()).not.toContain("PRIVATE");
  delete settings["MELIAN_TEST_SHARDS"];
  appendFileSync(
    file("tools/ci/commands.ts"),
    "execution.tests = { shards: 0 };\n",
  );
  const result = run(process.execPath, "--no-install", "run", "check:full");
  expect(result.exitCode).not.toBe(0);
  expect(result.stdout.toString()).not.toContain("Evidence:");
});

test("a synthetic partition cannot omit an unregistered failing test", () => {
  const { file, run } = project();
  writeFileSync(
    file("tools/ci/commands.ts"),
    `
    export const execution = { tests: { shards: 2 } };
    export const fullCommands = [["tests", "test"]];
    export function commandDirectory() {return ".";}
  `,
  );
  writeFileSync(
    file("added.test.ts"),
    'import {test} from "bun:test";test("extra",()=>{throw Error()});',
  );
  const result = run(process.execPath, "--no-install", "run", "check:full");
  expect(result.exitCode).toBe(1);
  expect(result.stdout.toString()).toContain("ci-gate failed");
  expect(result.stdout.toString()).toContain(
    `tests merged ${rootTests.length} passed 1 failed 0 skipped`,
  );
});

test("partitioned root tests combine complementary hits once and require safety on the owning shard", () => {
  const { file, execute, run } = project();
  writeFileSync(
    file("tools/ci/commands.ts"),
    `
    export const execution = { tests: { shards: 2 } };
    export const fullCommands = [["tests", "test"]];
    export function commandDirectory() {return ".";}
  `,
  );
  expect(
    run("git", "update-ref", "refs/remotes/origin/develop", "HEAD").exitCode,
  ).toBe(0);
  writeFileSync(
    file("decision.ts"),
    "export function value(flag:boolean) {\n if (flag) return 1;\n return 0;\n}\n",
  );
  for (const [index, { files }] of rootShards.entries()) {
    const path = files.find(
      (name) =>
        name.startsWith("tools/ci/") && name !== "tools/ci/gate.test.ts",
    );
    if (!path) throw Error("missing decision test file");
    const flag = index === 0;
    writeFileSync(
      file(path),
      `import {test, expect} from "bun:test"; import {value} from "../../decision"; test("decision",()=>expect(value(${flag})).toBe(${Number(flag)}));`,
    );
  }
  const { result, raw } = execute();
  expect(result.exitCode).toBe(0);
  // The fixture also changes commands.ts, loaded only by the controller.
  expect(checkedShardCoverage(raw)?.changedLines).toEqual({
    hit: 3,
    total: 3,
    unmeasuredFiles: 1,
  });
  writeFileSync(
    file("tools/ci/gate.test.ts"),
    'import {test} from "bun:test";test("replacement",()=>{});',
  );
  expect(execute().result.exitCode).not.toBe(0);
});

test("synthetic shards merge complete reports only and retain the other workers on failure", () => {
  const { file, execute } = project();
  writeFileSync(
    file("tools/ci/commands.ts"),
    `
    export const execution = { docs: { after: ["tests"] } };
    export const fullCommands = [["tests", "test"], ["docs", "./tools/ci/docs.ts"]];
    export function commandDirectory() {return ".";}
    `,
  );
  writeFileSync(file("tools/ci/docs.ts"), "process.exit(0);");
  function trial() {
    const { result, raw, directory } = execute();
    const sample: unknown = JSON.parse(
      readFileSync(directory + ".metrics.json", "utf8"),
    );
    expect(sample).toMatchObject({ mode: "full" });
    const stdout = result.stdout.toString();
    const shard = (index: number): unknown =>
      JSON.parse(raw("tests-" + index + ".json"));
    const docs: unknown = JSON.parse(raw("docs.json"));
    return { stdout, shard, docs, sample };
  }
  for (const workers of [2, 4]) {
    appendFileSync(
      file("tools/ci/commands.ts"),
      `execution.tests = { shards: ${workers} };\n`,
    );
    const { stdout, shard, docs, sample } = trial();
    expect(sample).toMatchObject({ testShards: workers });
    expect(docs).toMatchObject({ outcome: "passed" });
    expect(stdout).toContain(`ci-gate passed ${rootTests.length} tests`);
    expect(stdout).toContain(
      `tests merged ${rootTests.length} passed 0 failed 0 skipped`,
    );
    for (let index = 1; index <= workers; index++)
      expect(shard(index)).toMatchObject({
        job: "tests",
        shard: index,
        outcome: "passed",
      });
  }
  writeFileSync(
    file("tools/bootstrap.test.ts"),
    'import {test} from "bun:test";test("fixture",()=>{throw Error()});',
  );
  const failed = trial();
  expect(failed.stdout).toContain("ci-gate infrastructure_failure");
  expect(failed.shard(1)).toMatchObject({
    outcome: "failed",
    reason: "nonzero-exit",
  });
  expect(failed.shard(4)).toMatchObject({ outcome: "passed" });
  expect(failed.stdout).toContain(
    `tests merged ${rootTests.length - 1} passed 1 failed 0 skipped`,
  );
  writeFileSync(file("tools/bootstrap.test.ts"), "process.exit(0);");
  const missing = trial();
  expect(missing.stdout).toContain("ci-gate infrastructure_failure");
  expect(missing.docs).toMatchObject({ reason: "dependency-failed" });
  expect(missing.shard(1)).toMatchObject({
    outcome: "infrastructure_failure",
    reason: "invalid-report",
  });
  expect(missing.shard(4)).toMatchObject({ outcome: "passed" });
  expect(missing.stdout).not.toContain("tests merged");
}, 15000);

test("failed full validation still publishes private job measurements outside the evidence directory", () => {
  const { directory, plan } = readBaseline();
  const raw = readFileSync(directory + ".metrics.json", "utf8");
  expect(raw).not.toContain("synthetic-secret");
  expect(raw).not.toContain(directory);
  const sample = measurement.parse(JSON.parse(raw));
  expect(sample).toMatchObject({ run: plan.run, mode: "full" });
  const tests = sample.jobs.find((row) => row.job === "tests");
  expect(tests?.outcome).toBe("passed");
  expect(tests?.cpuUs).toBeGreaterThan(0);
  expect(tests?.peakBytes).toBeGreaterThan(0);
  expect(tests?.queueMs).toBeGreaterThanOrEqual(0);
  expect(sample.jobs.find((row) => row.job === "lint")).toMatchObject({
    outcome: "infrastructure_failure",
    cpuUs: null,
    peakBytes: null,
  });
});

test("historical measurements stay outside the checkout and hosted runs produce only an artifact", () => {
  const home = mkdtempSync(join(tmpdir(), "melian-history-"));
  fixtures.push(home);
  const local = project([], { HOME: home }).check();
  const path = join(home, ".local/state/melian/ci");
  expect(readdirSync(path)).toEqual([local.plan.run + ".json"]);
  expect(readFileSync(join(path, local.plan.run + ".json"), "utf8")).toEqual(
    readFileSync(local.directory + ".metrics.json", "utf8"),
  );
  const hosted = project([], { HOME: home, GITHUB_ACTIONS: "true" }).check();
  expect(
    JSON.parse(readFileSync(hosted.directory + ".metrics.json", "utf8")),
  ).toMatchObject({ cohort: { location: "hosted" } });
  expect(readdirSync(path)).toHaveLength(1);
  const inside = project();
  inside.check();
  expect(existsSync(inside.file(".local"))).toBe(false);
});

test("an absent HOME does not turn a successful full check into a doctor failure", () => {
  const home = mkdtempSync(join(tmpdir(), "melian-missing-home-"));
  fixtures.push(home);
  writeFileSync(join(home, "regular-file"), "");
  const { file, execute } = project([], {
    HOME: join(home, "regular-file", "absent"),
  });
  writeFileSync(
    file("tools/ci/commands.ts"),
    'export const execution={}; export const fullCommands=[["tests","test"]]; export function commandDirectory(){return ".";}',
  );
  const { result, directory } = execute();
  expect(result.exitCode).toBe(0);
  expect(existsSync(directory + ".metrics.json")).toBe(true);
  expect(result.stderr.toString()).toContain(
    "Local metrics history unavailable",
  );
  expect(result.stdout.toString()).toContain('"sharding":"insufficient"');
});

test("format cache reuses only identical successful static work and always executes tests", () => {
  const cache = mkdtempSync(join(tmpdir(), "melian-cache-"));
  fixtures.push(cache);
  const settings: Record<string, string> = {};
  const {
    execute: check,
    file,
    run,
  } = project(["--local-cache", cache], settings);
  // Retain the real formatter and the root suite in this disposable registry.
  writeFileSync(
    file("tools/ci/commands.ts"),
    readFileSync("tools/ci/commands.ts", "utf8").replace(
      "export const fullCommands =",
      "const all =",
    ) +
      '\nexport const fullCommands = all.filter(([job]) => job === "tests" || job === "loop-format");\n',
  );
  for (const name of [
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "authority.ts",
    "node_modules/prettier",
    "node_modules/@oven/bun-darwin-aarch64/bin/bun",
  ]) {
    const path = "tools/loop/" + name;
    cpSync(name.startsWith("node_modules/") ? name : path, file(path), {
      recursive: true,
    });
  }
  writeFileSync(
    file(".gitignore"),
    "node_modules/\ntmp/\ntools/loop/ignored.ts\n",
  );
  const failing = file("extra.test.ts");
  writeFileSync(
    failing,
    'import {test} from "bun:test";test("fixture",()=>{throw Error()});',
  );
  const blocked = check();
  expect(blocked.report("loop-format").outcome).toBe("passed");
  expect(blocked.result.stdout.toString()).toContain("ci-gate failed");
  expect(readdirSync(cache)).toEqual([]);
  rmSync(failing);
  const cold = check();
  expect(cold.report("loop-format").outcome).toBe("passed");
  expect(cold.result.exitCode).toBe(0);
  const warm = check();
  expect(warm.result.exitCode).toBe(0);
  expect(warm.result.stdout.toString()).toContain("ci-gate passed");
  const metrics = run(
    process.execPath,
    "--no-install",
    "run",
    "ci:report",
    warm.directory + ".metrics.json",
    "json",
  );
  expect(metrics.exitCode).toBe(0);
  expect(JSON.parse(metrics.stdout.toString())).toMatchObject({
    current: { gate: "passed" },
    summary: { status: "passed", cacheHits: 1, executed: rootTests.length },
  });
  const gate = (...args: string[]) =>
    run(
      process.execPath,
      "--no-install",
      "run",
      "ci:gate",
      warm.directory,
      warm.directory + ".receipt.json",
      ...args,
    ).exitCode;
  expect(gate()).toBe(4);
  expect(gate("--local-cache", cache)).toBe(0);
  expect(warm.report("loop-format")).toMatchObject({
    outcome: "cached",
    counts: null,
  });
  expect(warm.report("tests")).toMatchObject({
    outcome: "passed",
    counts: { passed: rootTests.length },
  });
  writeFileSync(file("tools/loop/ignored.ts"), "const x=1;");
  expect(check().report("loop-format").outcome).toBe("failed");
  rmSync(file("tools/loop/ignored.ts"));
  const source = file("tools/loop/authority.ts");
  const validSource = readFileSync(source, "utf8");
  writeFileSync(source, "const x=1;");
  expect(check().report("loop-format").outcome).toBe("failed");
  writeFileSync(source, validSource);
  expect(check().report("loop-format").outcome).toBe("cached");
  writeFileSync(file("tools/loop/.prettierrc"), '{"singleQuote":true}');
  expect(check().report("loop-format").outcome).toBe("failed");
  rmSync(file("tools/loop/.prettierrc"));
  const [entry] = readdirSync(cache);
  if (!entry) throw Error("missing cache");
  const path = join(cache, entry);
  expect(readFileSync(path, "utf8")).not.toContain("synthetic-secret");
  settings["GITHUB_ACTIONS"] = "true";
  expect(check().report("loop-format").outcome).toBe("passed");
  delete settings["GITHUB_ACTIONS"];
  const lock = file("tools/loop/package-lock.json");
  const original = readFileSync(lock, "utf8");
  writeFileSync(lock, original + "\n");
  expect(check().report("loop-format").outcome).toBe("passed");
  writeFileSync(lock, original);
  expect(check().report("loop-format").outcome).toBe("cached");
  writeFileSync(path, "corrupt");
  expect(gate("--local-cache", cache)).toBe(4);
  expect(check().report("loop-format").outcome).toBe("passed");
  // A concurrent edit can make the formatter see different bytes from the lookup.
  const cli = file("tools/loop/node_modules/prettier/bin/prettier.cjs");
  writeFileSync(
    cli,
    `const fs=require("node:fs");
    if (fs.existsSync("../../tmp/edit")) fs.writeFileSync("authority.ts","const x = 1;\\n");
    if (fs.readFileSync("authority.ts","utf8")==="const x=1;") process.exit(1);`,
  );
  writeFileSync(source, "const x=1;");
  writeFileSync(file("tmp/edit"), "change");
  expect(check().result.exitCode).toBe(2);
  rmSync(file("tmp/edit"));
  writeFileSync(source, "const x=1;");
  expect(check().report("loop-format").outcome).toBe("failed");
}, 20_000);

test("ci:gate reconciles the runner receipt without trusting the report directory", () => {
  const { check, run, file } = project();
  const { directory, result } = check();
  const receipt = result.stdout.toString().match(/^Receipt: (.+)$/m)?.[1];
  if (!receipt) throw Error("missing trusted receipt");
  const gate = () =>
    run(process.execPath, "--no-install", "run", "ci:gate", directory, receipt);
  expect(result.stdout.toString()).toContain("ci-gate infrastructure_failure");
  expect(result.exitCode).toBe(1);
  const original = gate();
  expect(original.exitCode).toBe(2);
  expect(original.stdout.toString().trim()).toBe(
    "ci-gate infrastructure_failure",
  );
  writeFileSync(file("new-source.ts"), "export const changed = true;");
  expect(gate().exitCode).toBe(4);
  rmSync(file("new-source.ts"));
  const path = join(directory, "types.json");
  writeFileSync(path, readFileSync(path, "utf8") + "\n");
  expect(gate().exitCode).toBe(4);
});

test("a metrics write failure cannot prevent independent gate verification", () => {
  const { file, check } = project();
  writeFileSync(
    file("tools/ci/fast.test.ts"),
    `
    import {test} from "bun:test";
    import {writeFileSync} from "node:fs";
    import {dirname} from "node:path";
    test("fixture", () => {
      writeFileSync(dirname(process.env.MELIAN_MANIFEST) + ".metrics.json", "SENTINEL");
    });
  `,
  );
  const { result, report } = check();
  expect(report("tests").outcome).toBe("passed");
  expect(result.stdout.toString()).toContain("ci-gate infrastructure_failure");
  expect(result.exitCode).toBe(1);
  expect(result.stderr.toString()).toContain("metrics unavailable");
  expect(result.stderr.toString()).not.toContain("SENTINEL");
});

test("check:full blocks a passing job that leaves an unplanned report", () => {
  const { run, file } = project();
  // Limit this disposable project to a single real suite, with no missing tools.
  writeFileSync(
    file("tools/ci/commands.ts"),
    `
    export const execution = {};
    export const fullCommands = [["tests", "test"]];
    export function commandDirectory() {return ".";}
  `,
  );
  const check = () =>
    run(process.execPath, "--no-install", "run", "check:full");
  const clean = check();
  expect(clean.exitCode).toBe(0);
  expect(clean.stdout.toString()).toContain("ci-gate passed");
  expect(clean.stdout.toString()).toContain("ci:doctor ");
  writeFileSync(
    file("tools/ci/gate.test.ts"),
    `
    import {test,expect} from "bun:test";
    import {writeFileSync} from "node:fs";
    import {dirname,join} from "node:path";
    test("ci-forced-false-negative", () => {
      expect(Bun.file(process.env.MELIAN_MANIFEST).size).toBeGreaterThan(0);
      writeFileSync(join(dirname(process.env.MELIAN_MANIFEST), "unexpected.json"), "{}");
    });
  `,
  );
  const altered = check();
  expect(altered.stdout.toString()).toContain("tests passed completed");
  expect(altered.stdout.toString()).toContain("ci-gate invalid_evidence");
  expect(altered.exitCode).toBe(2);
  const metrics = altered.stdout.toString().match(/^Metrics: (.+)$/m)?.[1];
  if (!metrics) throw Error("missing rejected run metrics");
  const report = run(
    process.execPath,
    "--no-install",
    "run",
    "ci:report",
    metrics,
    "json",
  );
  expect(report.exitCode).toBe(0);
  expect(JSON.parse(report.stdout.toString())).toMatchObject({
    current: { gate: "invalid_evidence" },
    summary: { status: "invalid_evidence" },
  });
});

function integrationProject(settings: Record<string, string> = {}) {
  const home = mkdtempSync(join(tmpdir(), "melian-integration-"));
  fixtures.push(home);
  const { file, run, commit } = project([], { HOME: home, ...settings });
  for (const name of ["hosted", "validation"]) {
    const path = "tools/ci/" + name + ".ts";
    copyFileSync(path, file(path));
  }
  writeFileSync(
    file("tools/ci/commands.ts"),
    `
    export const execution = {};
    export const filterCommand=["local-filter","./tools/ci/filter-build.ts"];
    export const fullCommands = [["tests", "test"], ["hooks-tests", "test", "./tools/ci/hooks.integration.ts"]];
    export function commandDirectory() {return ".";}
  `,
  );
  const validate = (candidate: string, parent: string) =>
    run(
      process.execPath,
      "--no-install",
      "--no-env-file",
      "tools/ci/hosted.ts",
      "check:full",
      candidate,
      parent,
      file("tmp"),
    );
  return { file, commit, validate, run };
}

test("hosted integration runs every registered suite for a docs-only candidate", () => {
  const { file, commit, validate } = integrationProject();
  mkdirSync(file("docs"));
  writeFileSync(file("docs/migrations.md"), "# Previous instructions\n");
  const base = commit();
  rmSync(file("docs/migrations.md"));
  writeFileSync(file("docs/e2e.md"), "# PRIVATE-SENTINEL\n");
  const head = commit();
  const result = validate(head, base);
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString().trim()).toBe("verified");
  const report = readFileSync(file("tmp/melian-evidence.json"), "utf8");
  expect(report).not.toContain("PRIVATE-SENTINEL");
  expect(JSON.parse(report)).toMatchObject({
    head,
    base,
    mergeBase: base,
    reason: "full",
    changedFiles: 2,
    accepted: true,
    tests: rootTests.length + 1,
  });
  expect(
    JSON.parse(readFileSync(file("tmp/melian-metrics.json"), "utf8")),
  ).toMatchObject({ mode: "full", gate: "passed" });
}, 15000);

test("hosted failures count registered and additional cases without revealing their input", () => {
  const { file, commit, validate } = integrationProject();
  const base = commit();
  const failure =
    'import {test} from "bun:test";test("PRIVATE",()=>{throw Error("PRIVATE")});';
  writeFileSync(file("tools/bootstrap.test.ts"), failure);
  writeFileSync(file("PRIVATE.test.ts"), failure);
  const result = validate(commit(), base);
  expect(result.exitCode).toBe(1);
  const diagnostic = result.stderr.toString().trim();
  const positions = rootTests.map((_, index) => Number(index === 0)).join(",");
  expect(diagnostic).toBe(
    `tests 1 failures by file ${positions} additional 1 first failure positions ${positions}`,
  );
});

test("integration cannot skip new product outputs, migrations or E2E without registered checks", () => {
  for (const path of [
    "src/.private/index.ts",
    "src/demo/index.tsx",
    "db/migrations/001.sql",
    "tests/e2e/demo.spec.ts",
    "docs/e2e/demo.spec.ts",
    "package.json",
  ]) {
    const { file, commit, validate } = integrationProject();
    const base = commit();
    if (path === "package.json") {
      const pkg = readFileSync(file(path), "utf8").replace(
        '"scripts": {',
        '"scripts": {"build:demo": "echo PRIVATE-SENTINEL",',
      );
      writeFileSync(file(path), pkg);
    } else {
      mkdirSync(dirname(file(path)), { recursive: true });
      writeFileSync(file(path), "PRIVATE-SENTINEL");
    }
    const result = validate(commit(), base);
    expect(result.exitCode).toBe(2);
    expect(result.stdout.toString()).toBe("");
    expect(result.stderr.toString()).not.toContain("PRIVATE-SENTINEL");
    expect(existsSync(file("tmp/melian-evidence.json"))).toBe(false);
  }
}, 15000);

test("removing a migration cannot turn a required integration check into an absence", () => {
  const { file, commit, validate } = integrationProject();
  mkdirSync(file("migrations"));
  writeFileSync(file("migrations/001.sql"), "-- fixture");
  const base = commit();
  rmSync(file("migrations/001.sql"));
  const rejected = validate(commit(), base);
  expect(rejected.exitCode).toBe(2);
  expect(rejected.stdout.toString()).toBe("");
  expect(existsSync(file("tmp/melian-evidence.json"))).toBe(false);
});

test("check:full cannot substitute a passing test for the safety case", () => {
  const { file, check } = project();
  for (const replacement of [
    "",
    'test.skip("ci-forced-false-negative", () => {});',
    'test("ci-forced-false-negative", () => {});',
  ]) {
    writeFileSync(
      file("tools/ci/gate.test.ts"),
      `import {test, expect} from "bun:test";
      test("another case",()=>expect(Bun.file(process.env.MELIAN_MANIFEST).size).toBeGreaterThan(0));
      ${replacement}`,
    );
    const { report, result } = check();
    expect(report("tests")).toMatchObject({
      outcome: "infrastructure_failure",
      reason: "invalid-report",
    });
    expect(result.stdout.toString()).toContain("Receipt: ");
  }
});

test("check:full measures changed Bun lines and does not invent branch or product coverage", () => {
  const { file, check, run } = project();
  function setBase() {
    expect(
      run("git", "update-ref", "refs/remotes/origin/develop", "HEAD").exitCode,
    ).toBe(0);
  }
  setBase();
  writeFileSync(
    file("decision.ts"),
    "export function value(flag:boolean) {\n  if(flag) return 1;\n  return 0;\n}\n",
  );
  writeFileSync(
    file("decision.test.ts"),
    'import {test, expect} from "bun:test"; import {value} from "./decision"; test("true",()=>expect(value(true)).toBe(1));',
  );
  const low = check();
  expect(low.report("tests")).toMatchObject({
    outcome: "failed",
    reason: "coverage-below-target",
    coverage: {
      changedLines: { hit: 2, total: 3, unmeasuredFiles: 0 },
      changedBranches: "unavailable",
      criticalLines: "never-introduced",
    },
  });
  const sample = measurement.parse(
    JSON.parse(readFileSync(low.directory + ".metrics.json", "utf8")),
  );
  expect(sample.jobs.find((row) => row.job === "tests")).toMatchObject({
    outcome: "failed",
    reason: "coverage-below-target",
    discovered: rootTests.length + 1,
    executed: rootTests.length + 1,
    skipped: 0,
  });
  expect(run("git", "add", "decision.ts").exitCode).toBe(0);
  expect(
    run(
      "git",
      "-c",
      "user.name=CI",
      "-c",
      "user.email=ci@melian.example",
      "commit",
      "-qm",
      "base",
    ).exitCode,
  ).toBe(0);
  setBase();
  expect(run("git", "config", "color.ui", "always").exitCode).toBe(0);
  writeFileSync(file(".gitattributes"), "decision.ts -diff\n");
  writeFileSync(
    file("decision.ts"),
    "export function value(flag:boolean) {\n  if(flag) return 1 + 0;\n  return 0;\n}\n",
  );
  writeFileSync(file("unloaded.ts"), "export const unloaded = true;");
  writeFileSync(file("tools/loop/worker.ts"), "export const worker = true;");
  const good = check();
  expect(good.report("tests")).toMatchObject({
    outcome: "passed",
    coverage: { changedLines: { hit: 1, total: 1, unmeasuredFiles: 2 } },
  });
});

test("coverage cannot be substituted or omitted on a successful root suite", () => {
  const { check, head } = project();
  const valid = check().report("tests");
  const measured = {
    ...valid,
    candidate: { ...valid.candidate, coverageBase: head },
  };
  expect(evidence.safeParse(measured).success).toBe(false);
  for (const [hit, allowed] of [
    [89, false],
    [90, true],
    [101, false],
  ] as const) {
    const coverage = {
      ...valid.coverage,
      changedLines: { hit, total: 100, unmeasuredFiles: 1 },
    };
    expect(evidence.safeParse({ ...measured, coverage }).success).toBe(allowed);
  }
  expect(evidence.safeParse({ ...valid, coverage: undefined }).success).toBe(
    false,
  );
});

test.each(["invalid", "0".repeat(40)])(
  "check:fast validates and records Git metrics independently of coverage base %s",
  (base) => {
    const { file, run } = project([], { MELIAN_COVERAGE_BASE: base });
    for (const path of ["tools/ci/fast.ts", "tools/ci/docs.ts"])
      copyFileSync(path, file(path));
    writeFileSync(file("README.md"), "# Fixture\n");
    writeFileSync(
      file("tools/ci/commands.ts"),
      `
      export const execution = {};
      export const commands = [["docs", "./tools/ci/docs.ts"]];
      export const fullCommands = commands;
      export function commandDirectory() { return "."; }
    `,
    );
    const result = run(process.execPath, "--no-install", "run", "check:fast");
    expect(result.exitCode).toBe(0);
    const artifact = result.stdout.toString().match(/^Metrics: (.+)$/m)?.[1];
    if (!artifact) throw Error("missing fast metrics");
    const sample = measurement.parse(
      JSON.parse(readFileSync(artifact, "utf8")),
    );
    expect(sample.candidate).not.toBeNull();
    expect(sample.mode).toBe("fast");
    expect(sample.jobs).toMatchObject([{ job: "docs", outcome: "passed" }]);
  },
);

test("full plans bind a selected merge base without relying on a local develop branch", () => {
  const previous = process.env["MELIAN_COVERAGE_BASE"];
  const root = process.cwd();
  const { file, head } = project();
  try {
    process.chdir(file("."));
    delete process.env["MELIAN_COVERAGE_BASE"];
    expect(fullPlan().candidate.coverageBase).toBeNull();
    process.env["MELIAN_COVERAGE_BASE"] = head;
    expect(fullPlan().candidate.coverageBase).toBe(head);
    process.env["MELIAN_COVERAGE_BASE"] = "invalid";
    expect(() => fullPlan()).toThrow();
  } finally {
    process.chdir(root);
    if (previous === undefined) delete process.env["MELIAN_COVERAGE_BASE"];
    else process.env["MELIAN_COVERAGE_BASE"] = previous;
  }
});

test("check:full blocks a missing or miscalibrated coverage probe", () => {
  const { file, check } = project();
  writeFileSync(
    file("tools/ci/coverage-probe.ts"),
    "export const probe = () => 1;",
  );
  expect(check().report("tests")).toMatchObject({
    outcome: "infrastructure_failure",
    reason: "invalid-report",
  });
});

test("LCOV refuses impossible function totals and corrupt hit counters", () => {
  const { file, run } = project();
  const valid =
    "TN:\nSF:tools/ci/coverage-probe.ts\nFNF:1\nFNH:1\nDA:1,15\nDA:2,20\nDA:3,0\nLF:3\nLH:2\nend_of_record\n";
  const measure = (lcov: string) => {
    writeFileSync(file("lcov.info"), lcov);
    return run(
      process.execPath,
      "--no-install",
      "--eval",
      'import {measureCoverage} from "./tools/ci/coverage"; measureCoverage(["."],null);',
    ).exitCode;
  };
  expect(measure(valid)).toBe(0);
  for (const damaged of [
    valid +
      valid.replace("coverage-probe.ts", "other.ts").replace("FNH:1", "FNH:2"),
    valid.replace("FNH:1", "FNH:0"),
    valid.replace("FNF:1", "FNF:9007199254740992"),
    valid.replace("DA:1,15", "DA:1,9007199254740992"),
    valid.replace("LH:2", "LH:3"),
  ])
    expect(measure(damaged)).not.toBe(0);
});

test("hosted integration rejects replaying a full receipt for another ancestor of the same head", () => {
  const { file, commit, validate, run } = integrationProject();
  const pkg = readFileSync(file("package.json"), "utf8").replace(
    '"check:full":',
    '"check:full": "cat tmp/replay", "original-check:full":',
  );
  writeFileSync(file("package.json"), pkg);
  const gate = file("tools/ci/gate.ts");
  const checkedBase = file("tmp/checked-base");
  writeFileSync(
    gate,
    readFileSync(gate, "utf8") +
      '\nif (import.meta.main) await Bun.write("tmp/checked-base", process.env.MELIAN_COVERAGE_BASE ?? "missing");\n',
  );
  const oldBase = commit();
  writeFileSync(file("README.md"), "# Updated target\n");
  const base = commit();
  writeFileSync(file("README.md"), "# Candidate\n");
  const head = commit();
  const captured = run(
    "/usr/bin/env",
    "GITHUB_ACTIONS=true",
    "MELIAN_EXECUTION=native",
    "MELIAN_COVERAGE_BASE=" + oldBase,
    process.execPath,
    "--no-install",
    "--no-env-file",
    "tools/ci/full.ts",
  );
  expect(captured.exitCode).toBe(0);
  writeFileSync(file("tmp/replay"), captured.stdout);
  writeFileSync(checkedBase, "not replayed");
  const stale = validate(head, base);
  expect(readFileSync(checkedBase, "utf8")).toBe("not replayed");
  expect(stale.exitCode).toBe(2);
  expect(stale.stdout.toString()).toBe("");
  expect(stale.stderr.toString()).toContain(
    "Integration evidence uses a different base",
  );
  expect(existsSync(file("tmp/melian-evidence.json"))).toBe(false);
  expect(validate(head, oldBase).exitCode).toBe(0);
  expect(readFileSync(checkedBase, "utf8")).toBe(oldBase);
}, 15000);

const filterTest = "tests/filter/filter.test.ts";
const filterIds = safetyCases
  .filter((item) => item.file === filterTest)
  .map((item) => item.id);
test("each required filter case must run with assertions and critical coverage must reach 95%", () => {
  const required = registry(true).obligations.find(
    (job) => job.job === "tests",
  );
  expect(required?.safety).toEqual([...filterIds, "ci-forced-false-negative"]);
  expect(filterIds).toHaveLength(11);
  const result = {
    changedLines: "unavailable-no-base",
    changedBranches: "unavailable",
  } as const;
  expect(
    belowTarget({ ...result, criticalLines: { hit: 94, total: 100 } }),
  ).toBe(true);
  expect(
    belowTarget({ ...result, criticalLines: { hit: 95, total: 100 } }),
  ).toBe(false);
  function report(ids: string[]) {
    const rows = ids
      .map(
        (id) =>
          '<testcase name="' +
          id +
          '" file="' +
          filterTest +
          '" assertions="1"/>',
      )
      .join("");
    const totals =
      ' tests="' +
      ids.length +
      '" failures="0" skipped="0" assertions="' +
      ids.length +
      '"';
    return (
      '<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="bun test"' +
      totals +
      '><testsuite file="' +
      filterTest +
      '"' +
      totals +
      ">" +
      rows +
      "</testsuite></testsuites>"
    );
  }
  expect(parseJUnit(report(filterIds), [filterTest], ".").passed).toBe(
    filterIds.length,
  );
  for (const id of filterIds)
    expect(() =>
      parseJUnit(
        report(filterIds.filter((other) => other !== id)),
        [filterTest],
        ".",
      ),
    ).toThrow();
});
test("hosted filter validation binds a runnable bundle and critical coverage to the PR", () => {
  const { file, commit, validate } = integrationProject({
    MELIAN_TEST_SHARDS: "4",
  });
  const base = commit();
  mkdirSync(file("src/filter"), { recursive: true });
  mkdirSync(file("tests/filter"), { recursive: true });
  for (const name of [
    "LICENSE",
    "NOTICE",
    "package-lock.json",
    "tools/ci/filter-build.ts",
  ])
    copyFileSync(name, file(name));
  writeFileSync(
    file("src/filter/filter.ts"),
    "export const warning = 'Posible fraude';",
  );
  writeFileSync(
    file("src/filter/index.ts"),
    'import {warning} from "./filter"; console.log(warning);',
  );
  writeFileSync(
    file("tests/filter/filter.test.ts"),
    'import {expect,test} from "bun:test"; import {warning} from "../../src/filter/filter";' +
      filterIds
        .map(
          (id) =>
            'test("' + id + '",()=>expect(warning).toBe("Posible fraude"));',
        )
        .join("\n"),
  );
  const head = commit();
  const result = validate(head, base);
  expect(result.exitCode).toBe(0);
  const bytes = readFileSync(file("tmp/local-filter/filter.js"));
  expect(
    JSON.parse(readFileSync(file("tmp/melian-evidence.json"), "utf8")),
  ).toMatchObject({
    head,
    base,
    accepted: true,
    filter: { sha256: Bun.SHA256.hash(bytes, "hex") },
    coverage: { criticalLines: { hit: 1, total: 1 } },
  });
}, 15000);
