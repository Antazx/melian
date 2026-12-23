import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("offline verification rejects missing assets and local credentials before execution", () => {
  const root = mkdtempSync(join(tmpdir(), "melian-offline-"));
  try {
    const verify = () =>
      Bun.spawnSync(["/bin/sh", resolve("verify-offline.sh")], {
        cwd: root,
        env: { PATH: "/usr/bin:/bin", GH_TOKEN: "synthetic-sentinel" },
      });
    const run = verify();
    expect(run.exitCode).toBe(2);
    expect(run.stderr.toString()).toContain("infrastructure");
    expect(run.stderr.toString()).toContain("bootstrap.sh");
    expect(run.stderr.toString()).not.toContain("synthetic-sentinel");
    expect(run.stdout.toString()).not.toContain("PASS");
    writeFileSync(join(root, ".env.local"), "TOKEN=synthetic-local-token");
    const unsafe = verify();
    expect(unsafe.exitCode).toBe(2);
    expect(unsafe.stderr.toString()).toContain("dotenv");
    expect(unsafe.stderr.toString()).not.toContain("synthetic-local-token");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
