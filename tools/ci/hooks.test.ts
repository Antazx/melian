import { expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repository } from "./hooks-fixture";
import { verifiedScanner } from "./gitleaks";

test("offline setup rejects a damaged archive without installing it or printing its contents", () => {
  const cwd = mkdtempSync(join(tmpdir(), "melian-setup-"));
  try {
    copyFileSync("tools/ci/setup-gitleaks.sh", join(cwd, "setup.sh"));
    writeFileSync(join(cwd, "bad.tar.gz"), "synthetic-sensitive-input");
    const result = Bun.spawnSync(["/bin/sh", "setup.sh", "bad.tar.gz"], {
      cwd,
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toBe(
      "Gitleaks archive integrity mismatch\n",
    );
    expect(result.stdout.length).toBe(0);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("missing and substituted scanners block commits before execution", () => {
  const { cwd, git, must, write, clean } = repository();
  const root = process.cwd();
  try {
    process.chdir(cwd);
    expect(verifiedScanner).toThrow();
    write("notes", "safe");
    must("add", "notes");
    expect(git("commit", "-qm", "missing").output).toContain(
      "FAIL Gitleaks integrity",
    );
    mkdirSync(join(cwd, ".melian-tools"));
    writeFileSync(
      join(cwd, ".melian-tools/gitleaks"),
      "#!/bin/sh\necho sensitive-failure >&2\nexit 0\n",
      { mode: 0o755 },
    );
    expect(verifiedScanner).toThrow();
    const result = git("commit", "-qm", "substituted");
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("FAIL Gitleaks integrity");
    expect(result.output).not.toContain("sensitive-failure");
  } finally {
    process.chdir(root);
    clean();
  }
});

test("pushes fail closed for absent or failing commands, suppressing raw errors", () => {
  for (const [options, stage] of [
    [{}, "offline verification"],
    [
      { offline: "echo private-sentinel >&2 && exit 1" },
      "offline verification",
    ],
    [
      {
        offline: "exit 0",
        workflow:
          "jobs:\n  test:\n    steps:\n      - uses: private-sentinel/action@main\n",
      },
      "supply-chain inventory",
    ],
    [{ offline: "exit 0" }, "check:affected"],
    [
      { offline: "exit 0", affected: "echo private-sentinel >&2 && exit 1" },
      "check:affected",
    ],
  ] as const) {
    const { git, must, clean } = repository(options);
    try {
      must("init", "--bare", "-q", ".git/remote.git");
      const result = git(
        "push",
        "-q",
        ".git/remote.git",
        "HEAD:refs/heads/main",
      );
      expect(result.status).not.toBe(0);
      expect(result.output).toContain("FAIL " + stage);
      expect(result.output).not.toContain("private-sentinel");
      expect(
        git(
          "--git-dir=.git/remote.git",
          "show-ref",
          "--verify",
          "--quiet",
          "refs/heads/main",
        ).status,
      ).toBe(1);
    } finally {
      clean();
    }
  }
}, 15000);

test("a push cannot validate unrelated working edits against HEAD", () => {
  const { git, must, write, clean } = repository();
  try {
    must("init", "--bare", "-q", ".git/remote.git");
    write("other.txt", "unstaged");
    const result = git("push", "-q", ".git/remote.git", "HEAD:refs/heads/main");
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("clean working tree");
  } finally {
    clean();
  }
});

test("a clean tree cannot validate a push of a different revision", () => {
  const { git, must, clean } = repository();
  try {
    must("init", "--bare", "-q", ".git/remote.git");
    expect(must("status", "--porcelain")).toBe("");
    const result = git(
      "push",
      "-q",
      ".git/remote.git",
      "HEAD~1:refs/heads/main",
    );
    expect(result.status).not.toBe(0);
    expect(result.output).toContain("push must match the checked-out HEAD");
    expect(must("ls-remote", "--heads", ".git/remote.git")).toBe("");
  } finally {
    clean();
  }
});

test("pre-push applies the selected stack base and refuses option-like refs", () => {
  for (const pushBase of ["origin/stack", "--help"]) {
    const { git, must, clean } = repository({ offline: "exit 0", pushBase });
    try {
      must("init", "--bare", "-q", ".git/remote.git");
      const result = git(
        "push",
        "-q",
        ".git/remote.git",
        "HEAD:refs/heads/layer",
      );
      expect(result.output).toContain("check:affected");
      if (pushBase === "origin/stack") {
        expect(result.status).toBe(0);
        expect(
          must("--git-dir=.git/remote.git", "rev-parse", "refs/heads/layer"),
        ).toBe(must("rev-parse", "HEAD"));
      } else {
        expect(result.status).not.toBe(0);
        expect(must("ls-remote", "--heads", ".git/remote.git")).toBe("");
      }
    } finally {
      clean();
    }
  }
}, 15000);
