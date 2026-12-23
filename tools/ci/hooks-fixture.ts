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

type Repository = {
  cwd: string;
  git: (...args: string[]) => {
    status: number;
    stdout: string;
    output: string;
  };
  must: (...args: string[]) => string;
  write: (name: string, value: string) => void;
  clean: () => void;
};

export function repository(
  options: { offline?: string; workflow?: string; full?: string } = {},
): Repository {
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
    must("commit", "--allow-empty", "-qm", "initial");
    mkdirSync(join(cwd, "tools/ci"), { recursive: true });
    symlinkSync(resolve("node_modules"), join(cwd, "node_modules"));
    for (const file of [
      ".gitignore",
      ".prettierignore",
      "tsconfig.json",
      "eslint.config.mjs",
      "tools/ci/pre-commit.ts",
      "tools/ci/supply-chain.ts",
      "package-lock.json",
    ])
      copyFileSync(file, join(cwd, file));
    cpSync(".githooks", join(cwd, ".githooks"), { recursive: true });
    must(
      "add",
      ".gitignore",
      ".prettierignore",
      "tsconfig.json",
      "eslint.config.mjs",
      "package-lock.json",
      ".githooks",
      "tools",
    );
    write(".git/info/exclude", "node_modules\n.melian-tools\n");
    if (options.offline) {
      write("tools/ci/verify-offline.sh", options.offline);
      must("add", "tools/ci/verify-offline.sh");
    }
    if (options.full) {
      write(
        "package.json",
        JSON.stringify({ scripts: { "check:full": options.full } }),
      );
      must("add", "package.json");
    }
    if (options.workflow) {
      mkdirSync(join(cwd, ".github/workflows"), { recursive: true });
      write(".github/workflows/check.yml", options.workflow);
      must("add", ".github/workflows/check.yml");
    }
    must("commit", "-qm", "base");
    must("config", "--local", "core.hooksPath", ".githooks");
    return { cwd, git, must, write, clean };
  } catch (error) {
    clean();
    throw error;
  }
}
