import { lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { z } from "zod";
import { affectedManifest } from "./impact";
import { evidenceFor, git } from "./manifest";
import { gateDecisions, measurement } from "./metrics";

function read(path: string): unknown {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > 1_048_576) throw Error();
  return JSON.parse(readFileSync(path, "utf8"));
}

const revision = z.string().regex(/^[a-f0-9]{40}$/);

function run() {
  const [command, head, base, output] = z
    .tuple([z.literal("check:affected"), revision, revision, z.string().min(1)])
    .parse(process.argv.slice(2));
  if (
    git("rev-parse", "HEAD").trim() !== head ||
    git("status", "--porcelain") ||
    !git("merge-base", head, base).trim()
  )
    throw Error();
  const root = realpathSync(output);
  const start = performance.now();
  const result = Bun.spawnSync(
    [
      process.execPath,
      "--no-install",
      "--no-env-file",
      "run",
      command,
      "--base",
      base,
    ],
    {
      timeout: 1_800_000,
      env: {
        TMPDIR: root,
        HOME: process.env["HOME"],
        PATH: "/usr/bin:/bin",
        GITHUB_ACTIONS: "true",
        MELIAN_EXECUTION: "native",
      },
    },
  );
  const paths = [...result.stdout.toString().matchAll(/^Evidence: (.+)$/gm)];
  const dir = paths[0]?.[1];
  if (
    paths.length !== 1 ||
    !dir ||
    !lstatSync(dir).isDirectory() ||
    dirname(realpathSync(dir)) !== root
  )
    throw Error();
  const plan = affectedManifest.parse(read(join(dir, "manifest.json")));
  if (
    plan.candidate.head !== head ||
    plan.impact.base !== base ||
    plan.impact.baseHead !== base ||
    !plan.impact.mergeBase
  )
    throw Error();
  const gate = Bun.spawnSync(
    [
      process.execPath,
      "--no-install",
      "--no-env-file",
      "tools/ci/gate.ts",
      dir,
      dir + ".receipt.json",
    ],
    { timeout: 15000 },
  );
  const metrics = measurement.parse(read(dir + ".metrics.json"));
  if (
    metrics.run !== plan.run ||
    metrics.mode !== "affected" ||
    metrics.candidate !==
      Bun.SHA256.hash(JSON.stringify(plan.candidate), "hex") ||
    metrics.cohort.location !== "hosted" ||
    metrics.gate === undefined ||
    metrics.gate !== gateDecisions[gate.exitCode] ||
    metrics.jobs.length !== plan.obligations.length
  )
    throw Error();
  const schema = evidenceFor(plan.obligations);
  const jobs = plan.obligations.map((item) => {
    const row = schema.parse(read(join(dir, item.artifact)));
    const sample = metrics.jobs.find((job) => job.job === item.job);
    if (
      !sample ||
      sample.executed !==
        (row.counts ? row.counts.passed + row.counts.failed : null) ||
      sample.skipped !== (row.counts?.skipped ?? null) ||
      sample.outcome !== row.outcome ||
      sample.durationMs !== row.durationMs ||
      sample.reason !== row.reason
    )
      throw Error();
    return {
      job: item.job,
      selection: item.reason,
      outcome: row.outcome,
      reason: row.reason,
      durationMs: row.durationMs,
      queueMs: sample.queueMs,
      tests: sample.executed ?? (item.required && item.suite ? null : 0),
    };
  });
  const tests = jobs.some((row) => row.tests === null)
    ? null
    : jobs.reduce((sum, item) => sum + (item.tests ?? 0), 0);
  const accepted =
    result.success && gate.success && !git("status", "--porcelain");
  const report = {
    head,
    base,
    mergeBase: plan.impact.mergeBase,
    run: plan.run,
    reason: plan.impact.reason,
    changedFiles: plan.impact.files.length,
    durationMs: Math.round(performance.now() - start),
    tests,
    jobs,
    accepted,
  };
  const save = (name: string, data: string) =>
    writeFileSync(join(root, name), data + "\n", { flag: "wx", mode: 0o600 });
  save("melian-metrics.json", JSON.stringify(metrics));
  save("melian-evidence.json", JSON.stringify(report));
  save(
    "melian-summary.md",
    [
      "## Validation manifest",
      "",
      `Revision \`${head}\` against \`${base}\` · ${report.reason} · ${report.changedFiles} files · ${report.durationMs} ms · ${tests ?? "unknown"} tests`,
      "",
      "| Job | Selection | Outcome | Reason | Queue ms | Run ms | Tests |",
      "| --- | --- | --- | --- | ---: | ---: | ---: |",
      ...jobs.map(
        (job) =>
          `| ${job.job} | ${job.selection} | ${job.outcome} | ${job.reason} | ${job.queueMs} | ${job.durationMs} | ${job.tests ?? "unknown"} |`,
      ),
      "",
      "Task cache hits · " +
        jobs.filter((job) => job.outcome === "cached").length,
    ].join("\n"),
  );
  if (!accepted) process.exitCode = 1;
}
try {
  run();
} catch {
  console.error("Hosted validation failed to verify the candidate or evidence");
  process.exitCode = 2;
}
