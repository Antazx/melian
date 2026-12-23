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

const stepSchema = z.strictObject({
  id: z.string().optional(),
  name: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  uses: z.string().optional(),
  run: z.string().optional(),
  if: z.string().optional(),
  with: z.unknown().optional(),
});
const provider = {
  "runs-on": z.literal("macos-15"),
  "timeout-minutes": z.int().positive(),
  steps: z.array(stepSchema),
};
const workflow = z.strictObject({
  name: z.string(),
  env: z.strictObject({ HEAD_SHA: z.string(), BASE_SHA: z.string() }),
  on: z.strictObject({
    pull_request: z.strictObject({
      types: z.tuple([
        z.literal("opened"),
        z.literal("synchronize"),
        z.literal("reopened"),
        z.literal("edited"),
      ]),
    }),
  }),
  permissions: z.strictObject({ contents: z.literal("read") }),
  concurrency: z.strictObject({
    group: z.literal("pr-${{ github.event.pull_request.number }}"),
    "cancel-in-progress": z.literal(true),
  }),
  jobs: z.strictObject({
    integrity: z.strictObject(provider),
    validate: z.strictObject({
      ...provider,
      permissions: z.strictObject({
        contents: z.literal("read"),
        actions: z.literal("read"),
      }),
      outputs: z.strictObject({
        checked: z.string(),
        artifact: z.string(),
        digest: z.string(),
      }),
    }),
    "ci-gate": z.strictObject({
      "runs-on": z.literal("ubuntu-latest"),
      "timeout-minutes": z.int().positive(),
      if: z.literal("always()"),
      needs: z.tuple([z.literal("integrity"), z.literal("validate")]),
      permissions: z.strictObject({}),
      steps: z.tuple([
        z.strictObject({
          name: z.string(),
          shell: z.literal("bash"),
          env: z.record(z.string(), z.string()),
          run: z.string(),
        }),
      ]),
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
  expect(raw).toContain("tools/loop/imports.ts");
  expect(raw).toContain("tools/bootstrap.ts");
  expect(raw).toContain("git archive");
  expect(jobs.validate.steps.find((step) => step.id === "upload")?.if).toBe(
    "always() && steps.summary.outcome == 'success'",
  );
  for (const modified of [
    raw.replace("permissions: {}", "permissions: write-all"),
    raw.replace("actions: read", "actions: write"),
    raw.replace("  integrity:\n", "  integrity:\n    permissions: write-all\n"),
  ]) {
    expect(workflow.safeParse(Bun.YAML.parse(modified)).success).toBe(false);
  }
  expect(
    jobs.validate.steps.some(
      (step) =>
        step.if === "always() && steps.run.outputs.verified == 'true'" &&
        step.run?.includes("melian-summary.md"),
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
      step.run?.includes('"$APPROVED/tools/ci/supply-chain.ts" inventory'),
    ),
  ).toBe(true);
  const cache = jobs.validate.steps.find((step) =>
    step.uses?.startsWith("actions/cache@"),
  );
  expect(cache?.if).toBe(
    "github.event.pull_request.head.repo.full_name == github.repository",
  );
});

test("fork, same-repository and retargeted events bind the checked revisions and provider outputs", () => {
  const { jobs, env, concurrency } = pipeline();
  const head = "b".repeat(40);
  const local = "Antazx/melian";
  const cache = jobs.validate.steps.find((step) => step.id === "npm-cache");
  for (const [repo, base, number, reusable] of [
    [local, "c".repeat(40), 5, true],
    ["fork/melian", "d".repeat(40), 6, false],
    [local, "e".repeat(40), 5, true],
  ] as const) {
    const event = {
      pull_request: {
        number,
        head: { sha: head, repo: { full_name: repo } },
        base: { sha: base },
      },
    };
    const values = new Map([
      ["github.event.pull_request.head.sha", event.pull_request.head.sha],
      ["github.event.pull_request.base.sha", event.pull_request.base.sha],
      ["github.event.pull_request.number", String(event.pull_request.number)],
      [
        "github.event.pull_request.head.repo.full_name",
        event.pull_request.head.repo.full_name,
      ],
      ["github.repository", local],
      ["steps.run.outputs.checked", head],
      ["steps.upload.outputs.artifact-id", "123"],
      ["steps.upload.outputs.artifact-digest", "a".repeat(64)],
      ["needs.integrity.result", "success"],
      ["needs.validate.result", "success"],
    ]);
    const resolveBinding = (text: string) =>
      text.replace(/\$\{\{ ([\w.-]+) \}\}/g, (_, key: string) =>
        z.string().parse(values.get(key)),
      );
    expect(resolveBinding(env.HEAD_SHA)).toBe(head);
    expect(resolveBinding(env.BASE_SHA)).toBe(base);
    expect(resolveBinding(concurrency.group)).toBe("pr-" + number);
    const [left, right] = z
      .tuple([z.string(), z.string()])
      .parse(cache?.if?.split(" == "));
    expect(
      z.string().parse(values.get(left)) ===
        z.string().parse(values.get(right)),
    ).toBe(reusable);
    for (const [key, value] of Object.entries(jobs.validate.outputs))
      values.set("needs.validate.outputs." + key, resolveBinding(value));
    const gate = jobs["ci-gate"].steps[0];
    const bound = Object.fromEntries(
      Object.entries(gate.env).map(([key, value]) => [
        key,
        resolveBinding(value),
      ]),
    );
    expect(
      Bun.spawnSync(["/bin/bash", "-euc", gate.run], {
        env: { ...bound, HEAD_SHA: head },
      }).exitCode,
    ).toBe(0);
  }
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
    const stale = join(root, "stale");
    mkdirSync(stale);
    writeFileSync(join(stale, "melian-summary.md"), "PRIVATE-SENTINEL");
    const rejected = run(head, base, stale);
    expect(rejected.exitCode).toBe(2);
    expect(rejected.stdout.toString()).toBe("");
    const passed = run(head, base);
    expect(passed.exitCode).toBe(0);
    expect(passed.stdout.toString().trim()).toBe("verified");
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
    expect(JSON.parse(report)).not.toHaveProperty("coverage");
    expect(JSON.parse(report)).not.toHaveProperty("safety");
    expect(summary).not.toContain("Changed lines");
    expect(summary).not.toContain("ci-forced-false-negative");
    expect(summary).toContain("Queue ms");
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
    const failure = run(broken, head, failed);
    expect(failure.exitCode).toBe(1);
    expect(failure.stdout.toString().trim()).toBe("verified");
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

test("the approved PR scanner checks the event range and rejects even a zero exit with diagnostics", () => {
  const script = z
    .string()
    .parse(
      pipeline().jobs.integrity.steps.find((step) =>
        step.run?.includes("git archive"),
      )?.run,
    );
  expect(script).toContain(
    "git archive e67c8723afcde4cc8118f07ee9379ac22658f562",
  );
  const recipe = readFileSync("docs/pull-requests.md", "utf8");
  expect(recipe).toContain(
    script.slice(script.indexOf('mkdir "$RUNNER_TEMP/approved"')).trimEnd(),
  );
  const scan = script.slice(
    script.indexOf("errors=$("),
    script.indexOf("\nCHECK"),
  );
  expect(scan).toContain("--log-level=error");
  const root = mkdtempSync(join(tmpdir(), "melian-pr-integrity-"));
  try {
    mkdirSync(join(root, ".melian-tools"));
    writeFileSync(
      join(root, ".melian-tools/gitleaks"),
      `#!/bin/sh
test "$1" = git && test "$2" = "--log-opts=$BASE_SHA..$HEAD_SHA" || exit 2
if test "$MODE" = diagnostics; then echo PRIVATE-SENTINEL >&2; fi
test "$MODE" != leak
`,
      { mode: 0o700 },
    );
    for (const mode of ["clean", "leak", "diagnostics"]) {
      const result = Bun.spawnSync(["/bin/bash", "-euc", scan], {
        env: {
          APPROVED: root,
          BASE_SHA: "a".repeat(40),
          HEAD_SHA: "f".repeat(40),
          MODE: mode,
        },
      });
      expect(result.success).toBe(mode === "clean");
      expect(result.stdout.toString() + result.stderr.toString()).not.toContain(
        "PRIVATE-SENTINEL",
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
