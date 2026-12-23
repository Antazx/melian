import {
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism } from "node:os";
import { isAbsolute, join, sep } from "node:path";
import { z } from "zod";
import { fullCommands } from "./commands";
import { products, type evidence } from "./manifest";

const count = z.int().nonnegative();
const job = z
  .strictObject({
    job: z.enum([...fullCommands.map(([name]) => name), ...products]),
    outcome: z.enum([
      "passed",
      "failed",
      "cached",
      "flaky",
      "not_affected",
      "intentionally_skipped",
      "infrastructure_failure",
    ]),
    reason: z.enum([
      "completed",
      "nonzero-exit",
      "required-capability-missing",
      "empty-suite",
      "cache-hit",
      "outside-scope",
      "never-introduced",
      "retry-passed",
      "missing-runtime",
      "invalid-report",
      "interrupted",
    ]),
    durationMs: count,
    queueMs: count,
    cpuUs: count.nullable(),
    peakBytes: count.nullable(),
    discovered: count.nullable(),
    executed: count.nullable(),
    skipped: count.nullable(),
  })
  .refine((row) => {
    const allowed = {
      passed: ["completed"],
      failed: ["nonzero-exit", "required-capability-missing", "empty-suite"],
      cached: ["cache-hit"],
      flaky: ["retry-passed"],
      not_affected: ["outside-scope"],
      intentionally_skipped: ["never-introduced"],
      infrastructure_failure: [
        "missing-runtime",
        "invalid-report",
        "interrupted",
      ],
    };
    if (!allowed[row.outcome].includes(row.reason)) return false;
    if (row.discovered === null)
      return row.executed === null && row.skipped === null;
    if (row.executed === null || row.skipped === null) return false;
    if (row.outcome === "cached")
      return row.executed === 0 && row.skipped <= row.discovered;
    if (
      row.outcome === "not_affected" ||
      row.outcome === "intentionally_skipped"
    )
      return false;
    return row.discovered === row.executed + row.skipped;
  });
export const measurement = z.strictObject({
  version: z.literal(1),
  run: z.uuid(),
  candidate: z.string().regex(/^[a-f0-9]{64}$/),
  recordedAt: z.iso.datetime(),
  cohort: z.strictObject({
    location: z.enum(["local", "hosted"]),
    execution: z.enum(["native", "emulated", "unknown"]),
    os: z.enum(["darwin", "linux"]),
    arch: z.enum(["arm64", "x64"]),
    bun: z.string().regex(/^\d+\.\d+\.\d+$/),
    cpus: z.int().positive(),
  }),
  mode: z.enum(["full", "affected"]),
  durationMs: count,
  jobs: z
    .array(job)
    .min(1)
    .refine((rows) => new Set(rows.map((r) => r.job)).size === rows.length),
});
export type Measurement = z.infer<typeof measurement>;

export function historyDirectory(): string | undefined {
  const home = process.env["HOME"];
  if (!home || !isAbsolute(home)) return;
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
  record: z.infer<typeof evidence>,
  queueMs: number,
  usage: Usage,
): JobMeasurement {
  const { job, outcome, reason, durationMs, counts } = record;
  const discovered = counts
    ? counts.passed + counts.failed + counts.skipped
    : null;
  let executed = counts ? counts.passed + counts.failed : null;
  if (outcome === "cached" && counts) executed = 0;
  return {
    job,
    outcome,
    reason,
    durationMs,
    queueMs,
    ...usage,
    discovered,
    executed,
    skipped: counts?.skipped ?? null,
  };
}

export function recordMetrics(
  directory: string,
  run: string,
  revision: z.infer<typeof evidence>["candidate"],
  mode: Measurement["mode"],
  durationMs: number,
  jobs: JobMeasurement[],
): void {
  const location =
    process.env["GITHUB_ACTIONS"] === "true" ? "hosted" : "local";
  const sample = measurement.parse({
    version: 1,
    run,
    candidate: Bun.SHA256.hash(JSON.stringify(revision), "hex"),
    recordedAt: new Date().toISOString(),
    mode,
    durationMs,
    jobs,
    cohort: {
      location,
      execution: process.env["MELIAN_EXECUTION"] ?? "unknown",
      os: process.platform,
      arch: process.arch,
      bun: Bun.version,
      cpus: availableParallelism(),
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
