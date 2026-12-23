import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { git, type evidence } from "./manifest";
import { runValidation } from "./validation";

const revision = z.string().regex(/^[a-f0-9]{40}$/);

async function run() {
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
  const {
    plan,
    metrics,
    jobs: verified,
    decision,
  } = await runValidation({ command, base, root, hosted: true });
  if (
    !("impact" in plan) ||
    plan.candidate.head !== head ||
    plan.impact.base !== base ||
    plan.impact.baseHead !== base ||
    !plan.impact.mergeBase
  )
    throw Error();
  const checks: Pick<z.infer<typeof evidence>, "coverage" | "safety"> = {};
  const jobs = verified.map(({ item, row, sample }) => {
    // Infrastructure failures can stop the gate before it checks the reports.
    if (decision !== "infrastructure_failure") {
      if (row.coverage) checks.coverage = row.coverage;
      if (row.safety) (checks.safety ??= []).push(...row.safety);
    }
    return {
      job: item.job,
      shard: sample.shard,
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
  const accepted = decision === "passed" && !git("status", "--porcelain");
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
    ...checks,
    accepted,
  };
  const summary: string[] = [];
  if (checks.coverage) {
    const { changedLines, changedBranches, criticalLines } = checks.coverage;
    const lines =
      typeof changedLines === "string"
        ? changedLines
        : `${changedLines.hit}/${changedLines.total} · unmeasured files ${changedLines.unmeasuredFiles}`;
    summary.push(
      "",
      `Changed lines ${lines} · changed branches ${changedBranches} · critical lines ${criticalLines}`,
    );
  }
  if (checks.safety)
    summary.push("", "Safety cases passed · " + checks.safety.join(", "));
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
      ...summary,
      "",
      "| Job | Selection | Outcome | Reason | Queue ms | Run ms | Tests |",
      "| --- | --- | --- | --- | ---: | ---: | ---: |",
      ...jobs.map(
        (job) =>
          `| ${job.job}${job.shard ? "-" + job.shard : ""} | ${job.selection} | ${job.outcome} | ${job.reason} | ${job.queueMs} | ${job.durationMs} | ${job.tests ?? "unknown"} |`,
      ),
      "",
      "Task cache hits · " +
        jobs.filter((job) => job.outcome === "cached").length,
    ].join("\n"),
  );
  console.log("verified");
  if (!accepted) process.exitCode = 1;
}
try {
  await run();
} catch {
  console.error("Hosted validation failed to verify the candidate or evidence");
  process.exitCode = 2;
}
