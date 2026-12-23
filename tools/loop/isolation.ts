import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

// No fallback to a PATH-only sandbox. Pass paths as parameters, never as profile source.
export function isolatedWorker(
  path: string,
  files: string[],
  diagnose: boolean,
) {
  if (process.platform !== "darwin") throw Error();
  const executable = Bun.which("codex");
  if (!executable) throw Error();
  const home = join(dirname(path), "worker");
  if (!lstatSync(home, { throwIfNoEntry: false }))
    mkdirSync(home, { mode: 0o700 });
  if (!lstatSync(home).isDirectory() || realpathSync(home) !== home)
    throw Error();
  const parameters: Record<string, string> = {
    HOME: home,
    TREE: path,
    EXEC: realpathSync(executable),
    GUARDS: join(import.meta.dir, "worker-bin"),
    TOOLS: join(import.meta.dir, "node_modules"),
  };
  const writes: string[] = [];
  if (!diagnose) {
    for (const [index, file] of files.entries()) {
      const dest = join(path, file);
      const info = lstatSync(dest, { throwIfNoEntry: false });
      if (
        realpathSync(dirname(dest)) !== dirname(dest) ||
        (info && (!info.isFile() || info.nlink !== 1))
      )
        throw Error();
      const key = "OUT" + index;
      parameters[key] = dest;
      writes.push('(literal (param "' + key + '"))');
    }
  }
  const profile = `(version 1)
    (deny default)
    (allow process-exec process-fork sysctl-read)
    (allow file-read*
      (literal "/") (literal "/private/var/select/sh")
      (subpath "/System/Volumes/Preboot/Cryptexes/OS") (subpath "/private/var/db/dyld")
      (literal (param "EXEC")) (subpath (param "TREE"))
      (subpath (param "GUARDS")) (subpath (param "TOOLS"))
      (subpath "/bin") (subpath "/usr/bin") (subpath "/usr/lib")
      (subpath "/System/Library") (literal "/dev/urandom") (literal "/dev/random"))
    (allow file-read* file-write* (subpath (param "HOME")) (literal "/dev/null"))
    ${writes.length ? "(allow file-write* " + writes.join(" ") + ")" : ""}`;
  return {
    home,
    command: [
      "/usr/bin/sandbox-exec",
      ...Object.entries(parameters).flatMap(([key, value]) => [
        "-D",
        key + "=" + value,
      ]),
      "-p",
      profile,
      realpathSync(executable),
    ],
  };
}
