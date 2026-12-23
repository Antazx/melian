import { analyze } from "./doctor-history";
import { history as readHistory } from "./metrics";
import { z } from "zod";
import { afterEach, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

import config from "./doctor.json";
const defaults = { ...config, reviews: {} };

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

const now = Date.parse("2026-12-29T12:00:00Z");
function fixture(when = now, missingHome = false) {
  const cwd = mkdtempSync(join(tmpdir(), "melian-doctor-"));
  roots.push(cwd);
  const write = (file: string, value: unknown) =>
    writeFileSync(join(cwd, file), JSON.stringify(value));
  const clock = join(cwd, "clock.ts");
  writeFileSync(clock, "Date.now=()=>" + when);
  const run = (...args: string[]) => {
    const result = Bun.spawnSync(
      [
        process.execPath,
        "--no-install",
        "--no-env-file",
        "--preload",
        clock,
        resolve(import.meta.dir, "doctor.ts"),
        ...args,
      ],
      {
        cwd,
        env: {
          HOME: missingHome ? join(clock, "missing") : cwd,
          PATH: "/usr/bin:/bin",
        },
      },
    );
    return {
      code: result.exitCode,
      output: result.stdout.toString(),
      error: result.stderr.toString(),
    };
  };
  mkdirSync(join(cwd, "tools/ci"), { recursive: true });
  const policy = "tools/ci/doctor.json";
  write(policy, defaults);
  return { cwd, write, run, policy };
}

test("a fresh checkout cannot erase an outstanding review or turn a reminder into a PR failure", () => {
  const { write, run, policy } = fixture();
  const day = (ago: number) =>
    new Date(now - ago * 86400000).toISOString().slice(0, 10);
  for (const [age, status] of [
    [0, "warning"],
    [6, "warning"],
    [7, "escalated"],
    [13, "escalated"],
    [14, "overdue"],
  ] as const) {
    write(policy, {
      ...defaults,
      reviews: { sharding: { opened: day(age), decision: "open" } },
    });
    const result = run();
    expect(result.code).toBe(0);
    expect(JSON.parse(result.output)).toMatchObject({
      reviews: { sharding: { status, since: day(age) } },
      releaseBlocked: age >= 14,
      evidence: { sharding: "insufficient" },
    });
    expect(run("--release").code).toBe(age >= 14 ? 1 : 0);
  }
});

test("declining or deferring requires a dated evaluation and a new deadline", () => {
  const { write, run, policy } = fixture();
  const entry = {
    opened: "2020-01-01",
    decision: "deferred",
    evaluated: "2020-01-15",
    reason: "Wait for a second candidate",
    nextReview: "2020-02-01",
  };
  const save = (review: unknown) =>
    write(policy, { ...defaults, reviews: { sharding: review } });
  save(entry);
  expect(JSON.parse(run("--release").output)).toMatchObject({
    reviews: { sharding: { status: "overdue", since: "2020-02-01" } },
    releaseBlocked: true,
  });
  save({ ...entry, decision: "declined", nextReview: "2099-01-01" });
  expect(run("--release").code).toBe(0);
  for (const patch of [
    { reason: " " },
    { nextReview: undefined },
    { evaluated: "2098-01-01", nextReview: "2099-01-01" },
    { nextReview: "2019-01-01" },
    { secret: "SENTINEL" },
  ]) {
    save({ ...entry, ...patch });
    expect(run("--release")).toEqual({
      code: 2,
      output: "",
      error: "ci:doctor invalid input\n",
    });
  }
});

const sample = (index: number) => ({
  version: 1,
  run: crypto.randomUUID(),
  candidate: "a".repeat(64),
  recordedAt: new Date(Date.UTC(2025, 0, 1, 0, index)).toISOString(),
  cohort: {
    location: "local",
    execution: "native",
    os: "darwin",
    arch: "arm64",
    bun: "1.3.14",
    cpus: 8,
    fastJobs: 2,
  },
  mode: "fast",
  durationMs: 90000,
  jobs: [
    {
      job: "types",
      outcome: "passed",
      reason: "completed",
      durationMs: 15001,
      queueMs: 0,
      discovered: null,
      executed: null,
      skipped: null,
      cpuUs: null,
      peakBytes: null,
    },
    {
      job: "tests",
      outcome: "passed",
      reason: "completed",
      durationMs: 60001,
      queueMs: 30001,
      discovered: 10,
      executed: 10,
      skipped: 0,
      cpuUs: null,
      peakBytes: null,
    },
  ],
});

test("only five breaches in the latest twenty comparable runs trigger per-run reviews", () => {
  const { cwd, write, run, policy } = fixture();
  const report = (): unknown =>
    JSON.parse(run("--history", join(cwd, "history")).output);
  mkdirSync(join(cwd, "history"));
  for (let i = 0; i < 19; i++) {
    const row = sample(i);
    if (i > 3)
      for (const job of row.jobs) {
        job.durationMs = 15000;
        job.queueMs = 30000;
      }
    write("history/" + i + ".json", row);
    if (!i) write("history/duplicate.json", row);
  }
  for (const [key, value] of Object.entries({
    location: "hosted",
    execution: "emulated",
    fastJobs: 4,
    cpus: 1,
  })) {
    const row = sample(19);
    write("history/" + key + ".json", {
      ...row,
      cohort: { ...row.cohort, [key]: value },
    });
  }
  expect(report()).toMatchObject({
    evidence: {
      sharding: "insufficient",
      types: "insufficient",
      waiting: "insufficient",
    },
  });
  write("history/19.json", sample(19));
  expect(report()).toMatchObject({
    evidence: {
      sharding: "triggered",
      types: "triggered",
      waiting: "triggered",
      caching: "below",
      modelCaching: "insufficient",
    },
    reviews: { types: { status: "warning" } },
  });
  const next = sample(20);
  next.jobs.forEach((job) => {
    job.durationMs = 15000;
    job.queueMs = 30000;
  });
  write("history/20.json", next);
  expect(report()).toMatchObject({
    evidence: { types: "below", waiting: "below", sharding: "triggered" },
  });
  write(policy, {
    ...defaults,
    thresholds: { ...defaults.thresholds, typesMs: 14999, suiteP95Ms: 60001 },
  });
  expect(report()).toMatchObject({
    evidence: { types: "triggered", sharding: "below" },
  });
});

test("weekly discrepancies are immediate, repeated model downloads and avoidable full runs need evidence", () => {
  const { cwd, write, run, policy } = fixture();
  const history = join(cwd, "history");
  mkdirSync(history);
  write(policy, {
    ...defaults,
    thresholds: { ...defaults.thresholds, window: 2, breaches: 2 },
  });
  const report = (): unknown => JSON.parse(run("--history", history).output);
  const full = (i: number) => ({
    ...sample(i),
    mode: "full",
    cohort: { ...sample(i).cohort, fastJobs: undefined },
    candidate: String(i).repeat(64),
  });
  const paired = (i: number) => ({
    ...full(i),
    recordedAt: "2025-01-01T00:00:00Z",
    mode: "affected",
    jobs: full(i).jobs.map((job) => ({
      ...job,
      outcome: "not_affected",
      reason: "outside-scope",
      durationMs: 0,
      queueMs: 0,
      discovered: null,
      executed: null,
      skipped: null,
    })),
  });
  write("history/1.json", {
    ...full(1),
    modelDownloads: 1,
    selectorMiss: true,
  });
  write("history/2.json", full(2));
  write("history/paired1.json", paired(1));
  expect(report()).toMatchObject({
    evidence: {
      selectorMiss: "triggered",
      modelCaching: "insufficient",
      avoidableFull: "insufficient",
      caching: "below",
    },
  });
  write("history/2.json", { ...full(2), modelDownloads: 1 });
  write("history/paired2.json", paired(2));
  expect(report()).toMatchObject({
    evidence: {
      selectorMiss: "triggered",
      modelCaching: "triggered",
      avoidableFull: "triggered",
    },
  });
  for (let i = 3; i < 7; i++) write("history/" + i + ".json", full(i));
  expect(report()).toMatchObject({
    evidence: {
      selectorMiss: "triggered",
      modelCaching: "triggered",
      avoidableFull: "triggered",
    },
  });
  const review = analyze(readHistory(history, now), {
    ...defaults.thresholds,
    window: 2,
    breaches: 2,
  });
  expect(
    review.readings.find((r) => r.metric === "avoidableFull"),
  ).toMatchObject({ samples: 2, breaches: 2, triggered: true });
  write("history/2.json", { ...full(2), modelDownloads: 0 });
  expect(report()).toMatchObject({ evidence: { modelCaching: "below" } });
});

test("the first product sources and independent builds open reviews immediately and recording survives a fresh checkout", () => {
  const { cwd, write, run, policy } = fixture();
  const original = readFileSync(join(cwd, policy), "utf8");
  mkdirSync(join(cwd, "src/demo"), { recursive: true });
  mkdirSync(join(cwd, "src/policy"));
  write("src/demo/app.tsx", "fixture");
  write("src/policy/decision.ts", "fixture");
  write("package.json", {
    scripts: { "build:filter": "ignored", "build:demo": "ignored" },
  });
  const result = run();
  expect(JSON.parse(result.output)).toMatchObject({
    evidence: {
      e2e: "triggered",
      accessibility: "triggered",
      mutationTesting: "triggered",
      realInference: "triggered",
      jitAot: "triggered",
      platforms: "triggered",
      benchmarking: "triggered",
      sbom: "triggered",
      signing: "triggered",
      deployment: "triggered",
      mergeQueue: "waiting",
      workspaces: "triggered",
    },
    reviews: { mutationTesting: { status: "warning" } },
  });
  expect(readFileSync(join(cwd, policy), "utf8")).toBe(original);
  expect(run("--record").code).toBe(0);
  const clone = fixture();
  copyFileSync(join(cwd, policy), join(clone.cwd, policy));
  expect(JSON.parse(clone.run("--release").output)).toMatchObject({
    reviews: { mutationTesting: { status: "warning" } },
    evidence: { mutationTesting: "waiting" },
  });
});

test("failed full comparisons can expose a selector miss but never establish a successful timing baseline", () => {
  const { cwd, write, run } = fixture();
  const history = join(cwd, "history");
  mkdirSync(history);
  const row = sample(1);
  write("history/miss.json", {
    ...row,
    mode: "full",
    cohort: { ...row.cohort, fastJobs: undefined },
    selectorMiss: true,
    jobs: row.jobs.map((j) => ({
      ...j,
      outcome: "failed",
      reason: "nonzero-exit",
    })),
  });
  expect(JSON.parse(run("--history", history).output)).toMatchObject({
    evidence: { selectorMiss: "triggered", sharding: "insufficient" },
  });
  write("history/conflict.json", row);
  expect(run("--history", history)).toMatchObject({ code: 2, output: "" });
});

test("the five delivery decisions share the scheduled deadline and react to early signals", () => {
  const { run, policy, cwd } = fixture();
  const report: unknown = JSON.parse(run().output);
  for (const name of [
    "extraction",
    "concurrency",
    "provider-interface",
    "scheduled-recovery",
    "distribution-or-dashboard",
  ])
    expect(report).toMatchObject({
      reviews: { [name]: { status: "scheduled", since: "2026-12-30" } },
    });
  expect(JSON.parse(run("--second-consumer").output)).toMatchObject({
    reviews: { extraction: { status: "warning", since: "2026-12-29" } },
  });
  const before = fixture(Date.parse("2027-01-12"));
  expect(before.run("--release").code).toBe(0);
  expect(run("--second-consumer", "--record").code).toBe(0);
  copyFileSync(join(cwd, policy), join(before.cwd, policy));
  expect(before.run("--release").code).toBe(1);
  expect(fixture(Date.parse("2027-01-13")).run("--release").code).toBe(1);
});

test("an absent home preserves scheduled and overdue reviews", () => {
  const { run, policy, write } = fixture(now, true);
  write(policy, {
    ...defaults,
    reviews: { waiting: { decision: "open", opened: "2026-12-01" } },
  });
  const result = run("--release");
  expect(result.code).toBe(1);
  expect(JSON.parse(result.output)).toMatchObject({
    reviews: { waiting: { status: "overdue" } },
    evidence: { waiting: "insufficient" },
  });
});

test("only subsequent observed work on the same candidate counts as repeated", () => {
  const { cwd, write, run } = fixture();
  const history = join(cwd, "history");
  mkdirSync(history);
  const report = (): unknown => JSON.parse(run("--history", history).output);
  for (let i = 0; i < 20; i++)
    write("history/" + i + ".json", {
      ...sample(i),
      candidate: null,
      deterministicBuildMs: 90000,
    });
  expect(report()).toMatchObject({
    evidence: { caching: "insufficient", buildCaching: "insufficient" },
  });
  for (let i = 0; i < 20; i++) {
    const row = sample(i);
    const candidate = (i < 6 ? Math.floor(i / 2) : i)
      .toString(16)
      .padStart(64, "0");
    if (i > 5 || i % 2 === 0)
      row.jobs.forEach((j) => {
        j.durationMs = 10;
      });
    write("history/" + i + ".json", {
      ...row,
      candidate,
      deterministicBuildMs: 90000,
    });
  }
  for (let i = 20; i < 28; i++)
    write("history/" + i + ".json", { ...sample(i), candidate: null });
  const review = analyze(readHistory(history, now), defaults.thresholds);
  expect(
    review.readings.find((r) => r.metric === "buildCaching"),
  ).toMatchObject({ samples: 20, breaches: 3, triggered: false });
  const readings: unknown = expect.arrayContaining([
    expect.objectContaining({ metric: "caching", samples: 20, breaches: 3 }),
    expect.objectContaining({
      metric: "buildCaching",
      samples: 20,
      breaches: 3,
    }),
  ]);
  expect(report()).toMatchObject({
    evidence: { caching: "below", buildCaching: "below" },
    readings,
  });
});

test("the slowest shard contributes one suite observation per run and exclusive queue time is not independent work", () => {
  const { cwd, write, run, policy } = fixture();
  const history = join(cwd, "history");
  mkdirSync(history);
  write(policy, {
    ...defaults,
    thresholds: { ...defaults.thresholds, window: 2, breaches: 1 },
  });
  const report = (): unknown => JSON.parse(run("--history", history).output);
  const split = (i: number, fullJobs: number, testShards: number) => {
    const row = sample(i);
    const suite = row.jobs[1];
    if (!suite) throw Error();
    const jobs = Array.from({ length: testShards }, (_, n) => ({
      ...suite,
      shard: n + 1,
      durationMs: n === 0 ? 5000 : 65000,
      queueMs: 10,
    }));
    return {
      ...row,
      mode: "full",
      cohort: { ...row.cohort, fastJobs: undefined, fullJobs },
      testShards,
      jobs: [
        ...jobs,
        { ...suite, job: "loop-tests", durationMs: 1, queueMs: 70000 },
      ],
    };
  };
  write("history/1.json", split(1, 2, 2));
  write("history/2.json", split(2, 1, 2));
  write("history/3.json", split(3, 2, 4));
  expect(report()).toMatchObject({
    evidence: { sharding: "insufficient", waiting: "insufficient" },
  });
  write("history/4.json", split(4, 2, 2));
  const result = report();
  expect(result).toMatchObject({
    evidence: { sharding: "triggered", caching: "triggered", waiting: "below" },
  });
  const summary = z
    .object({
      readings: z.array(
        z.object({
          metric: z.string(),
          job: z.string().optional(),
          samples: z.number(),
          testShards: z.number().optional(),
          p95Ms: z.number().optional(),
        }),
      ),
    })
    .parse(result);
  expect(
    summary.readings.filter(
      (r) => r.job === "tests" && r.metric === "sharding" && r.samples === 2,
    ),
  ).toEqual([
    {
      metric: "sharding",
      job: "tests",
      samples: 2,
      testShards: 2,
      p95Ms: 65000,
    },
  ]);
});

test("avoidable work needs an earlier affected plan with matching workers and partitions", () => {
  const { cwd, write, run, policy } = fixture();
  write(policy, {
    ...defaults,
    thresholds: { ...defaults.thresholds, window: 1, breaches: 1 },
  });
  const history = join(cwd, "history");
  mkdirSync(history);
  const plan = (
    mode: string,
    minute: number,
    testShards: number,
    fullJobs: number,
  ) => {
    const row = sample(minute);
    const types =
      mode === "full"
        ? row.jobs[0]
        : {
            ...row.jobs[0],
            outcome: "not_affected",
            reason: "outside-scope",
            durationMs: 0,
            queueMs: 0,
          };
    const jobs = Array.from({ length: testShards }, (_, n) => ({
      ...row.jobs[1],
      shard: n + 1,
    }));
    write("history/" + mode + ".json", {
      ...row,
      mode,
      testShards,
      cohort: { ...row.cohort, fastJobs: undefined, fullJobs },
      jobs: [types, ...jobs],
    });
  };
  plan("full", 5, 4, 2);
  for (const [minute, shards, workers, expected] of [
    [4, 2, 2, "insufficient"],
    [5, 4, 2, "insufficient"],
    [4, 4, 1, "insufficient"],
    [4, 4, 2, "triggered"],
  ] as const) {
    plan("affected", minute, shards, workers);
    expect(JSON.parse(run("--history", history).output)).toMatchObject({
      evidence: { avoidableFull: expected },
    });
  }
});

test("denied local history warns without clearing a deadline or accepting invalid explicit input", () => {
  const { cwd, write, run, policy } = fixture();
  const home = fixture().cwd;
  const history = join(home, ".local/state/melian/ci");
  mkdirSync(history, { recursive: true });
  write(policy, {
    ...defaults,
    reviews: { waiting: { decision: "open", opened: "2026-12-01" } },
  });
  const path = join(history, "sample.json");
  writeFileSync(path, JSON.stringify(sample(1)));
  const clock = join(cwd, "clock.ts");
  const setup =
    "Date.now=()=>" + now + ";process.env.HOME=" + JSON.stringify(home) + ";";
  for (const [method, target] of [
    ["readdirSync", history],
    ["readFileSync", path],
  ]) {
    writeFileSync(
      clock,
      setup +
        `
     import fs from "node:fs";
     import {mock} from "bun:test";
     const read=fs.${method};
     mock.module("node:fs",()=>({...fs,${method}:(name,...args)=>{
       if(fs.realpathSync(name)===fs.realpathSync(${JSON.stringify(target)})) throw Object.assign(new Error("SENTINEL"),{code:"EACCES"});
       return read(name,...args);
     }}));
   `,
    );
    const result = run("--release");
    expect(result.error).toBe("Local metrics history unavailable\n");
    expect(result.code).toBe(1);
    expect(JSON.parse(result.output)).toMatchObject({
      reviews: { waiting: { status: "overdue" } },
      evidence: { waiting: "insufficient" },
    });
    expect(run("--history", history).code).toBe(2);
    const full = Bun.spawnSync(
      [
        process.execPath,
        "--no-install",
        "--no-env-file",
        "--preload",
        clock,
        "-e",
        `import { fullDiagnosis } from ${JSON.stringify(resolve(import.meta.dir, "doctor.ts"))};console.log(fullDiagnosis());`,
      ],
      { cwd, env: { HOME: home, PATH: "/usr/bin:/bin" } },
    );
    expect(full.exitCode).toBe(0);
    expect(JSON.parse(full.stdout.toString())).toMatchObject({
      releaseBlocked: true,
      evidence: { waiting: "insufficient" },
    });
  }
  writeFileSync(clock, setup);
  writeFileSync(path, "invalid");
  expect(run().code).toBe(2);
});

for (const extension of ["yml", "yaml"]) {
  test(
    "a pull request workflow in .github opens a durable merge queue review (" +
      extension +
      ")",
    () => {
      const { cwd, run, policy } = fixture();
      const directory = join(cwd, ".github/workflows");
      mkdirSync(directory, { recursive: true });
      const path = join(directory, "checks." + extension);
      writeFileSync(path, "on: [push, workflow_dispatch]\n");
      expect(JSON.parse(run().output)).toMatchObject({
        evidence: { mergeQueue: "waiting" },
      });
      writeFileSync(
        path,
        extension === "yml"
          ? "on:\n  pull_request:\n    branches: [develop]\n"
          : "on: [push, pull_request]\n",
      );
      expect(JSON.parse(run("--record").output)).toMatchObject({
        openings: ["mergeQueue"],
        evidence: { mergeQueue: "triggered" },
      });
      const clone = fixture(Date.parse("2027-01-12"));
      copyFileSync(join(cwd, policy), join(clone.cwd, policy));
      const result = clone.run("--release");
      expect(result.code).toBe(1);
      expect(JSON.parse(result.output)).toMatchObject({
        evidence: { mergeQueue: "waiting" },
        reviews: { mergeQueue: { status: "overdue", since: "2026-12-29" } },
      });
    },
  );
}
