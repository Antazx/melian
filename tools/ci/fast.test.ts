import { expect, test } from "bun:test";
import {
  copyFileSync,
  cpSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { measurement } from "./metrics";

test("docs check heading structure, formatting and local anchors without touching examples", () => {
  const project = mkdtempSync(join(tmpdir(), "melian-docs-"));
  const doc = join(project, "README.md");
  const example = join(project, ".agents/skills/vendor/SKILL.md");
  const skill = join(project, ".agents/skills/melian-test/SKILL.md");
  const metadata = "---\nname: melian-test\ndescription: Check docs\n---\n\n";
  const inspect = () =>
    Bun.spawnSync(
      [process.execPath, "--no-install", resolve("tools/ci/docs.ts")],
      { cwd: project },
    );
  try {
    mkdirSync(join(project, ".agents/skills/vendor"), { recursive: true });
    writeFileSync(example, "[sample](absent)");
    writeFileSync(join(project, "local guide.md"), "# Local guide\n");
    writeFileSync(
      doc,
      "# Test\n\n[Guide](local%20guide.md#local-guide)\n\n`[sample](absent)`\n",
    );
    expect(inspect().exitCode).toBe(0);
    expect(readFileSync(example, "utf8")).toBe("[sample](absent)");
    mkdirSync(join(project, ".agents/skills/melian-test"));
    for (const [body, error] of [
      ["Body only\n", "missing title"],
      ["# Test\n\n[Guide](absent)\n", "broken local link absent"],
    ] as const) {
      writeFileSync(skill, metadata + body);
      const result = inspect();
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain(`SKILL.md: ${error}`);
    }
    writeFileSync(skill, metadata + "# Test\n");
    mkdirSync(join(project, "docs"));
    writeFileSync(
      join(project, "docs/guide.md"),
      "# Guide\n\n[Home](/README.md#test)\n\n[Other](../local%20guide.md)\n",
    );
    expect(inspect().exitCode).toBe(0);
    for (const invalid of [
      "### Gap\n",
      "# Second title\n",
      "[Guide](#absent)\n",
      "[Guide](../)\n",
      "[Guide](local%20guide.md#missing)\n",
      "![Image](absent.png)\n",
      "No newline",
      "Trailing space \n",
    ]) {
      writeFileSync(doc, "# Test\n\n" + invalid);
      const result = inspect();
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain("README.md");
    }
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test("check:fast redacts invalid metrics and artifact write failures", () => {
  const root = mkdtempSync(join(tmpdir(), "melian-redaction-SENTINEL-"));
  try {
    mkdirSync(join(root, "tools/ci"), { recursive: true });
    symlinkSync(resolve("node_modules"), join(root, "node_modules"));
    for (const file of [
      "package.json",
      "tools/ci/fast.ts",
      "tools/ci/junit.ts",
      "tools/ci/metrics.ts",
      "tools/ci/manifest.ts",
    ])
      copyFileSync(file, join(root, file));
    writeFileSync(
      join(root, "tools/ci/commands.ts"),
      `
      export const commands = [["docs", "./tools/ci/docs.ts"]];
      export const fullCommands = commands;
      export const execution = {};
      export function commandDirectory() { return "."; }
    `,
    );
    // The disposable child reserves the artifact name to provoke a real write error.
    writeFileSync(
      join(root, "tools/ci/docs.ts"),
      `
        import { readdirSync, writeFileSync } from "node:fs";
        if (process.env.MELIAN_EXECUTION === "native") {
          const directory = readdirSync(".").find(name => name.startsWith("melian-fast-"));
          writeFileSync(directory + ".metrics.json", "SENTINEL");
        }
      `,
    );
    for (const execution of ["SENTINEL", "native"]) {
      const result = Bun.spawnSync(
        [process.execPath, "--no-install", "./tools/ci/fast.ts"],
        {
          cwd: root,
          env: {
            HOME: root,
            TMPDIR: root,
            PATH: "/usr/bin:/bin",
            MELIAN_EXECUTION: execution,
          },
        },
      );
      expect(result.stdout.toString()).toContain("PASS docs");
      expect(result.exitCode).toBe(2);
      expect(result.stderr.toString().trim()).toBe(
        "check:fast infrastructure_failure: metrics unavailable",
      );
      expect(result.stdout.toString()).not.toContain("SENTINEL");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("check:fast reports type, lint, dependency and architecture failures in a disposable project", () => {
  const home = mkdtempSync(join(tmpdir(), "melian-fast-home-"));
  const project = mkdtempSync(join(tmpdir(), "melian-fast-"));
  try {
    mkdirSync(join(project, "tools/ci"), { recursive: true });
    mkdirSync(join(project, "tools/loop"));
    for (const file of [
      "package.json",
      "tsconfig.json",
      "eslint.config.mjs",
      "knip.json",
      "tools/ci/fast.ts",
      "tools/ci/commands.ts",
      "tools/ci/metrics.ts",
      "tools/ci/manifest.ts",
      "tools/ci/junit.ts",
      "tools/ci/docs.ts",
      "tools/ci/impact.ts",
      "tools/ci/impact-graph.ts",
      "tools/ci/full.ts",
      "tools/ci/doctor.ts",
      "tools/ci/doctor-history.ts",
      "tools/ci/doctor.json",
      "tools/ci/coverage.ts",
      "tools/ci/scheduler.ts",
      "tools/ci/static-cache.ts",
      "tools/loop/boundaries.ts",
      "tools/loop/imports.ts",
      "tools/loop/delivery.ts",
    ])
      copyFileSync(file, join(project, file));
    symlinkSync(resolve("node_modules"), join(project, "node_modules"));
    // Real paths of imports must stay inside the fixture even with the shared CLI binaries.
    for (const name of ["zod", "typescript"])
      cpSync(
        join("node_modules", name),
        join(project, "tools/node_modules", name),
        {
          recursive: true,
        },
      );
    writeFileSync(
      join(project, "unknown.test.ts"),
      'import { test } from "bun:test";\ntest("fixture", () => { throw Error("synthetic-test-failure"); });\ntest.skip("skipped", () => {});\n',
    );
    writeFileSync(
      join(project, "README.md"),
      "# Test\n\n[Guide](missing.md)\n",
    );
    writeFileSync(join(project, "product.ts"), "export const message=42;\n");
    const control = Bun.spawnSync(
      [process.execPath, "--no-install", "./loop/boundaries.ts"],
      {
        cwd: join(project, "tools"),
        env: { HOME: project, PATH: "/usr/bin:/bin" },
      },
    );
    expect(control.exitCode).toBe(0);
    writeFileSync(
      join(project, "tools/ci/bad.ts"),
      'import { message } from "../../product";\nconst text: string = message;\nPromise.resolve(text);\n',
    );
    const result = Bun.spawnSync(
      [process.execPath, "--no-install", "run", "check:fast"],
      {
        cwd: project,
        env: {
          HOME: home,
          TMPDIR: home,
          PATH: "/usr/bin:/bin",
          MELIAN_FAST_JOBS: "4",
        },
      },
    );
    const output = result.stdout.toString() + result.stderr.toString();
    expect(result.exitCode).toBe(1);
    for (const stage of [
      "format",
      "lint",
      "types",
      "docs",
      "architecture",
      "knip",
    ])
      expect(output).toContain("FAIL " + stage);
    expect(output).toContain("broken local link");
    expect(output).toContain("TS2322");
    expect(output).toContain("@typescript-eslint/no-floating-promises");
    expect(output).toContain("tool-import-outside-boundary");
    expect(output).toContain("Unused files");
    expect(output).toContain("FAIL tests");
    expect(output).toContain("synthetic-test-failure");
    const artifact = output.match(/^Metrics: (.+)$/m)?.[1];
    if (!artifact) throw Error("missing fast metrics");
    const raw = readFileSync(artifact, "utf8");
    expect(raw).not.toContain("synthetic-test-failure");
    expect(raw).not.toContain("unknown.test.ts");
    const sample = measurement.parse(JSON.parse(raw));
    expect(sample.mode).toBe("fast");
    expect(sample.cohort.fastJobs).toBe(4);
    expect(sample.jobs.find((row) => row.job === "tests")).toMatchObject({
      outcome: "failed",
      discovered: 2,
      executed: 1,
      skipped: 1,
    });
    const history = join(home, ".local/state/melian/ci");
    const [file] = readdirSync(history);
    if (!file) throw Error("missing fast history");
    expect(readFileSync(join(history, file), "utf8")).toBe(raw);
    expect(
      readdirSync(home, { recursive: true, encoding: "utf8" }).some((name) =>
        name.endsWith(".xml"),
      ),
    ).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(project, { recursive: true, force: true });
  }
}, 30000);
