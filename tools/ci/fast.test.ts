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
    for (const invalid of [
      "### Gap\n",
      "# Second title\n",
      "[Guide](#absent)\n",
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
      "tools/ci/docs.ts",
      "tools/loop/boundaries.ts",
    ])
      copyFileSync(file, join(project, file));
    symlinkSync(resolve("node_modules"), join(project, "node_modules"));
    // Keep the tool import inside the fixture so only the product import crosses the boundary.
    cpSync("node_modules/zod", join(project, "tools/node_modules/zod"), {
      recursive: true,
    });
    writeFileSync(
      join(project, "tools/ci/fixture.test.ts"),
      'import { test } from "bun:test";\ntest("fixture", () => {});\n',
    );
    writeFileSync(
      join(project, "README.md"),
      "# Test\n\n[Guide](missing.md)\n",
    );
    writeFileSync(join(project, "product.ts"), "export const message=42;\n");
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
    expect(output).toContain("PASS tests");
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
}, 30000);
