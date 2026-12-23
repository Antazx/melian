import {
  copyFileSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "bun:test";
import { runTrial, runCacheTrials } from "./benchmark";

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

test("the command rejects missing, stale or divergent output without leaking worker data", () => {
  const root = mkdtempSync(join(tmpdir(), "melian-bench-test-"));
  try {
    const command = join(root, "benchmark.ts");
    copyFileSync("tools/ci/benchmark.ts", command);
    symlinkSync(resolve("tools/ci/manifest.ts"), join(root, "manifest.ts"));
    symlinkSync(resolve("node_modules"), join(root, "node_modules"));
    for (const mutation of [
      "process.exit(0)",
      "value.trial = crypto.randomUUID()",
      "value.shard = 1",
      "value.results.pop()",
      "value.results[0].output += ' '",
      "value.results[1] = value.results[0]",
    ]) {
      writeFileSync(
        join(root, "benchmark-worker.ts"),
        `
        import { readFileSync, writeFileSync } from "node:fs";
        console.error("SENTINEL");
        if (${JSON.stringify(mutation)} === "process.exit(0)") process.exit(0);
        await import(${JSON.stringify(resolve("tools/ci/benchmark-worker.ts"))});
        const path = process.argv[2];
        const value = JSON.parse(readFileSync(path, "utf8"));
        ${mutation};
        writeFileSync(path, JSON.stringify(value));
      `,
      );
      const result = Bun.spawnSync([
        process.execPath,
        "--no-install",
        "--no-env-file",
        command,
      ]);
      expect(result.exitCode).toBe(1);
      expect(result.stdout.toString()).toBe("");
      expect(result.stderr.toString().trim()).toBe(
        "ci:benchmark invalid evidence",
      );
    }
  } finally {
    rmSync(root, { recursive: true });
  }
});
