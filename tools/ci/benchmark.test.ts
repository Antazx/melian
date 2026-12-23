import {
  existsSync,
  readFileSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "bun:test";
import { z } from "zod";
import { compare, runTrial, runCacheTrials } from "./benchmark";

test("four isolated workers produce every expected synthetic output", async () => {
  const sample = await runTrial(4);
  expect(sample).toMatchObject({
    shards: 4,
    isolatedWorkers: 4,
    jobs: 8,
    hits: 0,
  });
  expect(sample.wallMs).toBeGreaterThan(0);
  expect(sample.cpuUs).toBeGreaterThan(0);
  expect(sample.sumPeakBytes).toBeGreaterThan(0);
});

test("only the hypothetical warm cache reuses synthetic test results", async () => {
  for (const [policy, warmHits] of [
    ["static", 4],
    ["hypothetical", 8],
  ] as const) {
    const samples = await runCacheTrials(policy);
    expect(samples.map(({ phase, hits }) => [phase, hits])).toEqual([
      ["cold", 0],
      ["warm", warmHits],
      ["invalidated", 0],
    ]);
    expect(samples.every(({ jobs }) => jobs === 8)).toBe(true);
  }
});

// Exercise the complete command on a disposable, smaller workload. No test
// switches or alternative timing sources are accepted by the shipping CLI.
function runFixture(workerTail = "", timeout = 10_000) {
  const root = mkdtempSync(join(tmpdir(), "melian-bench-test-"));
  try {
    const source = (name: string) =>
      readFileSync(join(import.meta.dir, name), "utf8")
        .replaceAll("12_000_000", "100")
        .replaceAll("12_000_001", "101");
    const command = join(root, "benchmark.ts");
    writeFileSync(
      command,
      source("benchmark.ts")
        .replace("const repetitions = 10;", "const repetitions = 3;")
        .replace("timeout: 10_000,", "timeout: " + timeout + ","),
    );
    symlinkSync(resolve("tools/ci/manifest.ts"), join(root, "manifest.ts"));
    symlinkSync(resolve("node_modules"), join(root, "node_modules"));
    // Keep tool symlinks and worker evidence outside the candidate tree.
    const cwd = mkdtempSync(join(root, "candidate-"));
    const run = (...args: string[]) =>
      Bun.spawnSync(args, {
        cwd,
        env: {
          HOME: root,
          TMPDIR: root,
          PATH: "/usr/bin:/bin",
          GIT_CONFIG_NOSYSTEM: "1",
          MELIAN_COVERAGE_BASE: "unrelated-to-this-laboratory",
        },
      });
    writeFileSync(join(cwd, "input"), "synthetic");
    expect(run("git", "init", "-q").exitCode).toBe(0);
    expect(run("git", "add", "input").exitCode).toBe(0);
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
    const marker = join(root, "worker-ready");
    const ready = workerTail
      ? `writeFileSync(${JSON.stringify(marker)}, "ready");`
      : "";
    writeFileSync(
      join(root, "benchmark-worker.ts"),
      [source("benchmark-worker.ts"), ready, workerTail].join("\n"),
    );
    const result = run(
      process.execPath,
      "--no-install",
      "--no-env-file",
      command,
    );
    if (workerTail) expect(existsSync(marker)).toBe(true);
    return result;
  } finally {
    rmSync(root, { recursive: true });
  }
}

test("the command rejects missing, stale or divergent output without leaking worker data", () => {
  for (const mutation of [
    "unlinkSync(path); process.exit(0)",
    "value.trial = crypto.randomUUID()",
    "value.shard = 1",
    "value.results.pop()",
    "value.results[0].output += ' '",
    "value.results[1] = value.results[0]",
  ]) {
    const result = runFixture(`
      import { unlinkSync } from "node:fs";
      console.error("SENTINEL");
      const path = process.argv[2];
      const value = JSON.parse(readFileSync(path, "utf8"));
      ${mutation};
      writeFileSync(path, JSON.stringify(value));
    `);
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toBe("");
    expect(result.stderr.toString().trim()).toBe(
      "ci:benchmark invalid evidence",
    );
  }
});

test("a worker cannot ignore its deadline and return a late success", () => {
  const result = runFixture(
    `
    if (process.argv[4] === "1" && process.argv[5] === "none" && process.argv[6] === "0") {
      process.on("SIGTERM", () => {});
      await Bun.sleep(450);
    }
  `,
    250,
  );
  expect(result.exitCode).toBe(1);
  expect(result.stdout.toString()).toBe("");
  expect(result.stderr.toString().trim()).toBe("ci:benchmark invalid evidence");
});

test("the command reports all comparisons against the matching serial input", () => {
  const result = runFixture();
  expect(result.exitCode).toBe(0);
  const stdout = result.stdout.toString();
  expect(stdout).not.toContain("/");
  const sample = z.strictObject({
    policy: z.string(),
    phase: z.string(),
    shards: z.int(),
    isolatedWorkers: z.int(),
    jobs: z.literal(8),
    hits: z.int(),
    wallMs: z.number().positive(),
    cpuUs: z.int().positive(),
    sumPeakBytes: z.int().positive(),
  });
  const report = z
    .object({
      version: z.literal(1),
      workload: z.literal("synthetic"),
      candidate: z.object({ coverageBase: z.null() }),
      summary: z.array(z.unknown()).length(10),
      samples: z.array(sample).length(30),
    })
    .parse(JSON.parse(stdout));
  function timings(shards: number, policy: string, phase: string) {
    const rows = report.samples.filter(
      (row) =>
        row.shards === shards && row.policy === policy && row.phase === phase,
    );
    expect(rows).toHaveLength(3);
    const sorted = rows.map((row) => row.wallMs).sort((a, b) => a - b);
    const median = sorted[1];
    if (median === undefined) throw Error();
    return { rows, median, slowest: Math.max(...sorted) };
  }
  const original = timings(1, "none", "uncached").median;
  const changed = timings(1, "none", "changed").median;
  for (const [shards, policy, phase, hits, control] of [
    [1, "none", "uncached", 0, original],
    [2, "none", "uncached", 0, original],
    [4, "none", "uncached", 0, original],
    [1, "none", "changed", 0, changed],
    [1, "static", "cold", 0, original],
    [1, "static", "warm", 4, original],
    [1, "static", "invalidated", 0, changed],
    [1, "hypothetical", "cold", 0, original],
    [1, "hypothetical", "warm", 8, original],
    [1, "hypothetical", "invalidated", 0, changed],
  ] as const) {
    const { rows, median, slowest } = timings(shards, policy, phase);
    expect(
      rows.every((row) => row.hits === hits && row.isolatedWorkers === shards),
    ).toBe(true);
    expect(report.summary).toContainEqual({
      shards,
      policy,
      phase,
      jobs: 8,
      hits,
      isolatedWorkers: shards,
      repetitions: 3,
      p50Ms: median,
      p95Ms: slowest,
      deltaP50Ms: median - control,
      p50CpuUs: rows.map((row) => row.cpuUs).sort((a, b) => a - b)[1],
      p50SumPeakBytes: rows
        .map((row) => row.sumPeakBytes)
        .sort((a, b) => a - b)[1],
    });
  }
});

test("ten rounds retain the lower median, tail and changed-input control", async () => {
  const common = {
    jobs: 8,
    hits: 0,
    cpuUs: 5,
    sumPeakBytes: 100,
    isolatedWorkers: 1,
  };
  let round = 0;
  const report = await compare(
    (shards, phase = "uncached") =>
      Promise.resolve({
        ...common,
        policy: "none",
        phase,
        shards,
        isolatedWorkers: shards,
        wallMs: phase === "changed" ? 100 : 50,
      }),
    (policy) => {
      if (policy === "static") round++;
      return Promise.resolve([
        { ...common, shards: 1, policy, phase: "cold", wallMs: 40 },
        {
          ...common,
          shards: 1,
          policy,
          phase: "warm",
          hits: policy === "static" ? 4 : 8,
          wallMs: 20,
        },
        {
          ...common,
          shards: 1,
          policy,
          phase: "invalidated",
          wallMs: 100 + round,
        },
      ]);
    },
  );
  expect(report.samples).toHaveLength(100);
  expect(
    report.summary.find(
      (row) => row.policy === "static" && row.phase === "invalidated",
    ),
  ).toMatchObject({
    repetitions: 10,
    p50Ms: 105,
    p95Ms: 110,
    deltaP50Ms: 5,
  });
});
