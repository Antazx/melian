import { afterEach, expect, test } from "bun:test";
import {
  copyFileSync,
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
import { join, resolve } from "node:path";

import { measurement } from "./metrics";
import { parseJUnit } from "./junit";
import { manifest, evidence } from "./manifest";

const rootTests = [
  "tools/bootstrap.test.ts",
  "tools/ci/fast.test.ts",
  "tools/ci/full.test.ts",
  "tools/ci/gate.test.ts",
  "tools/ci/hooks.test.ts",
  "tools/ci/offline.test.ts",
  "tools/ci/report.test.ts",
  "tools/ci/supply-chain.test.ts",
];
const hookTests = ["tools/ci/hooks.integration.ts"];

const fixtures: string[] = [];
afterEach(() => {
  for (const cwd of fixtures.splice(0)) rmSync(cwd, { recursive: true });
});

function project(home?: string, hosted = false) {
  const cwd = mkdtempSync(join(tmpdir(), "melian-full-"));
  fixtures.push(cwd);
  const file = (path: string) => join(cwd, path);
  const run = (...args: string[]) =>
    Bun.spawnSync(args, {
      cwd,
      env: {
        HOME: home ?? cwd,
        GITHUB_ACTIONS: hosted ? "true" : "false",
        TMPDIR: cwd + "/tmp",
        PATH: "/usr/bin:/bin",
        GH_TOKEN: "synthetic-secret",
      },
    });
  mkdirSync(file("tools/ci"), { recursive: true });
  mkdirSync(file("tools/loop"), { recursive: true });
  for (const path of [
    "package.json",
    "tools/ci/full.ts",
    "tools/ci/gate.ts",
    "tools/ci/report.ts",
    "tools/ci/manifest.ts",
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
test("synthetic", () => expect(Bun.file(process.env.MELIAN_MANIFEST).size).toBeGreaterThan(0));`,
  );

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
    return { result, plan, report, raw, directory };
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
    files: rootTests,
    artifact: "tests.json",
    required: true,
    reason: "full",
  });
  expect(plan.obligations).toContainEqual({
    job: "hooks-tests",
    suite: "hooks",
    shard: 1,
    files: hookTests,
    artifact: "hooks-tests.json",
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
  const { plan, report } = project().check();
  const valid = report("tests");
  const jobs = plan.obligations.map((item) =>
    item.job === "tests" ? { ...item, required: false, files: [] } : item,
  );
  expect(manifest.safeParse({ ...plan, obligations: jobs }).success).toBe(
    false,
  );
  for (const patch of [
    { version: 2 },
    { counts: { ...valid.counts, failed: 1 } },
    { counts: { ...valid.counts, passed: 0 } },
    { counts: { ...valid.counts, passed: rootTests.length + 1 } },
    { counts: { ...valid.counts, byFile: [] } },
    { counts: null },
    { suite: "loop" },
    { outcome: "intentionally_skipped", reason: "never-introduced" },
    { extra: true },
    { durationMs: -1 },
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
      outcome: "not_affected",
      reason: "outside-scope",
      counts: null,
    }).success,
  ).toBe(true);
  for (const [outcome, reason] of [
    ["passed", "completed"],
    ["failed", "nonzero-exit"],
    ["cached", "cache-hit"],
    ["flaky", "retry-passed"],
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

test("failed full validation still publishes private job measurements outside the evidence directory", () => {
  const { directory, plan } = project().check();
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
  const local = project(home).check();
  const path = join(home, ".local/state/melian/ci");
  expect(readdirSync(path)).toEqual([local.plan.run + ".json"]);
  expect(readFileSync(join(path, local.plan.run + ".json"), "utf8")).toEqual(
    readFileSync(local.directory + ".metrics.json", "utf8"),
  );
  const hosted = project(home, true).check();
  expect(
    JSON.parse(readFileSync(hosted.directory + ".metrics.json", "utf8")),
  ).toMatchObject({ cohort: { location: "hosted" } });
  expect(readdirSync(path)).toHaveLength(1);
  const inside = project();
  inside.check();
  expect(existsSync(inside.file(".local"))).toBe(false);
});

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
    file("tools/ci/gate.test.ts"),
    `
    import {test} from "bun:test";
    import {writeFileSync} from "node:fs";
    import {dirname} from "node:path";
    test("fixture", () => {
      writeFileSync(dirname(process.env.MELIAN_MANIFEST) + ".metrics.json", "SENTINEL");
    });
  `,
  );
  const { result } = check();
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
    export const fullCommands = [["tests", "test"]];
    export function commandDirectory() {return ".";}
  `,
  );
  const check = () =>
    run(process.execPath, "--no-install", "run", "check:full");
  const clean = check();
  expect(clean.exitCode).toBe(0);
  expect(clean.stdout.toString()).toContain("ci-gate passed");
  writeFileSync(
    file("tools/ci/gate.test.ts"),
    `
    import {test} from "bun:test";
    import {writeFileSync} from "node:fs";
    import {dirname,join} from "node:path";
    test("fixture", () => {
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
