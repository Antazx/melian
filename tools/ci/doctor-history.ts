import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { testSuite } from "./manifest";
import { avoidable, measurement, type Measurement } from "./metrics";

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

function load(folder: string | undefined) {
  const unique = new Map<string, Measurement>();
  if (folder && existsSync(folder))
    for (const file of readdirSync(folder)) {
      if (!file.endsWith(".json")) continue;
      const path = join(folder, file);
      if (!lstatSync(path).isFile()) throw Error();
      const row = measurement.parse(JSON.parse(readFileSync(path, "utf8")));
      const previous = unique.get(row.run);
      if (previous && !isDeepStrictEqual(previous, row)) throw Error();
      if (Date.parse(row.recordedAt) <= Date.now()) unique.set(row.run, row);
    }
  return [...unique.values()].sort(
    (a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt),
  );
}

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

export function analyze(
  folder: string | undefined,
  limits: z.infer<typeof thresholds>,
) {
  const groups = new Map<string, Measurement[]>();
  const paired = new Map<string, Measurement[]>();
  const candidateKey = (row: Measurement) =>
    JSON.stringify([row.cohort, row.candidate]);
  for (const row of load(folder)) {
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
    const scope = row.jobs.map((j) => j.job + ":" + j.outcome).sort();
    const key = JSON.stringify([row.cohort, row.mode, row.gate, scope]);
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
      values: number[],
      threshold: number,
      job?: string,
    ) {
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
        const p95 = values.sort((a, b) => a - b)[Math.ceil(samples * 0.95) - 1];
        if (p95 === undefined) throw Error();
        reading.p95Ms = p95;
        reading.triggered = p95 > threshold;
      }
      readings.push(reading);
    }
    const comparisons = recent.flatMap((row) =>
      row.selectorMiss === undefined ? [] : [row.selectorMiss],
    );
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
    const downloads = recent.flatMap((row) => row.modelDownloads ?? []);
    if (downloads.length) measure("modelCaching", downloads, 0);
    if (mode === "full") {
      const estimates = recent.flatMap((row) => {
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
    const repeats = recent.map(
      (row, i) =>
        row.candidate !== null &&
        recent.some((other, j) => i !== j && other.candidate === row.candidate),
    );
    const builds = recent.flatMap((row, i) =>
      row.deterministicBuildMs === undefined
        ? []
        : [repeats[i] ? row.deterministicBuildMs : 0],
    );
    if (builds.length) measure("buildCaching", builds, limits.repeatMs);
    measure(
      "waiting",
      recent.map((r) => Math.max(...r.jobs.map((j) => j.queueMs))),
      limits.waitingMs,
    );
    for (const job of current.jobs) {
      if (job.outcome !== "passed") continue;
      const times = recent.flatMap((row) =>
        row.jobs
          .filter((other) => other.job === job.job)
          .map((other) => other.durationMs),
      );
      if (job.job in testSuite) {
        measure("sharding", times, limits.suiteP95Ms, job.job);
        const repeated = times.map((ms, i) => (repeats[i] ? ms : 0));
        measure("caching", repeated, limits.repeatMs, job.job);
      }
      if (job.job === "types" || job.job === "loop-types")
        measure("types", times, limits.typesMs, job.job);
    }
  }
  const evidence: Record<string, string> = {};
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
