import { z } from "zod";
import { testSuite } from "./manifest";
import { avoidable, comparisonKey, history, type Measurement } from "./metrics";

const limit = z.int().positive();
export const thresholds = z
  .strictObject({
    window: limit,
    breaches: limit,
    suiteP95Ms: limit,
    repeatMs: limit,
    waitingMs: limit,
    typesMs: limit,
  })
  .refine((t) => t.breaches <= t.window);

export const metrics = z.enum([
  "sharding",
  "types",
  "waiting",
  "caching",
  "modelCaching",
  "selectorMiss",
  "avoidableFull",
  "buildCaching",
]);
type Metric = z.infer<typeof metrics>;
type Reading = {
  metric: Metric;
  samples: number;
  breaches: number;
  triggered: boolean;
  cohort: Measurement["cohort"];
  mode: Measurement["mode"];
  job?: string;
  p95Ms?: number;
};

function successful(row: Measurement) {
  return (
    (!row.gate || row.gate === "passed") &&
    row.jobs.every(
      (j) => !["failed", "infrastructure_failure", "flaky"].includes(j.outcome),
    )
  );
}

type Evidence = Record<
  string,
  "waiting" | "triggered" | "below" | "insufficient"
>;

function repetitions(
  rows: Measurement[],
  duration: (row: Measurement) => number | undefined,
) {
  const first = new Map<string, number>();
  const values: number[] = [];
  for (const row of rows.toReversed()) {
    const ms = duration(row);
    if (row.candidate === null || ms === undefined) continue;
    const before = first.get(row.candidate);
    const timestamp = Date.parse(row.recordedAt);
    values.push(before !== undefined && before < timestamp ? ms : 0);
    if (before === undefined) first.set(row.candidate, timestamp);
  }
  return values.reverse();
}

export function analyze(
  folder: string | undefined,
  limits: z.infer<typeof thresholds>,
): { evidence: Evidence; readings: Reading[] } {
  const groups = new Map<string, Measurement[]>();
  const paired = new Map<string, Measurement[]>();
  const candidateKey = (row: Measurement) =>
    JSON.stringify([row.cohort, row.candidate]);
  for (const row of history(folder, Date.now())) {
    if (
      row.gate === "invalid_evidence" ||
      row.gate === "infrastructure_failure"
    )
      continue;
    if (row.mode === "affected" && successful(row)) {
      const key = candidateKey(row);
      const pairs = paired.get(key) ?? [];
      pairs.push(row);
      paired.set(key, pairs);
    }
    const key = comparisonKey(row);
    const peers = groups.get(key) ?? [];
    peers.push(row);
    groups.set(key, peers);
  }
  const readings: Reading[] = [];
  for (const rows of groups.values()) {
    const current = rows[0];
    if (!current) continue;
    const { cohort, mode } = current;
    const recent = rows.slice(0, limits.window);
    function measure(
      metric: Metric,
      observations: number[],
      threshold: number,
      job?: string,
    ) {
      const values = observations.slice(0, limits.window);
      const samples = values.length;
      const breaches = values.filter((value) => value > threshold).length;
      const reading: Reading = {
        metric,
        samples,
        breaches,
        triggered: samples === limits.window && breaches >= limits.breaches,
        cohort,
        mode,
      };
      if (job) reading.job = job;
      if (metric === "sharding" && samples === limits.window) {
        const p95 = values.toSorted((a, b) => a - b)[
          Math.ceil(samples * 0.95) - 1
        ];
        if (p95 === undefined) throw Error();
        reading.p95Ms = p95;
        reading.triggered = p95 > threshold;
      }
      readings.push(reading);
    }
    const comparisons = rows
      .flatMap((row) =>
        row.selectorMiss === undefined ? [] : [row.selectorMiss],
      )
      .slice(0, limits.window);
    if (comparisons.length) {
      const breaches = comparisons.filter(Boolean).length;
      readings.push({
        metric: "selectorMiss",
        samples: comparisons.length,
        breaches,
        triggered: breaches > 0,
        cohort,
        mode,
      });
    }
    if (!successful(current)) continue;
    const downloads = rows.flatMap((row) => row.modelDownloads ?? []);
    if (downloads.length) measure("modelCaching", downloads, 0);
    if (mode === "full") {
      const estimates = rows.flatMap((row) => {
        const matches =
          paired
            .get(candidateKey(row))
            ?.filter(
              (other) =>
                Date.parse(other.recordedAt) <= Date.parse(row.recordedAt),
            ) ?? [];
        return avoidable(row, matches) ?? [];
      });
      if (estimates.length) measure("avoidableFull", estimates, 0);
    }
    const builds = repetitions(rows, (row) => row.deterministicBuildMs);
    if (builds.length) measure("buildCaching", builds, limits.repeatMs);
    measure(
      "waiting",
      recent.map((r) => Math.max(...r.jobs.map((j) => j.queueMs))),
      limits.waitingMs,
    );
    for (const job of current.jobs) {
      if (job.outcome !== "passed") continue;
      const duration = (row: Measurement) =>
        row.jobs.find((other) => other.job === job.job)?.durationMs;
      const times = recent.flatMap((row) => duration(row) ?? []);
      if (job.job in testSuite) {
        measure("sharding", times, limits.suiteP95Ms, job.job);
        const repeated = repetitions(rows, duration);
        measure("caching", repeated, limits.repeatMs, job.job);
      }
      if (job.job === "types" || job.job === "loop-types")
        measure("types", times, limits.typesMs, job.job);
    }
  }
  const evidence: Evidence = {};
  for (const name of metrics.options) {
    const matches = readings.filter((r) => r.metric === name);
    evidence[name] = "insufficient";
    if (
      matches.some(
        (r) => name === "selectorMiss" || r.samples === limits.window,
      )
    )
      evidence[name] = "below";
    if (matches.some((r) => r.triggered)) evidence[name] = "triggered";
  }
  return { evidence, readings };
}
