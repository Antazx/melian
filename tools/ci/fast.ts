import { z } from "zod";

import { commands, commandDirectory } from "./commands";

const jobs = z.coerce
  .number()
  .int()
  .min(1)
  .max(4)
  .parse(process.env["MELIAN_FAST_JOBS"] ?? 2);
const start = performance.now();
const remaining = commands.values();

async function worker() {
  for (const [name, ...args] of remaining) {
    const cwd = commandDirectory(name);
    const command = [process.execPath, "--no-install", ...args];
    const child = Bun.spawn(command, {
      cwd,
      // Knip loads jiti. Its cache must not change the verified installation.
      env: { ...process.env, JITI_FS_CACHE: "false" },
      stdout: "inherit",
      stderr: "inherit",
    });
    if ((await child.exited) !== 0) {
      process.exitCode = 1;
      const rerun = command.map((arg) => Bun.$.escape(arg)).join(" ");
      console.error(`FAIL ${name} (from ${cwd}): JITI_FS_CACHE=false ${rerun}`);
    } else {
      console.log(`PASS ${name}`);
    }
  }
}

await Promise.all(Array.from({ length: jobs }, worker));
console.log(
  `check:fast ${Math.round(performance.now() - start)} ms (target <10 s)`,
);
