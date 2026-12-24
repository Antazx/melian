import {
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { availableParallelism } from "node:os";
import { isAbsolute, join, sep } from "node:path";
import { z } from "zod";
import {
  jobName,
  jobResult,
  products,
  testSuite,
  type evidence,
  type Verdict,
} from "./manifest";

const count = z.int().nonnegative();
const jobMeasurement = jobResult({
  job: jobName,
  shard: z.int().min(1).max(4).optional(),
  durationMs: count,
  queueMs: count,
  cpuUs: count.nullable(),
  peakBytes: count.nullable(),
  discovered: count.nullable(),
  executed: count.nullable(),
  skipped: count.nullable(),
}).refine((row) => {
  const { outcome, reason, discovered, executed, skipped } = row;
  if (
    row.shard !== undefined &&
    (row.job !== "tests" || outcome === "not_affected")
  )
    return false;
  const isProduct = products.some((product) => product === row.job);
  if (!isProduct && outcome === "intentionally_skipped") return false;
  if (row.job === "static-demo" && outcome !== "intentionally_skipped")
    return false;
  if (
    (outcome === "not_affected" || outcome === "intentionally_skipped") &&
    (row.queueMs !== 0 || row.cpuUs !== null || row.peakBytes !== null)
  )
    return false;
  if (reason === "coverage-below-target" && row.job !== "tests") return false;
  const suite = row.job in testSuite;
  if (!suite && (reason === "empty-suite" || reason === "invalid-report"))
    return false;
  if (
    !suite ||
    outcome === "not_affected" ||
    outcome === "infrastructure_failure" ||
    reason === "required-capability-missing"
  ) {
    return discovered === null && executed === null && skipped === null;
  }
  if (discovered === null || executed === null || skipped === null)
    return false;
  if (outcome === "cached") return executed === 0 && skipped < discovered;
  return (
    discovered === executed + skipped &&
    (executed > 0 || reason === "empty-suite")
  );
});
// Indexed by the documented ci:gate exit codes.
export const gateDecisions = [
  "passed",
  "failed",
  "infrastructure_failure",
  "flaky",
  "invalid_evidence",
] as const;
export const measurement = z
  .strictObject({
    version: z.literal(1),
    run: z.uuid(),
    candidate: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
    recordedAt: z.iso.datetime(),
    cohort: z.strictObject({
      location: z.enum(["local", "hosted"]),
      execution: z.enum(["native", "emulated", "unknown"]),
      os: z.enum(["darwin", "linux"]),
      arch: z.enum(["arm64", "x64"]),
      bun: z.string().regex(/^\d+\.\d+\.\d+$/),
      cpus: z.int().positive(),
      fastJobs: z.int().min(1).max(4).optional(),
      fullJobs: z.int().min(1).max(4).optional(),
    }),
    mode: z.enum(["fast", "full", "affected"]),
    gate: z.enum(gateDecisions).optional(),
    modelDownloads: count.optional(),
    selectorMiss: z.boolean().optional(),
    deterministicBuildMs: count.optional(),
    durationMs: count,
    testShards: z.literal([2, 4]).optional(),
    jobs: z.array(jobMeasurement).min(1),
  })
  .refine(({ jobs, testShards }) => {
    const tests = jobs.filter((row) => row.job === "tests");
    const others = jobs.filter((row) => row.job !== "tests");
    if (new Set(others.map((row) => row.job)).size !== others.length)
      return false;
    if (testShards === undefined)
      return tests.length <= 1 && tests[0]?.shard === undefined;
    return (
      tests.length === testShards &&
      tests.every((_, index) => tests.some((row) => row.shard === index + 1))
    );
  })
  .refine((sample) => sample.mode === "fast" || sample.candidate !== null)
  .refine(({ mode, cohort, jobs }) =>
    mode === "fast"
      ? cohort.fullJobs === undefined &&
        jobs.every((row) => row.shard === undefined)
      : cohort.fastJobs === undefined,
  )
  .refine(({ mode, gate, jobs, cohort }) => {
    if (
      mode === "fast" &&
      jobs.some((row) => row.reason === "coverage-below-target")
    )
      return false;
    if (gate === undefined) return true;
    if (mode === "fast") return false;
    // The gate can reject its inputs or fail to start independently of job results.
    if (gate === "invalid_evidence" || gate === "infrastructure_failure")
      return true;
    if (new Set(jobs.map((row) => row.job)).size !== jobName.options.length)
      return false;
    const outcomes = new Set(jobs.map((row) => row.outcome));
    if (
      jobs.some(
        (row) =>
          row.outcome === "cached" &&
          (mode !== "full" ||
            row.job !== "loop-format" ||
            cohort.location !== "local"),
      ) ||
      jobs.some(
        (row) =>
          row.outcome === "not_affected" &&
          (mode !== "affected" || row.job === "docs"),
      ) ||
      outcomes.has("infrastructure_failure")
    )
      return false;
    if (gate === "failed") return outcomes.has("failed");
    // A diagnostic retry can turn an original failure into a flaky decision.
    if (gate === "flaky")
      return outcomes.has("flaky") || outcomes.has("failed");
    return !outcomes.has("failed") && !outcomes.has("flaky");
  });
export type Measurement = z.infer<typeof measurement>;

export function readMeasurement(path: string): Measurement {
  if (!lstatSync(path).isFile()) throw Error();
  return measurement.parse(JSON.parse(readFileSync(path, "utf8")));
}

export function history(
  folder: string | undefined,
  through: number,
): Measurement[] {
  const unique = new Map<string, Measurement>();
  if (!folder || !existsSync(folder)) return [];
  for (const name of readdirSync(folder)) {
    if (!name.endsWith(".json")) continue;
    const row = readMeasurement(join(folder, name));
    if (Date.parse(row.recordedAt) > through) continue;
    const previous = unique.get(row.run);
    if (previous && !isDeepStrictEqual(previous, row)) throw Error();
    unique.set(row.run, row);
  }
  return [...unique.values()].sort(
    (a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt),
  );
}

export function comparisonKey(row: Measurement): string {
  const scope = row.jobs
    .filter((job) => job.outcome !== "not_affected")
    .map((job) => [job.job, job.shard, job.outcome].join(":"))
    .sort();
  return JSON.stringify([
    row.cohort,
    row.mode,
    row.gate,
    row.testShards,
    scope,
  ]);
}

export function historyDirectory(): string | undefined {
  const home = process.env["HOME"];
  if (!home || !isAbsolute(home) || !existsSync(home)) return;
  const root = realpathSync(".");
  let dir = realpathSync(home);
  for (const part of [".local", "state", "melian", "ci"]) {
    dir = join(dir, part);
    if (dir === root || dir.startsWith(root + sep)) return;
    if (existsSync(dir) && !lstatSync(dir).isDirectory()) return;
  }
  return dir;
}

export type Usage = { cpuUs: number | null; peakBytes: number | null };
export type JobMeasurement = Measurement["jobs"][number];
export function observed(
  record: Verdict & Pick<z.infer<typeof evidence>, "job" | "durationMs">,
  queueMs: number,
  usage: Usage,
  shard?: number,
): JobMeasurement {
  const { job, outcome, reason, durationMs, counts } = record;
  const discovered = counts
    ? counts.passed + counts.failed + counts.skipped
    : null;
  let executed = counts ? counts.passed + counts.failed : null;
  if (outcome === "cached" && counts) executed = 0;
  return jobMeasurement.parse({
    job,
    shard,
    outcome,
    reason,
    durationMs,
    queueMs,
    ...usage,
    discovered,
    executed,
    skipped: counts?.skipped ?? null,
  });
}

export function recordMetrics(
  directory: string,
  run: string,
  revision: z.infer<typeof evidence>["candidate"] | null,
  validation:
    | { mode: "fast"; fastJobs: number }
    | {
        mode: "full" | "affected";
        fullJobs: number;
        testShards: number | undefined;
        gate: (typeof gateDecisions)[number];
      },
  durationMs: number,
  jobs: JobMeasurement[],
): void {
  const location =
    process.env["GITHUB_ACTIONS"] === "true" ? "hosted" : "local";
  const sample = measurement.parse({
    version: 1,
    run,
    candidate: revision
      ? Bun.SHA256.hash(JSON.stringify(revision), "hex")
      : null,
    recordedAt: new Date().toISOString(),
    mode: validation.mode,
    gate: validation.mode === "fast" ? undefined : validation.gate,
    testShards: validation.mode === "fast" ? undefined : validation.testShards,
    durationMs,
    jobs,
    cohort: {
      location,
      execution: process.env["MELIAN_EXECUTION"] ?? "unknown",
      os: process.platform,
      arch: process.arch,
      bun: Bun.version,
      cpus: availableParallelism(),
      fastJobs: validation.mode === "fast" ? validation.fastJobs : undefined,
      fullJobs: validation.mode === "fast" ? undefined : validation.fullJobs,
    },
  });
  const data = JSON.stringify(sample) + "\n";
  const options = { flag: "wx", mode: 0o600 };
  writeFileSync(directory + ".metrics.json", data, options);
  console.log("Metrics: " + directory + ".metrics.json");
  if (location === "hosted") return;
  try {
    const path = historyDirectory();
    if (!path) throw Error();
    mkdirSync(path, { recursive: true, mode: 0o700 });
    writeFileSync(join(path, sample.run + ".json"), data, options);
  } catch {
    console.warn("Local metrics history unavailable");
  }
}

export function pairingKey(row: Measurement): string {
  return JSON.stringify([row.cohort, row.candidate, row.testShards]);
}

// A paired selection can estimate avoidable job time, never elapsed time saved.
export function avoidable(
  current: Measurement,
  history: Measurement[],
): number | null {
  if (current.mode !== "full" || current.gate === "invalid_evidence")
    return null;
  const key = pairingKey(current);
  const paired = history.filter(
    (row) =>
      pairingKey(row) === key &&
      Date.parse(row.recordedAt) < Date.parse(current.recordedAt) &&
      row.mode === "affected" &&
      row.gate !== "invalid_evidence",
  );
  if (!paired.length) return null;
  return current.jobs
    .filter((job) =>
      paired.every((row) =>
        row.jobs.some(
          (other) => other.job === job.job && other.outcome === "not_affected",
        ),
      ),
    )
    .reduce((sum, job) => sum + job.durationMs, 0);
}
