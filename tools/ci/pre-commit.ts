import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

function git(...args: string[]) {
  const result = spawnSync("git", ["--no-replace-objects", ...args], {
    maxBuffer: 128 * 1024 * 1024,
  });
  if (result.status !== 0) throw Error();
  return result.stdout;
}

function paths(...args: string[]) {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
    .decode(git(...args))
    .split("\0")
    .filter(Boolean);
}

function run(cwd: string, cli: string, ...args: string[]) {
  const result = spawnSync(
    process.execPath,
    ["--no-install", resolve("node_modules", cli), ...args],
    { cwd, stdio: "ignore" },
  );
  if (result.status !== 0) throw Error();
}

function check() {
  let stage = "Gitleaks integrity";
  const scratch = mkdtempSync(join(tmpdir(), "melian-index-"));
  try {
    const scanner = resolve(".melian-tools/gitleaks");
    const digest = createHash("sha256")
      .update(readFileSync(scanner))
      .digest("hex");
    if (
      digest !==
      "ba52fb1bfabbcde42f032afad3d6e0b19dff8ed105229a16e7caa338bbc0e84f"
    )
      throw Error();

    stage = "Git index";
    const index = join(scratch, "index");
    mkdirSync(index);
    const changed = paths(
      "diff",
      "--cached",
      "--no-renames",
      "--name-only",
      "--diff-filter=ACMT",
      "-z",
    );
    for (const file of changed) {
      const path = join(index, file);
      mkdirSync(dirname(path), { recursive: true });
      // Read exact blobs, even for binary diffs or paths with checkout filters.
      writeFileSync(path, git("cat-file", "blob", ":0:" + file), {
        flag: "wx",
      });
    }

    stage = "Gitleaks execution";
    const scan = spawnSync(
      scanner,
      [
        "dir",
        "--redact=100",
        "--ignore-gitleaks-allow",
        "--exit-code=42",
        "index",
      ],
      {
        cwd: scratch,
        stdio: "ignore",
        env: { GITLEAKS_CONFIG_TOML: "[extend]\nuseDefault = true" },
      },
    );
    if (scan.status === 42) stage = "staged secrets";
    if (scan.status !== 0) throw Error();

    const files = changed.filter(
      (path) =>
        !/^(?:\.agents|dist|coverage)\//.test(path) &&
        /\.(?:[cm]?ts|tsx|mjs|json)$/.test(path),
    );
    if (!files.length) return;

    // Typed lint needs the rest of the staged project, including its configuration.
    stage = "Git index";
    const staged = new Set(changed);
    const rest = paths("ls-files", "-z").filter((path) => !staged.has(path));
    if (rest.length) {
      const checkout = spawnSync(
        "git",
        [
          "--no-replace-objects",
          "checkout-index",
          "-z",
          "--stdin",
          "--prefix=" + index + "/",
        ],
        {
          input: rest.join("\0") + "\0",
        },
      );
      if (checkout.status !== 0) throw Error();
    }
    symlinkSync(resolve("node_modules"), join(index, "node_modules"));
    const root = files
      .filter((path) => !path.startsWith("tools/loop/"))
      .map((path) => "./" + path);
    const loop = files
      .filter((path) => path.startsWith("tools/loop/"))
      .map((path) => "./" + path.slice("tools/loop/".length));
    stage = "staged format";
    if (root.length)
      run(index, "prettier/bin/prettier.cjs", "--check", ...root);
    if (loop.length)
      run(
        join(index, "tools/loop"),
        "prettier/bin/prettier.cjs",
        "--check",
        ...loop,
      );
    stage = "staged lint";
    const typed = root.filter((path) => /\.(?:[cm]?ts|tsx)$/.test(path));
    if (typed.length)
      run(index, "eslint/bin/eslint.js", "--max-warnings=0", ...typed);
  } catch {
    console.error("FAIL " + stage);
    process.exitCode = 1;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

check();
