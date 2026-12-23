import { expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import manifest from "../package.json";

test("bootstrap rejects manifest drift before fetching packages", () => {
  const project = mkdtempSync(join(tmpdir(), "melian-test-"));
  try {
    copyFileSync("bootstrap.sh", join(project, "bootstrap.sh"));
    copyFileSync("package-lock.json", join(project, "package-lock.json"));
    const changed = {
      ...manifest,
      devDependencies: { ...manifest.devDependencies, typescript: "5.9.2" },
    };
    writeFileSync(
      join(project, "package.json"),
      JSON.stringify(changed, null, 2) + "\n",
    );
    const result = Bun.spawnSync(["/bin/sh", "./bootstrap.sh"], {
      cwd: project,
      env: { HOME: project, MELIAN_ARCHIVES: project },
    });
    expect(result.exitCode).toBe(10);
    expect(result.stderr.toString().trim()).toBe("Frozen manifest mismatch");
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});
