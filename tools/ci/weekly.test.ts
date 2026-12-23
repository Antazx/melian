import { expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  readFileSync,
  renameSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
const previewSchema = z.object({
  impact: z.object({ reason: z.string() }),
  obligations: z.array(z.object({ job: z.string(), required: z.boolean() })),
});

test("a docs-only selection misses a broken required check and stays suspended across processes", () => {
  const root = mkdtempSync(join(tmpdir(), "melian-weekly-"));
  try {
    const cwd = join(root, "candidate");
    mkdirSync(cwd);
    const run = (...args: string[]) =>
      Bun.spawnSync(args, {
        cwd,
        env: { HOME: root, TMPDIR: root, PATH: "/usr/bin:/bin" },
      });
    function git(...args: string[]) {
      const result = run(
        "git",
        "-c",
        "user.name=CI",
        "-c",
        "user.email=ci@melian.example",
        ...args,
      );
      expect(result.exitCode).toBe(0);
      return result.stdout.toString().trim();
    }
    const check = (name: string, base: string) =>
      run(
        process.execPath,
        "--no-install",
        "--no-env-file",
        "run",
        name,
        "--base",
        base,
      );
    git("init", "-q");
    symlinkSync(resolve("node_modules"), join(cwd, "node_modules"));
    mkdirSync(join(cwd, "tools"));
    mkdirSync(join(cwd, "tools/ci"));
    mkdirSync(join(cwd, "tools/loop"));
    for (const name of [
      "tools/loop/imports.ts",
      ...new Bun.Glob("tools/ci/*.ts").scanSync("."),
    ]) {
      if (!name.endsWith(".test.ts")) copyFileSync(name, join(cwd, name));
    }
    for (const name of ["tools/ci/doctor.json", "tools/loop/delivery.ts"]) {
      if (existsSync(name)) copyFileSync(name, join(cwd, name));
    }
    writeFileSync(
      join(cwd, "tools/ci/commands.ts"),
      `
      export const fullCommands=[["docs","./tools/ci/docs.ts"],["lint","./tools/ci/lint.ts"]];
      export const execution={};
      export function commandDirectory(){return ".";}
    `,
    );
    writeFileSync(
      join(cwd, "tools/ci/lint.ts"),
      'if ((await Bun.file("README.md").text()).includes("PRIVATE-SENTINEL")) process.exitCode=1;',
    );
    writeFileSync(
      join(cwd, "tools/ci/docs.ts"),
      `
      const manifest=await Bun.file(process.env.MELIAN_MANIFEST).json();
      if(manifest.impact && (await Bun.file("README.md").text()).includes("Flaky")) process.exitCode=1;
    `,
    );
    copyFileSync("package-lock.json", join(cwd, "package-lock.json"));
    mkdirSync(join(cwd, ".melian-tools"));
    const scanner = join(cwd, ".melian-tools/gitleaks");
    writeFileSync(scanner, '#!/bin/sh\ntest "$1" = git || exit 1\n', {
      mode: 0o700,
    });
    copyFileSync("package.json", join(cwd, "package.json"));
    writeFileSync(
      join(cwd, ".gitignore"),
      "node_modules\n.melian-tools/\ntools/loop/\n",
    );
    writeFileSync(join(cwd, "README.md"), "# Base\n");
    git("add", ".");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    writeFileSync(join(cwd, "README.md"), "# Working\n");
    git("commit", "-qam", "working");
    const passed = check("ci:weekly", base);
    expect(passed.exitCode).toBe(0);
    expect(JSON.parse(passed.stdout.toString())).toMatchObject({
      affected: "passed",
      full: "passed",
      selectorMiss: false,
      security: {
        inventory: "passed",
        secrets: "passed",
        advisories: "unavailable",
      },
      hold: "none",
    });
    writeFileSync(scanner, "#!/bin/sh\necho PRIVATE-SENTINEL >&2\nexit 1\n");
    writeFileSync(join(cwd, "README.md"), "# Flaky\n");
    git("commit", "-qam", "flaky");
    const blocked = check("ci:weekly", base);
    expect(blocked.exitCode).toBe(1);
    expect(JSON.parse(blocked.stdout.toString())).toMatchObject({
      security: { secrets: "failed" },
      flaky: ["docs"],
      unstable: ["docs"],
      selectorMiss: false,
      hold: "none",
    });
    expect(blocked.stdout.toString() + blocked.stderr.toString()).not.toContain(
      "PRIVATE-SENTINEL",
    );
    writeFileSync(join(cwd, "README.md"), "# PRIVATE-SENTINEL\n");
    git("commit", "-qam", "docs");
    const preview = () =>
      previewSchema.parse(
        JSON.parse(check("check:impact", base).stdout.toString()),
      );
    expect(
      preview()
        .obligations.filter((row) => row.required)
        .map((row) => row.job),
    ).toEqual(["docs"]);
    renameSync(scanner, scanner + ".offline");
    const audit = check("ci:weekly", base);
    expect(audit.exitCode).toBe(1);
    const report: unknown = JSON.parse(audit.stdout.toString());
    expect(report).toMatchObject({
      security: { secrets: "unavailable" },
      selectorMiss: true,
      hold: "documentation",
      scope: "documentation",
      affected: "passed",
      full: "failed",
      missed: ["lint"],
    });
    expect(audit.stdout.toString() + audit.stderr.toString()).not.toContain(
      "PRIVATE-SENTINEL",
    );
    expect(
      preview().obligations.find((row) => row.job === "lint")?.required,
    ).toBe(true);
    expect(check("check:affected", base).stdout.toString()).toContain(
      "ci-gate failed",
    );
    writeFileSync(join(cwd, "README.md"), "# Updated\n");
    expect(preview().impact.reason).toBe("audit-hold");
    expect(check("ci:weekly", base).exitCode).toBe(2);
    git("commit", "-qam", "clean");
    const repeated = check("ci:weekly", base);
    expect(repeated.exitCode).toBe(1);
    expect(JSON.parse(repeated.stdout.toString())).toMatchObject({
      hold: "documentation",
      scope: "audit-hold",
      full: "passed",
    });
    expect(preview().impact.reason).toBe("audit-hold");
    mkdirSync(join(cwd, "src/alpha"), { recursive: true });
    writeFileSync(join(cwd, "src/alpha/index.ts"), "export const value = 1;\n");
    expect(preview().impact.reason).toBe("functional");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test("hosted selection requires recent, consecutive schedule evidence and retains a failed scope", () => {
  const root = mkdtempSync(join(tmpdir(), "melian-weekly-history-"));
  try {
    const run = {
      id: 123,
      run_number: 7,
      run_attempt: 1,
      event: "schedule",
      head_branch: "main",
      path: ".github/workflows/weekly.yml",
      status: "completed",
      conclusion: "failure",
      created_at: new Date().toISOString(),
    };
    const artifact = {
      name: "weekly-123-1-documentation",
      expired: false,
      workflow_run: { id: 123 },
    };
    const history = (
      number: number,
      previous: unknown = run,
      source: unknown = artifact,
    ) => {
      writeFileSync(join(root, "run.json"), JSON.stringify(previous));
      writeFileSync(
        join(root, "artifacts.json"),
        JSON.stringify({ total_count: 1, artifacts: [source] }),
      );
      const child = Bun.spawnSync([
        process.execPath,
        "--no-install",
        "--no-env-file",
        "tools/ci/weekly-history.ts",
        root,
        String(number),
      ]);
      expect(child.exitCode).toBe(0);
      return child.stdout.toString().trim();
    };
    expect(history(1, null, null)).toBe("none");
    expect(history(8)).toBe("documentation");
    expect(history(0)).toBe("documentation");
    expect(
      history(
        8,
        { ...run, conclusion: "success" },
        { ...artifact, name: "weekly-123-1-none" },
      ),
    ).toBe("none");
    for (const bad of [
      null,
      { ...run, event: "pull_request" },
      { ...run, head_branch: "develop" },
      { ...run, run_number: 5 },
      { ...run, run_attempt: 2 },
      { ...run, created_at: "2001-01-01T00:00:00Z" },
    ])
      expect(history(8, bad)).toBe("all");
    for (const bad of [
      null,
      { ...artifact, expired: true },
      { ...artifact, name: "weekly-123-1-none" },
      { ...artifact, name: "weekly-234-1-documentation" },
      { ...artifact, name: "weekly-123-1-../outside" },
    ])
      expect(history(8, run, bad)).toBe("all");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);

test("weekly runs only on schedule with a credential-free checkout and retains failing comparisons", () => {
  const raw = readFileSync(".github/workflows/weekly.yml", "utf8");
  const workflow = z
    .object({
      on: z.strictObject({
        schedule: z.tuple([z.strictObject({ cron: z.literal("17 4 * * 1") })]),
      }),
      permissions: z.strictObject({}),
      jobs: z.strictObject({
        audit: z.object({
          permissions: z.strictObject({
            actions: z.literal("read"),
            contents: z.literal("read"),
          }),
          "runs-on": z.literal("macos-15"),
          steps: z.array(
            z.object({
              uses: z.string().optional(),
              run: z.string().optional(),
              if: z.string().optional(),
              with: z.unknown().optional(),
            }),
          ),
        }),
      }),
    })
    .parse(Bun.YAML.parse(raw));
  const { steps } = workflow.jobs.audit;
  expect(raw).not.toContain("secrets.");
  expect(raw).toContain("ci:weekly --base");
  expect(raw).toContain("weekly-history.ts");
  expect(raw).toContain("git rev-parse HEAD");
  expect(
    steps.find((step) => step.uses?.startsWith("actions/checkout@"))?.with,
  ).toMatchObject({ "persist-credentials": false, "fetch-depth": 0 });
  expect(
    steps.find((step) => step.uses?.startsWith("actions/upload-artifact@")),
  ).toMatchObject({
    if: "always() && steps.audit.outputs.hold != ''",
    with: { "retention-days": 30, "if-no-files-found": "error" },
  });
  for (const step of steps) {
    if (step.uses)
      expect(step.uses).toMatch(
        /^actions\/(checkout|upload-artifact)@[a-f0-9]{40}$/,
      );
    if (step.run)
      expect(Bun.spawnSync(["/bin/bash", "-n", "-c", step.run]).success).toBe(
        true,
      );
  }
  const pr = readFileSync(".github/workflows/pr.yml", "utf8");
  expect(pr).toContain("weekly-history.ts");
  expect(pr).toContain("melian-audit-");
});
