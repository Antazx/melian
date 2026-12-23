import { expect, test } from "bun:test";
import {
  copyFileSync,
  cpSync,
  readFileSync,
  symlinkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("docs check heading structure, formatting and local anchors without touching examples", () => {
  const project = mkdtempSync(join(tmpdir(), "melian-docs-"));
  const doc = join(project, "README.md");
  const example = join(project, ".agents/skills/vendor/SKILL.md");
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

test("check:fast reports type, lint, dependency and architecture failures in a disposable project", () => {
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
      "tools/ci/docs.ts",
      "tools/loop/boundaries.ts",
      "tools/loop/imports.ts",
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
      'import { test } from "bun:test";\ntest("fixture", () => { throw Error("synthetic-test-failure"); });\n',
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
        env: { HOME: project, PATH: "/usr/bin:/bin" },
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
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
}, 30000);
