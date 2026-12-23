import { directory, rejectIncident } from "./authority";
import { z } from "zod";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";

export const handoffPolicy = z.strictObject({
  archives: z
    .array(z.string().regex(/^[0-9a-f]{128}$/))
    .max(64)
    .refine((values) => new Set(values).size === values.length),
});
export type Handoff = z.infer<typeof handoffPolicy>;

// The operator exchanges files with the supervisor. Sandboxed processes
// cannot read the request, write a reply or select the next command.
function privateFile(file: string, limit: number): Buffer | undefined {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile()) rejectIncident("tampering");
  const fd = openSync(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = fstatSync(fd);
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.uid !== process.getuid?.() ||
      info.dev !== stat.dev ||
      info.ino !== stat.ino ||
      (info.mode & 0o077) !== 0 ||
      info.size > limit
    )
      rejectIncident("tampering");
    const bytes = readFileSync(fd);
    if (bytes.length !== info.size) rejectIncident("tampering");
    return bytes;
  } finally {
    closeSync(fd);
  }
}

function consume(file: string, limit: number) {
  const bytes = privateFile(file, limit);
  if (bytes) unlinkSync(file);
  return bytes;
}

function temporary(parent: string, prefix: string) {
  const dir = mkdtempSync(join(parent, prefix));
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  process.once("exit", cleanup);
  return dir;
}

// Never mount the operator's store or npm cache. Only verified copies
// receive read access, outside the sandbox's writable HOME.
export function packages(parent: string, hashes: string[]): string {
  const dest = temporary(parent, "packages-");
  if (!hashes.length) return dest;
  const store = join(directory, "archives");
  const info = lstatSync(store);
  if (
    !info.isDirectory() ||
    realpathSync(store) !== store ||
    info.uid !== process.getuid?.() ||
    (info.mode & 0o077) !== 0
  )
    rejectIncident("tampering");
  let remaining = 256 * 1024 * 1024;
  for (const hash of hashes) {
    const name = hash + ".tgz";
    const bytes = privateFile(join(store, name), remaining);
    if (!bytes) throw Error();
    if (new Bun.CryptoHasher("sha512").update(bytes).digest("hex") !== hash)
      rejectIncident("tampering");
    remaining -= bytes.length;
    writeFileSync(join(dest, name), bytes, { mode: 0o400, flag: "wx" });
  }
  return dest;
}

export async function exchange(
  parent: string,
  role: "worker" | "review" | "diagnose",
  prompt: string,
  check: () => void,
  step: (script: Buffer) => Promise<number>,
): Promise<Buffer> {
  const dir = temporary(parent, "handoff-" + role + "-");
  function publish(name: string, body: string) {
    const temp = join(dir, ".out");
    writeFileSync(temp, body, { mode: 0o600, flag: "wx" });
    renameSync(temp, join(dir, name));
  }
  publish("request", prompt);
  let next = 1;
  while (true) {
    check();
    const script = consume(join(dir, next + ".sh"), 1024 * 1024);
    const reply = consume(join(dir, "reply.json"), 65536);
    if (script) {
      if (role !== "worker" || reply) rejectIncident("unauthorized-effect");
      const code = await step(script);
      check();
      publish(next + ".status", code + "\n");
      next++;
    } else if (reply) {
      try {
        const { report } = z
          .strictObject({
            dispatch: z.literal(basename(dir)),
            report: z.record(z.string(), z.unknown()),
          })
          .parse(JSON.parse(reply.toString()));
        return Buffer.from(JSON.stringify(report));
      } catch {
        rejectIncident("tampering");
      }
    } else await Bun.sleep(100);
  }
}
