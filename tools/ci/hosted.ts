import { lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { z } from "zod";
import { affectedManifest } from "./impact";
import { evidenceFor, git } from "./manifest";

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
  const read = (name: string): unknown =>
    JSON.parse(readFileSync(join(dir, name), "utf8"));
  const plan = affectedManifest.parse(read("manifest.json"));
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
  const jobs = plan.obligations.map((item) => {
    const row = evidenceFor([item]).parse(read(item.artifact));
    return {
      job: item.job,
      selection: item.reason,
      outcome: row.outcome,
      reason: row.reason,
      durationMs: row.durationMs,
      tests: row.counts ? row.counts.passed + row.counts.failed : 0,
    };
  });
  const tests = jobs.reduce((sum, item) => sum + item.tests, 0);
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
  save("melian-evidence.json", JSON.stringify(report));
  save(
    "melian-summary.md",
    [
      "## Validation manifest",
      "",
      `Revision \`${head}\` against \`${base}\` · ${report.reason} · ${report.changedFiles} files · ${report.durationMs} ms · ${tests} tests`,
      "",
      "| Job | Selection | Outcome | Reason | ms | Tests |",
      "| --- | --- | --- | --- | ---: | ---: |",
      ...jobs.map(
        (job) =>
          `| ${job.job} | ${job.selection} | ${job.outcome} | ${job.reason} | ${job.durationMs} | ${job.tests} |`,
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
