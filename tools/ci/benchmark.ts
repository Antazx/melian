import { lstatSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { availableParallelism, totalmem, tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { currentCandidate } from "./manifest";

const repetitions = 10;

type Shards = 1 | 2 | 4;
type Policy = "static" | "hypothetical";
type Scenario =
  | { policy: "none"; phase: "uncached" | "changed"; shards: Shards }
  | { policy: Policy; phase: "cold" | "warm" | "invalidated"; shards: 1 };
type Sample = Scenario & {
  isolatedWorkers: number;
  jobs: number;
  hits: number;
  wallMs: number;
  cpuUs: number;
  sumPeakBytes: number;
};

function changedInputs(phase: Scenario["phase"]): boolean {
  return phase === "changed" || phase === "invalidated";
}

async function measure(root: string, scenario: Scenario): Promise<Sample> {
  const { shards, policy, phase } = scenario;
  const changed = changedInputs(phase);
  const trial = crypto.randomUUID();
  const start = performance.now();
  const workers = Array.from({ length: shards }, async (_, shard) => {
    const cwd = shards === 1 ? root : mkdtempSync(join(root, "shard-"));
    const child = Bun.spawn(
      [
        process.execPath,
        "--no-install",
        "--no-env-file",
        join(import.meta.dir, "benchmark-worker.ts"),
        trial,
        String(shard),
        String(shards),
        policy,
        changed ? "1" : "0",
      ],
      {
        cwd,
        env: { HOME: cwd, TMPDIR: cwd, PATH: "/usr/bin:/bin" },
        stdout: "ignore",
        stderr: "ignore",
        timeout: 10_000,
        killSignal: "SIGKILL",
      },
    );
    if ((await child.exited) !== 0 || child.signalCode) throw Error();
    const usage = child.resourceUsage();
    if (!usage?.maxRSS || !usage.cpuTime.total) throw Error();

    // Independent closed-form oracle binds every output and hit to its worker.
    const results = [];
    for (let job = 0; job < 8; job++) {
      if (job % shards !== shard) continue;
      const size = (changed ? 12_000_001 : 12_000_000) + job;
      const build = job % 2 === 0;
      const hit = phase === "warm" && (build || policy === "hypothetical");
      const output = JSON.stringify({
        job,
        size,
        sum: (size * (size + 1)) / 2,
        outcome: build ? "built" : "passed",
      });
      results.push({ hit, output });
    }
    const expected = Buffer.from(JSON.stringify({ trial, shard, results }));
    const file = join(cwd, trial);
    const stat = lstatSync(file);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size !== expected.length ||
      !readFileSync(file).equals(expected)
    )
      throw Error();
    return {
      cpuUs: Number(usage.cpuTime.total),
      peak: usage.maxRSS,
      hits: results.filter((row) => row.hit).length,
    };
  });
  const samples = await Promise.allSettled(workers);
  let cpuUs = 0;
  let sumPeakBytes = 0;
  let hits = 0;
  for (const sample of samples) {
    if (sample.status !== "fulfilled") throw Error("invalid evidence");
    cpuUs += sample.value.cpuUs;
    sumPeakBytes += sample.value.peak;
    hits += sample.value.hits;
  }
  return {
    ...scenario,
    isolatedWorkers: samples.length,
    jobs: 8,
    hits,
    wallMs: performance.now() - start,
    cpuUs,
    sumPeakBytes,
  };
}

export async function runTrial(
  shards: Shards,
  phase: "uncached" | "changed" = "uncached",
): Promise<Sample> {
  const root = mkdtempSync(join(tmpdir(), "melian-bench-"));
  try {
    return await measure(root, { shards, policy: "none", phase });
  } finally {
    rmSync(root, { recursive: true });
  }
}

export async function runCacheTrials(policy: Policy): Promise<Sample[]> {
  const root = mkdtempSync(join(tmpdir(), "melian-bench-"));
  try {
    const samples = [];
    for (const phase of ["cold", "warm", "invalidated"] as const) {
      samples.push(await measure(root, { shards: 1, phase, policy }));
    }
    return samples;
  } finally {
    rmSync(root, { recursive: true });
  }
}

function summarize(samples: Sample[]) {
  const groups = Map.groupBy(samples, (row) =>
    [row.shards, row.policy, row.phase].join("-"),
  );
  if (groups.size !== 10) throw Error();
  function percentile(
    rows: Sample[],
    key: "wallMs" | "cpuUs" | "sumPeakBytes",
    q: number,
  ) {
    const values = rows.map((row) => row[key]).sort((a, b) => a - b);
    const value = values[Math.ceil(values.length * q) - 1];
    if (value === undefined) throw Error();
    return value;
  }
  return Array.from(groups.values(), (rows) => {
    const first = rows[0];
    if (!first || rows.length !== repetitions) throw Error();
    const { shards, policy, phase, jobs, hits, isolatedWorkers } = first;
    const changed = changedInputs(phase);
    const baseline = groups.get(changed ? "1-none-changed" : "1-none-uncached");
    if (!baseline) throw Error();
    const p50Ms = percentile(rows, "wallMs", 0.5);
    return {
      shards,
      policy,
      phase,
      jobs,
      hits,
      isolatedWorkers,
      repetitions: rows.length,
      p50Ms,
      p95Ms: percentile(rows, "wallMs", 0.95),
      deltaP50Ms: p50Ms - percentile(baseline, "wallMs", 0.5),
      p50CpuUs: percentile(rows, "cpuUs", 0.5),
      p50SumPeakBytes: percentile(rows, "sumPeakBytes", 0.5),
    };
  });
}

function platform() {
  return {
    location: process.env["GITHUB_ACTIONS"] === "true" ? "hosted" : "local",
    execution: z
      .enum(["native", "emulated", "unknown"])
      .parse(process.env["MELIAN_EXECUTION"] ?? "unknown"),
    os: process.platform,
    arch: process.arch,
    bun: Bun.version,
    cpus: availableParallelism(),
    memoryBytes: totalmem(),
  };
}

export async function compare(
  trial: typeof runTrial,
  cache: typeof runCacheTrials,
): Promise<{
  platform: ReturnType<typeof platform>;
  samples: Sample[];
  summary: ReturnType<typeof summarize>;
}> {
  const host = platform();
  const samples: Sample[] = [];
  const variants = [1, 2, 4, "changed", "static", "hypothetical"] as const;
  for (let round = 0; round < repetitions; round++) {
    const offset = round % variants.length;
    for (const variant of [
      ...variants.slice(offset),
      ...variants.slice(0, offset),
    ]) {
      if (typeof variant === "number") samples.push(await trial(variant));
      else if (variant === "changed") samples.push(await trial(1, "changed"));
      else samples.push(...(await cache(variant)));
    }
  }
  return { platform: host, summary: summarize(samples), samples };
}

if (import.meta.main) {
  try {
    const candidate = currentCandidate(null);
    const report = await compare(runTrial, runCacheTrials);
    if (!isDeepStrictEqual(candidate, currentCandidate(null))) throw Error();
    console.log(
      JSON.stringify({
        version: 1,
        workload: "synthetic",
        candidate,
        ...report,
      }),
    );
  } catch {
    console.error("ci:benchmark invalid evidence");
    process.exitCode = 1;
  }
}
