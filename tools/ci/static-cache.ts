import { createHash } from "node:crypto";
import {
  accessSync,
  constants,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, sep, isAbsolute } from "node:path";
import { fullCommands } from "./commands";

export function cacheDirectory(args: string[]): string | undefined {
  if (!args.length) return;
  const [flag, path] = args;
  if (
    args.length !== 2 ||
    flag !== "--local-cache" ||
    !path ||
    !isAbsolute(path)
  )
    throw Error();
  if (process.env["CI"] || process.env["GITHUB_ACTIONS"]) return;
  const root = realpathSync(".");
  const dir = realpathSync(path);
  const info = lstatSync(path);
  if (
    !info.isDirectory() ||
    dir === root ||
    dir.startsWith(root + sep) ||
    info.uid !== process.getuid?.() ||
    (info.mode & 0o077) !== 0
  )
    throw Error();
  return dir;
}

type Entry = { key: string; hit: boolean; save: () => void };

// A config can load plugins or read external files. Run Prettier normally in that case.
function hasConfiguration(loop: string) {
  const root = realpathSync(".");
  for (let dir = realpathSync(loop); ; dir = dirname(dir)) {
    for (const name of readdirSync(dir)) {
      if (
        /^(?:\.prettierrc|prettier\.config\.|\.editorconfig$|package\.ya?ml$|bunfig\.toml$)/i.test(
          name,
        )
      )
        return true;
      if (name.toLowerCase() !== "package.json") continue;
      if (dir !== root && !dir.startsWith(root + sep)) return true;
      const config: unknown = JSON.parse(readFileSync(join(dir, name), "utf8"));
      if (!config || typeof config !== "object" || "prettier" in config)
        return true;
    }
    if (dir === dirname(dir)) return false;
  }
}

export function formatCache(
  dir: string,
  candidateFilesDigest: string,
): Entry | undefined {
  try {
    const loop = "tools/loop";
    if (hasConfiguration(loop)) return;
    const command = fullCommands.find(([id]) => id === "loop-format");
    const hash = createHash("sha256");
    hash.update(
      JSON.stringify([
        1,
        realpathSync("."),
        candidateFilesDigest,
        command,
        process.platform,
        process.arch,
        Bun.version,
        "/usr/bin:/bin",
        "JITI_FS_CACHE=false",
      ]),
    );
    function include(path: string) {
      const stat = lstatSync(path);
      if (stat.isDirectory()) {
        for (const name of readdirSync(path).sort()) include(join(path, name));
        return;
      }
      if (!stat.isFile()) throw Error();
      hash.update(
        JSON.stringify([
          path,
          stat.mode,
          Bun.SHA256.hash(readFileSync(path), "hex"),
        ]),
      );
    }
    const runtime = join(loop, "node_modules/@oven/bun-darwin-aarch64/bin/bun");
    accessSync(runtime, constants.X_OK);
    include(runtime);
    include(join(loop, "node_modules/prettier"));
    // The formatter glob can include files ignored by Git.
    for (const name of readdirSync(loop).sort())
      if (name.endsWith(".ts")) include(join(loop, name));
    for (const name of ["tsconfig.json", "package.json", "package-lock.json"])
      include(join(loop, name));
    for (const name of [".prettierignore", ".gitignore"]) {
      const path = join(loop, name);
      if (lstatSync(path, { throwIfNoEntry: false })) include(path);
    }
    const key = hash.digest("hex");
    const path = join(dir, key);
    const content =
      JSON.stringify({
        version: 1,
        job: "loop-format",
        key,
        outcome: "passed",
      }) + "\n";
    const stat = lstatSync(path, { throwIfNoEntry: false });
    const hit =
      !!stat?.isFile() &&
      stat.uid === process.getuid?.() &&
      (stat.mode & 0o077) === 0 &&
      stat.nlink === 1 &&
      stat.size === content.length &&
      readFileSync(path, "utf8") === content;
    return {
      key,
      hit,
      save() {
        try {
          writeFileSync(path, content, { flag: "wx", mode: 0o600 });
        } catch {
          // Never replace an entry or turn a cache write failure into a pass.
        }
      },
    };
  } catch {
    return;
  }
}
