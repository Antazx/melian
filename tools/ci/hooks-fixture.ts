import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export function repository(fast?: string) {
  const cwd = mkdtempSync(join(tmpdir(), "melian-hooks-"));
  function git(...args: string[]) {
    const result = Bun.spawnSync(["/usr/bin/git", ...args], {
      cwd,
      env: { HOME: cwd, PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1" },
    });
    return {
      status: result.exitCode,
      stdout: result.stdout.toString(),
      output: result.stdout.toString() + result.stderr.toString(),
    };
  }
  function must(...args: string[]) {
    const result = git(...args);
    if (result.status !== 0) throw Error("fixture Git command failed");
    return result.stdout;
  }
  function write(name: string, value: string) {
    writeFileSync(join(cwd, name), value);
  }
  const clean = () => rmSync(cwd, { force: true, recursive: true });
  try {
    must("init", "-q");
    must("config", "--local", "user.email", "test@melian.example");
    must("config", "--local", "user.name", "Test");
    mkdirSync(join(cwd, "tools/ci"), { recursive: true });
    symlinkSync(resolve("node_modules"), join(cwd, "node_modules"));
    for (const file of [
      ".gitignore",
      ".prettierignore",
      "tsconfig.json",
      "eslint.config.mjs",
      "tools/ci/pre-commit.ts",
    ])
      copyFileSync(file, join(cwd, file));
    cpSync(".githooks", join(cwd, ".githooks"), { recursive: true });
    must(
      "add",
      ".gitignore",
      ".prettierignore",
      "tsconfig.json",
      "eslint.config.mjs",
      ".githooks",
      "tools",
    );
    write(".git/info/exclude", "node_modules\n.melian-tools\n");
    if (fast) {
      write(
        "package.json",
        JSON.stringify({ scripts: { "check:fast": fast } }),
      );
      must("add", "package.json");
    }
    must("commit", "-qm", "base");
    must("config", "--local", "core.hooksPath", ".githooks");
    return { cwd, git, must, write, clean };
  } catch (error) {
    clean();
    throw error;
  }
}
