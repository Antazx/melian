import { expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import {
  readFileSync,
  mkdtempSync,
  symlinkSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  copyFileSync,
} from "node:fs";
import { z } from "zod";

const stepSchema = z.object({
  uses: z.string().optional(),
  run: z.string().optional(),
  if: z.string().optional(),
  with: z.unknown().optional(),
});
const workflow = z.object({
  on: z.strictObject({ pull_request: z.null() }),
  permissions: z.strictObject({ contents: z.literal("read") }),
  concurrency: z.strictObject({
    group: z.literal("pr-${{ github.event.pull_request.number }}"),
    "cancel-in-progress": z.literal(true),
  }),
  jobs: z.strictObject({
    integrity: z.object({ steps: z.array(stepSchema) }),
    validate: z.object({ steps: z.array(stepSchema) }),
    "ci-gate": z.object({
      if: z.literal("always()"),
      needs: z.tuple([z.literal("integrity"), z.literal("validate")]),
      permissions: z.strictObject({}),
      steps: z.tuple([z.object({ run: z.string() })]),
    }),
  }),
});
const checkout = z.object({
  with: z.strictObject({
    ref: z.literal("${{ github.event.pull_request.head.sha }}"),
    "fetch-depth": z.literal(0),
    "persist-credentials": z.literal(false),
  }),
});
function pipeline() {
  return workflow.parse(
    Bun.YAML.parse(readFileSync(".github/workflows/pr.yml", "utf8")),
  );
}
test("a single unprivileged pull request trigger runs independent jobs and a fixed gate", () => {
  const raw = readFileSync(".github/workflows/pr.yml", "utf8");
  const { jobs } = pipeline();
  expect(raw).not.toContain("secrets.");
  expect(raw).not.toContain("pull_request_target");
  expect(raw).toContain("if-no-files-found: error");
  expect(raw).toContain("${{ runner.temp }}/melian-metrics.json");
  expect(raw).toContain("Sensitive CI inputs changed");
  expect(
    jobs.validate.steps.some(
      (step) =>
        step.if === "always()" && step.run?.includes("melian-summary.md"),
    ),
  ).toBe(true);
  for (const step of [...jobs.integrity.steps, ...jobs.validate.steps]) {
    if (step.run)
      expect(Bun.spawnSync(["/bin/bash", "-n", "-c", step.run]).success).toBe(
        true,
      );
  }
  for (const job of [jobs.integrity, jobs.validate]) {
    checkout.parse(job.steps[0]);
    expect(job.steps[0]?.uses).toMatch(/^actions\/checkout@[a-f0-9]{40}$/);
    for (const step of job.steps)
      if (step.uses) expect(step.uses).toMatch(/@[a-f0-9]{40}$/);
  }
  expect(
    jobs.validate.steps.some((step) => step.run?.includes("check:affected")),
  ).toBe(true);
  expect(
    jobs.integrity.steps.some((step) =>
      step.run?.includes("supply-chain.ts inventory"),
    ),
  ).toBe(true);
  const cache = jobs.validate.steps.find((step) =>
    step.uses?.startsWith("actions/cache@"),
  );
  expect(cache?.if).toBe(
    "github.event.pull_request.head.repo.full_name == github.repository",
  );
});

test("the actual final step rejects missing, failed, skipped or cancelled work and absent artifact evidence", () => {
  const script = pipeline().jobs["ci-gate"].steps[0].run;
  const decide = (env: Record<string, string>) =>
    Bun.spawnSync(["/bin/bash", "-euc", script], { env }).exitCode;
  const valid = {
    INTEGRITY: "success",
    VALIDATION: "success",
    ARTIFACT: "123",
    DIGEST: "a".repeat(64),
    HEAD_SHA: "b".repeat(40),
    CHECKED_SHA: "b".repeat(40),
  };
  expect(decide(valid)).toBe(0);
  for (const key of ["VALIDATION", "INTEGRITY"])
    for (const state of ["", "failure", "skipped", "cancelled", "pending"])
      expect(decide({ ...valid, [key]: state })).not.toBe(0);
  for (const key of ["DIGEST", "ARTIFACT", "HEAD_SHA", "CHECKED_SHA"])
    expect(decide({ ...valid, [key]: "" })).not.toBe(0);
  expect(decide({ ...valid, CHECKED_SHA: "c".repeat(40) })).not.toBe(0);
});

test("the PR runner binds an actual docs-only stack to its base and exports safe aggregates", () => {
  const root = mkdtempSync(join(tmpdir(), "melian-pr-"));
  try {
    const cwd = join(root, "repo");
    mkdirSync(cwd);
    const invoke = (...args: string[]) =>
      Bun.spawnSync(args, {
        cwd,
        env: {
          HOME: root,
          PATH: "/usr/bin:/bin",
          GITHUB_ACTIONS: "true",
          MELIAN_EXECUTION: "native",
          TMPDIR: root,
        },
      });
    function git(...args: string[]) {
      const result = invoke(
        "/usr/bin/git",
        "-c",
        "user.name=CI",
        "-c",
        "user.email=ci@melian.example",
        ...args,
      );
      if (!result.success) throw Error("fixture");
      return result.stdout.toString().trim();
    }
    git("init", "-q");
    for (const dir of ["node_modules", "tools"])
      symlinkSync(resolve(dir), join(cwd, dir));
    copyFileSync("package.json", join(cwd, "package.json"));
    writeFileSync(join(cwd, ".gitignore"), "node_modules\ntools\n");
    writeFileSync(join(cwd, "README.md"), "# Base\n");
    git("add", ".");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    writeFileSync(join(cwd, "README.md"), "# PRIVATE-SENTINEL\n");
    git("commit", "-qam", "head");
    const head = git("rev-parse", "HEAD");
    const run = (sha: string, parent: string, output = root) =>
      invoke(
        process.execPath,
        "--no-install",
        "--no-env-file",
        "tools/ci/hosted.ts",
        "check:affected",
        sha,
        parent,
        output,
      );
    expect(run(base, head).exitCode).not.toBe(0);
    expect(run(head, "--help").exitCode).not.toBe(0);
    expect(run(head, base).exitCode).toBe(0);
    const report = readFileSync(join(root, "melian-evidence.json"), "utf8");
    const summary = readFileSync(join(root, "melian-summary.md"), "utf8");
    const metrics = readFileSync(join(root, "melian-metrics.json"), "utf8");
    expect(report + summary + metrics).not.toContain("PRIVATE-SENTINEL");
    expect(report + summary + metrics).not.toContain(root);
    expect(JSON.parse(metrics)).toMatchObject({
      run: z.object({ run: z.uuid() }).parse(JSON.parse(report)).run,
      gate: "passed",
      mode: "affected",
      cohort: { location: "hosted", execution: "native" },
    });
    expect(JSON.parse(report)).toMatchObject({
      head,
      base,
      reason: "documentation",
      tests: 0,
    });
    expect(summary).toContain("docs");
    expect(summary).toContain("not_affected");
    const failed = join(root, "failure");
    mkdirSync(failed);
    writeFileSync(
      join(cwd, "README.md"),
      "# PRIVATE-SENTINEL\n\n[broken](absent.md)\n",
    );
    git("commit", "-qam", "broken link");
    const broken = git("rev-parse", "HEAD");
    expect(run(broken, head, failed).exitCode).toBe(1);
    const failedMetrics = readFileSync(
      join(failed, "melian-metrics.json"),
      "utf8",
    );
    const failedSummary = readFileSync(
      join(failed, "melian-summary.md"),
      "utf8",
    );
    const failedReport = readFileSync(
      join(failed, "melian-evidence.json"),
      "utf8",
    );
    expect(JSON.parse(failedReport)).toMatchObject({
      head: broken,
      accepted: false,
    });
    expect(JSON.parse(failedMetrics)).toMatchObject({ gate: "failed" });
    expect(failedSummary).toContain("| docs | documentation | failed |");
    expect(failedReport + failedMetrics + failedSummary).not.toContain(
      "PRIVATE-SENTINEL",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);
