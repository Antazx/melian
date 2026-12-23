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
  options: {
    offline?: string;
    workflow?: string;
    affected?: string;
    pushBase?: string;
  } = {},
): Repository {
  const cwd = mkdtempSync(join(tmpdir(), "melian-hooks-"));
  function git(...args: string[]) {
    const result = Bun.spawnSync(["/usr/bin/git", ...args], {
      cwd,
      env: {
        HOME: cwd,
        MELIAN_PUSH_BASE: options.pushBase,
        PATH: "/usr/bin:/bin",
        GIT_CONFIG_NOSYSTEM: "1",
      },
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
      "tools/ci/gitleaks.ts",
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
    if (options.affected) {
      write(
        "package.json",
        JSON.stringify({ scripts: { "check:affected": options.affected } }),
      );
      must("add", "package.json");
    }
    if (options.workflow) {
      mkdirSync(join(cwd, ".github/workflows"), { recursive: true });
      write(".github/workflows/check.yml", options.workflow);
      must("add", ".github/workflows/check.yml");
    }
    if (options.pushBase) {
      cpSync(
        "node_modules/typescript",
        join(cwd, "tools/loop/node_modules/typescript"),
        { recursive: true },
      );
      for (const name of [
        "tools/loop/imports.ts",
        "tools/loop/delivery.ts",
        "package.json",
        "tools/ci/docs.ts",
        "tools/ci/impact.ts",
        "tools/ci/impact-graph.ts",
        "tools/ci/full.ts",
        "tools/ci/doctor.ts",
        "tools/ci/doctor-history.ts",
        "tools/ci/doctor.json",
        "tools/ci/coverage.ts",
        "tools/ci/scheduler.ts",
        "tools/ci/gate.ts",
        "tools/ci/static-cache.ts",
        "tools/ci/junit.ts",
        "tools/ci/manifest.ts",
        "tools/ci/metrics.ts",
        "tools/ci/commands.ts",
      ])
        copyFileSync(name, join(cwd, name));
      must(
        "add",
        "package.json",
        "tools/ci",
        "tools/loop/imports.ts",
        "tools/loop/delivery.ts",
      );
      write(
        ".git/info/exclude",
        "node_modules\n.melian-tools\nLibrary/Caches/\n",
      );
    }
    must("commit", "-qm", "base");
    if (options.pushBase) {
      must("update-ref", "refs/remotes/origin/stack", "HEAD");
      write("README.md", "# Layer\n");
      must("add", "README.md");
      must("commit", "-qm", "documentation");
    }
    must("config", "--local", "core.hooksPath", ".githooks");
    return { cwd, git, must, write, clean };
  } catch (error) {
    clean();
    throw error;
  }
}
