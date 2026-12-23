import { lstatSync, realpathSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { z } from "zod";
import { evidenceFor, git, manifest } from "./manifest";
import { gateDecisions, measurement } from "./metrics";

import { readEvidence as read } from "./gate";

const revision = z.string().regex(/^[a-f0-9]{40}$/);

// Both products are still marked never-introduced. Require real jobs and
// immutable build output evidence before accepting the first product change.
function needsRegistration(commit: string): boolean {
  const paths = git("ls-tree", "-r", "--name-only", "-z", commit).split("\0");
  if (
    paths.some(
      (path) =>
        /^src\/.*\.[cm]?tsx?$/s.test(path) ||
        (!/^docs\/.+\.md$/s.test(path) &&
          /(?:^|[/.])(?:e2e|migrations|playwright\.config)(?:[./]|$)/.test(
            path,
          )),
    )
  )
    return true;
  if (!paths.includes("package.json")) return false;
  const { scripts } = z
    .object({ scripts: z.record(z.string(), z.string()).optional() })
    .parse(JSON.parse(git("show", commit + ":package.json")));
  return Object.keys(scripts ?? {}).some((name) =>
    /(?:^|:)(?:build|e2e|migrate|migrations)(?:$|:)/.test(name),
  );
}

async function run() {
  const [command, head, base, output] = z
    .tuple([
      z.enum(["check:affected", "check:full"]),
      revision,
      revision,
      z.string().min(1),
    ])
    .parse(process.argv.slice(2));
  if (git("rev-parse", "HEAD").trim() !== head || git("status", "--porcelain"))
    throw Error();
  const full = command === "check:full";
  const mergeBase = git("merge-base", "--all", head, base).trim();
  if (full && mergeBase !== base) throw Error();
  if (full && [base, head].some(needsRegistration)) {
    console.error(
      "Integration requires registered checks and immutable product evidence",
    );
    throw Error();
  }
  const coverageBase = full ? base : undefined;
  const root = realpathSync(output);
  const start = performance.now();
  const result = Bun.spawnSync(
    [
      process.execPath,
      "--no-install",
      "--no-env-file",
      "run",
      command,
      ...(full ? [] : ["--base", base]),
    ],
    {
      timeout: 1_800_000,
      env: {
        TMPDIR: root,
        HOME: process.env["HOME"],
        PATH: "/usr/bin:/bin",
        GITHUB_ACTIONS: "true",
        MELIAN_EXECUTION: "native",
        MELIAN_COVERAGE_BASE: coverageBase,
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
  const raw = read(join(dir, "manifest.json"));
  const plan = full
    ? manifest.parse(raw)
    : (await import("./impact")).affectedManifest.parse(raw);
  if (full && plan.candidate.coverageBase !== base) {
    console.error("Integration evidence uses a different base");
    throw Error();
  }
  if (
    plan.candidate.head !== head ||
    ("impact" in plan &&
      (plan.impact.base !== base ||
        plan.impact.baseHead !== base ||
        plan.impact.mergeBase !== mergeBase))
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
    {
      timeout: 15000,
      env: { PATH: "/usr/bin:/bin", MELIAN_COVERAGE_BASE: coverageBase },
    },
  );
  const metrics = measurement.parse(read(dir + ".metrics.json"));
  if (
    metrics.run !== plan.run ||
    metrics.mode !== (full ? "full" : "affected") ||
    metrics.candidate !==
      Bun.SHA256.hash(JSON.stringify(plan.candidate), "hex") ||
    metrics.cohort.location !== "hosted" ||
    metrics.gate === undefined ||
    metrics.gate !== gateDecisions[gate.exitCode] ||
    metrics.jobs.length !== plan.obligations.length
  )
    throw Error();
  const schema = evidenceFor(plan.obligations);
  const checks: Pick<z.infer<typeof schema>, "coverage" | "safety"> = {};
  const jobs = plan.obligations.map((item) => {
    const row = schema.parse(read(join(dir, item.artifact)));
    const shard =
      item.job === "tests" && metrics.testShards ? item.shard : undefined;
    const sample = metrics.jobs.find(
      (job) => job.job === item.job && job.shard === shard,
    );
    if (
      !sample ||
      row.job !== item.job ||
      row.shard !== item.shard ||
      sample.queueMs !== row.queueMs ||
      sample.executed !==
        (row.counts ? row.counts.passed + row.counts.failed : null) ||
      sample.skipped !== (row.counts?.skipped ?? null) ||
      sample.outcome !== row.outcome ||
      sample.durationMs !== row.durationMs ||
      sample.reason !== row.reason
    )
      throw Error();
    // A readiness failure can stop the gate before it checks the reports.
    if (
      metrics.gate !== "invalid_evidence" &&
      metrics.gate !== "infrastructure_failure"
    ) {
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
  const accepted =
    result.success && gate.success && !git("status", "--porcelain");
  const report = {
    head,
    base,
    mergeBase,
    run: plan.run,
    reason: "impact" in plan ? plan.impact.reason : "full",
    changedFiles:
      "impact" in plan
        ? plan.impact.files.length
        : git("diff", "--name-only", "--no-renames", "-z", base, head, "--")
            .split("\0")
            .filter(Boolean).length,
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
