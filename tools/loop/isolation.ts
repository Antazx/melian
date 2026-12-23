import { guard, rejectIncident, workerLock } from "./authority";
import { z } from "zod";
import {
  accessSync,
  constants,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
} from "node:fs";
import { dirname, join } from "node:path";

// No fallback to a PATH-only sandbox. Pass paths as parameters, never as profile source.
const dispatch = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("worker"),
    diagnose: z.boolean(),
    files: z.array(z.string()).max(64),
  }),
  z.strictObject({ kind: z.literal("review") }),
  z.strictObject({
    kind: z.literal("check"),
    candidate: z.string().regex(/^[0-9a-f]{40}$/),
    script: z.string().min(1),
  }),
]);
type Dispatch = z.infer<typeof dispatch>;
export async function runIsolated(
  path: string,
  base: string,
  prompt: string,
  timeout: number,
  job: Dispatch,
) {
  guard();
  const child = Bun.spawn(
    [process.execPath, "--no-install", join(import.meta.dir, "isolation.ts")],
    {
      stdin: Buffer.from(
        JSON.stringify({
          parent: process.pid,
          path,
          base,
          prompt,
          timeout,
          job,
        }),
      ),
      stderr: "ignore",
      stdout: "pipe",
    },
  );
  const [exitCode, stdout] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
  ]);
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    // Callers distinguish missing evidence from invalid reports by role.
    value = undefined;
  }
  const warning = z
    .strictObject({
      kind: z.literal("incident"),
      reason: z.enum(["secret-exposure", "tampering", "unauthorized-effect"]),
    })
    .safeParse(value);
  if (warning.success) rejectIncident(warning.data.reason);
  return { exitCode, value, empty: !stdout.trim() };
}

function isolatedWorker(path: string, job: Dispatch) {
  if (process.platform !== "darwin") throw Error();
  const executable = job.kind === "check" ? "/bin/sh" : Bun.which("codex");
  if (!executable) throw Error();
  const home =
    job.kind === "worker"
      ? join(dirname(path), "worker")
      : mkdtempSync(join(dirname(path), job.kind + "-"));
  if (!lstatSync(home, { throwIfNoEntry: false }))
    mkdirSync(home, { mode: 0o700 });
  const info = lstatSync(home);
  if (
    !info.isDirectory() ||
    realpathSync(home) !== home ||
    info.uid !== process.getuid?.() ||
    (info.mode & 0o077) !== 0
  )
    throw Error();
  const parameters: Record<string, string> = {
    HOME: home,
    TREE: path,
    EXEC: realpathSync(executable),
    GUARDS: join(import.meta.dir, "worker-bin"),
    TOOLS: join(import.meta.dir, "node_modules"),
  };
  const writes: string[] = [];
  if (job.kind === "worker" && !job.diagnose) {
    for (const [index, file] of job.files.entries()) {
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
      (subpath (param "GUARDS")) ${job.kind === "check" ? "" : '(subpath (param "TOOLS"))'}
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

// The CLI can die while waiting. Keep the process group under a separate
// trusted supervisor that also notices loss of its parent.
async function supervise(): Promise<number> {
  const { parent, path, job, base, prompt, timeout } = z
    .strictObject({
      parent: z.int().positive(),
      path: z.string().min(1),
      job: dispatch,
      base: z.string().regex(/^[0-9a-f]{40}$/),
      prompt: z.string(),
      timeout: z.int().positive(),
    })
    .parse(await Bun.stdin.json());
  const guards = join(import.meta.dir, "worker-bin");
  for (const name of ["git", "gh"]) {
    const command = join(guards, name);
    if (!lstatSync(command).isFile()) throw Error();
    accessSync(command, constants.X_OK);
  }
  const workerPath = guards + ":/usr/bin:/bin";
  using lock = workerLock(job.kind === "review");
  const worker = isolatedWorker(path, job);
  const readOnly = job.kind !== "worker" || job.diagnose;
  guard();
  if (process.ppid !== parent) throw Error();
  const child = Bun.spawn(
    job.kind === "check"
      ? [...worker.command, "./" + job.script, base, job.candidate]
      : [
          ...worker.command,
          "exec",
          "--ephemeral",
          "--ignore-user-config",
          "--no-subagents",
          "--disable",
          "multi_agent_v2",
          "--disable",
          "apps",
          "-c",
          'web_search="disabled"',
          "--sandbox",
          readOnly ? "read-only" : "workspace-write",
          "-c",
          "sandbox_workspace_write.network_access=false",
          "-c",
          'shell_environment_policy.inherit="none"',
          "-c",
          "shell_environment_policy.set.PATH=" + JSON.stringify(workerPath),
          "-c",
          "shell_environment_policy.set.MELIAN_BASE=" + JSON.stringify(base),
          "-c",
          'shell_environment_policy.set.GIT_ALLOW_PROTOCOL=""',
          "-",
        ],
    {
      cwd: path,
      env: {
        HOME: worker.home,
        PWD: path,
        TMPDIR: worker.home,
        PATH: workerPath,
        MELIAN_BASE: base,
        GIT_ALLOW_PROTOCOL: "",
      },
      stdin: Buffer.from(prompt),
      stderr: "ignore",
      detached: true,
      stdout: "pipe",
    },
  );

  function terminate() {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      if (child.exitCode === null) child.kill("SIGKILL");
    }
  }
  function abort(): never {
    terminate();
    process.exit(1);
  }
  const deadline = setTimeout(abort, timeout);
  const monitor = setInterval(() => {
    if (process.ppid !== parent) abort();
    try {
      guard();
    } catch {
      abort();
    }
  }, 50);
  // Never wait indefinitely for an inherited pipe, or buffer unbounded logs.
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  const drain = (async () => {
    for await (const chunk of child.stdout) {
      bytes += chunk.byteLength;
      if (bytes > 65536) abort();
      chunks.push(chunk);
    }
  })();
  const code = await child.exited;
  terminate();
  const grace = setTimeout(() => process.exit(1), 250);
  await drain;
  clearTimeout(grace);
  clearTimeout(deadline);
  clearInterval(monitor);
  await Bun.write(Bun.stdout, Buffer.concat(chunks));
  return code === 0 ? 0 : 1;
}

if (import.meta.main) process.exit(await supervise());
