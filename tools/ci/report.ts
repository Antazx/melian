import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { testSuite } from "./manifest";
import { historyDirectory, measurement, type Measurement } from "./metrics";

const budgetsMs = {
  fast: 10000,
  affected: 30000,
  docs: 30000,
  pr: 120000,
  integration: 300000,
  release: 900000,
};
function read(path: string): Measurement {
  if (!lstatSync(path).isFile()) throw Error();
  return measurement.parse(JSON.parse(readFileSync(path, "utf8")));
}

function comparable(current: Measurement, folder: string | undefined) {
  const runs = new Map<string, Measurement>();
  // Full-run frequency spans all concurrency settings on this platform.
  const platform = (row: Measurement) => ({
    ...row.cohort,
    fastJobs: undefined,
    fullJobs: undefined,
  });
  if (!folder || !existsSync(folder)) return [];
  for (const name of readdirSync(folder)) {
    if (!name.endsWith(".json")) continue;
    const row = read(join(folder, name));
    if (
      row.run === current.run ||
      Date.parse(row.recordedAt) > Date.parse(current.recordedAt) ||
      !isDeepStrictEqual(platform(row), platform(current))
    )
      continue;
    const previous = runs.get(row.run);
    if (previous && !isDeepStrictEqual(previous, row)) throw Error();
    runs.set(row.run, row);
  }
  return [...runs.values()];
}

// A paired selection can estimate avoidable job time, never elapsed time saved.
function avoidable(current: Measurement, history: Measurement[]) {
  if (current.mode !== "full" || current.gate === "invalid_evidence")
    return null;
  const paired = history.filter(
    (row) =>
      row.candidate === current.candidate &&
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

function status(row: Measurement) {
  if (row.gate && row.gate !== "passed") return row.gate;
  if (row.jobs.some((j) => j.outcome === "infrastructure_failure"))
    return "infrastructure_failure";
  if (row.jobs.some((j) => j.outcome === "failed")) return "failed";
  if (row.jobs.some((j) => j.outcome === "flaky")) return "flaky";
  if (row.jobs.some((j) => j.outcome === "passed")) return "passed";
  if (row.jobs.some((j) => j.outcome === "cached")) return "cached";
  if (row.jobs.some((j) => j.outcome === "not_affected")) return "not_affected";
  return "intentionally_skipped";
}

function report(current: Measurement, folder: string | undefined) {
  const prior = comparable(current, folder);
  const { jobs } = current;
  const target = current.mode === "full" ? "integration" : current.mode;
  const targetMs = budgetsMs[target];
  const suites = jobs.filter(
    (row) => row.job in testSuite && row.outcome !== "not_affected",
  );
  function sum(key: "discovered" | "executed" | "skipped") {
    if (!suites.length) return null;
    let total = 0;
    for (const row of suites) {
      if (row[key] === null) return null;
      total += row[key];
    }
    return total;
  }
  const scope = (r: Measurement) =>
    r.jobs
      .filter((job) => job.outcome !== "not_affected")
      .map((job) => [job.job, job.shard, job.outcome].join(":"))
      .sort();
  const samples = prior
    .filter(
      (row) =>
        row.mode === current.mode &&
        row.gate === current.gate &&
        row.cohort.fastJobs === current.cohort.fastJobs &&
        row.cohort.fullJobs === current.cohort.fullJobs &&
        isDeepStrictEqual(scope(row), scope(current)),
    )
    .map((row) => row.durationMs)
    .sort((a, b) => a - b);
  const percentile = (q: number) =>
    samples[Math.ceil(samples.length * q) - 1] ?? null;
  return {
    current,
    budgetsMs,
    history: {
      state: samples.length ? "available" : "missing",
      samples: samples.length,
      p50Ms: percentile(0.5),
      p95Ms: percentile(0.95),
      fullRuns: prior.filter((row) => row.mode === "full").length,
      totalRuns: prior.length,
    },
    summary: {
      status: status(current),
      target,
      targetMs,
      deviationMs: current.durationMs - targetMs,
      discovered: sum("discovered"),
      executed: sum("executed"),
      skipped: sum("skipped"),
      flakes:
        current.gate === "flaky" && jobs.some((job) => job.outcome === "failed")
          ? null
          : jobs.filter((job) => job.outcome === "flaky").length,
      cacheHits: jobs.filter((job) => job.outcome === "cached").length,
      avoidableJobMs: avoidable(current, prior),
    },
  };
}
type Report = ReturnType<typeof report>;
function lines({ current, history, summary }: Report) {
  const { location, execution, os, arch, bun, cpus } = current.cohort;
  return [
    [
      current.mode,
      summary.status,
      current.durationMs,
      "ms",
      location,
      execution,
      os,
      arch,
      "Bun",
      bun,
      cpus,
      "CPUs",
      current.cohort.fastJobs ?? current.cohort.fullJobs ?? "—",
      "workers",
    ].join(" "),
    `Advisory target · ${summary.target} ${summary.targetMs} ms · deviation ${summary.deviationMs > 0 ? "+" : ""}${summary.deviationMs} ms`,
    `History ${history.state} · n=${history.samples} · p50 ${history.p50Ms ?? "—"} ms · p95 ${history.p95Ms ?? "—"} ms · full ${history.fullRuns}/${history.totalRuns}`,
    `Tests · discovered ${summary.discovered ?? "—"} · executed ${summary.executed ?? "—"} · skipped ${summary.skipped ?? "—"} · flaky jobs ${summary.flakes ?? "—"} · cache hits ${summary.cacheHits}`,
    `Estimated avoidable job time · ${summary.avoidableJobMs === null ? "unavailable" : summary.avoidableJobMs + " ms"}`,
    "Advisory targets (ms) · " +
      Object.entries(budgetsMs)
        .map(([name, value]) => name + " <" + value)
        .join(" · "),
  ];
}
function render(view: Report, html: boolean) {
  const header = [
    "Job",
    "Outcome",
    "Reason",
    "Run ms",
    "Queue ms",
    "CPU µs",
    "Peak bytes",
    "Found",
    "Ran",
  ];
  const rows = view.current.jobs.map((j) =>
    [
      j.shard ? j.job + "-" + j.shard : j.job,
      j.outcome,
      j.reason,
      j.durationMs,
      j.queueMs,
      j.cpuUs,
      j.peakBytes,
      j.discovered,
      j.executed,
    ].map((value) => String(value ?? "—")),
  );
  if (!html)
    return [
      ...lines(view),
      header.join("\t"),
      ...rows.map((row) => row.join("\t")),
    ].join("\n");
  const cell = (value: string) => Bun.escapeHTML(value);
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Melian · CI report</title>
<style>body{font:1rem/1.5 system-ui;color:#103d34;margin:4vw}h1{font-family:Georgia,serif}div{overflow:auto}table{border-collapse:collapse;font-variant-numeric:tabular-nums}td,th{padding:.5rem;text-align:left;border-bottom:1px solid #acd2c9}th{background:#103d34;color:white}tr:nth-child(even){background:#e8f7ed}</style>
<h1>Melian · CI report</h1>${lines(view)
    .map((line) => "<p>" + cell(line) + "</p>")
    .join("")}
<div><table><thead><tr>${header.map((label) => "<th scope=col>" + cell(label) + "</th>").join("")}</tr></thead><tbody>${rows.map((row) => "<tr>" + row.map((value) => "<td>" + cell(value) + "</td>").join("") + "</tr>").join("")}</tbody></table></div></html>`;
}
function main() {
  const [path, format = "terminal", history, extra] = process.argv.slice(2);
  if (
    !path ||
    extra !== undefined ||
    !["json", "html", "terminal"].includes(format)
  )
    throw Error();
  const run = read(path);
  const folder =
    history ??
    (run.cohort.location === "local" ? historyDirectory() : undefined);
  const view = report(run, folder);
  console.log(
    format === "json" ? JSON.stringify(view) : render(view, format === "html"),
  );
}
try {
  main();
} catch {
  console.error("ci:report invalid input");
  process.exitCode = 2;
}
