import { expect, test } from "bun:test";
import { readFileSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { repository } from "./hooks-fixture";

test("the verified scanner blocks a staged synthetic token without exposing it or changing other edits", () => {
  const { cwd, git, must, write, clean } = repository();
  try {
    symlinkSync(resolve(".melian-tools"), join(cwd, ".melian-tools"));
    const token = ["ghp", "Qx4RTz39".repeat(4) + "bYZ8"].join("_");
    write("notes.txt", "token=" + token + "\n");
    must("add", "notes.txt");
    write("notes.txt", "unstaged\n");
    write("other.txt", "untouched\n");
    const result = git("commit", "-qm", "unsafe");
    expect(result.status).not.toBe(0);
    expect(result.output.includes(token)).toBe(false);
    expect(result.output).toContain("FAIL staged secrets");
    expect(must("show", ":notes.txt").includes(token)).toBe(true);
    expect(readFileSync(join(cwd, "notes.txt"), "utf8")).toBe("unstaged\n");
    expect(readFileSync(join(cwd, "other.txt"), "utf8")).toBe("untouched\n");
    must("add", "notes.txt");
    write("notes.txt", "token=" + token + "\n");
    must("commit", "-qm", "clean");
    expect(must("show", "HEAD:notes.txt")).toBe("unstaged\n");
    expect(git("config", "--global", "--get", "core.hooksPath").status).toBe(1);
  } finally {
    clean();
  }
});

test("format and typed lint check the staged version, with literal unusual names and redacted failures", () => {
  const { cwd, git, must, write, clean } = repository();
  try {
    symlinkSync(resolve(".melian-tools"), join(cwd, ".melian-tools"));
    const path = "-some [file] test.ts";
    const good = "export const data = 1;\n";
    for (const [source, stage] of [
      ["export const data=1;\n", "format"],
      ["Promise.resolve(1);\n", "lint"],
      ["export const value = 'private-sentinel;\n", "format"],
    ] as const) {
      write(path, source);
      must("add", "--", path);
      write(path, good);
      const result = git("commit", "-qm", "invalid");
      expect(result.status).not.toBe(0);
      expect(result.output).not.toContain("private-sentinel");
      expect(result.output).toContain("FAIL staged " + stage);
      expect(must("show", ":" + path)).toBe(source);
      expect(readFileSync(join(cwd, path), "utf8")).toBe(good);
    }
    must("add", "--", path);
    write(path, "Promise.resolve(1);\n");
    write("eslint.config.mjs", "throw Error('unstaged');\n");
    must("commit", "-qm", "valid");
    expect(must("show", "HEAD:" + path)).toBe(good);
  } finally {
    clean();
  }
}, 30000);

test("a leading U+FEFF is part of the staged path and a replacement blob cannot hide a secret", () => {
  const { cwd, git, must, write, clean } = repository();
  try {
    symlinkSync(resolve(".melian-tools"), join(cwd, ".melian-tools"));
    write("notes.txt", "safe\n");
    must("add", "notes.txt");
    must("commit", "-qm", "plain name");
    const path = "\uFEFFnotes.txt";
    const token = ["ghp", "Az5PeZ34".repeat(4) + "bYZ8"].join("_");
    write(path, "token=" + token + "\n");
    must("add", path);
    const reject = () => {
      const result = git("commit", "-qm", "unsafe");
      expect(result.status).not.toBe(0);
      expect(result.output.includes(token)).toBe(false);
      expect(result.output).toContain("FAIL staged secrets");
    };
    reject();
    must(
      "replace",
      must("rev-parse", ":" + path).trim(),
      must("rev-parse", ":notes.txt").trim(),
    );
    reject();
  } finally {
    clean();
  }
});
