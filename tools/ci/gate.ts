import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { currentCandidate, evidenceFor, gateManifest } from "./manifest";

const receipt = z.strictObject({
  version: z.literal(1),
  plan: z.hash("sha256"),
  startup: z.strictObject({ timeoutMs: z.int().min(1).max(5000) }).optional(),
  jobs: z.array(
    z.strictObject({
      artifact: z.string(),
      outcome: z.string(),
      retry: z.enum(["failed", "passed"]).optional(),
      sha256: z.hash("sha256"),
    }),
  ),
});

function read(path: string, digest?: string): unknown {
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 1024 * 1024) throw Error();
    const bytes = readFileSync(fd);
    if (digest && Bun.SHA256.hash(bytes, "hex") !== digest) throw Error();
    return JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes));
  } finally {
    closeSync(fd);
  }
}

// A supervisor publishes an atomic run-specific marker after service startup.
// Never execute a command or follow an endpoint supplied by an artifact.
async function ready(path: string, run: string, timeoutMs: number) {
  const end = performance.now() + timeoutMs;
  do {
    try {
      if (lstatSync(path, { throwIfNoEntry: false }))
        return read(path) === run && performance.now() < end;
    } catch {
      return false;
    }
    await Bun.sleep(Math.min(25, Math.max(0, end - performance.now())));
  } while (performance.now() < end);
  return false;
}

async function gate() {
  const [dir, source] = z
    .tuple([z.string(), z.string()])
    .parse(process.argv.slice(2));
  if (!lstatSync(dir).isDirectory()) throw Error();
  const control = receipt.parse(read(source));
  const plan = gateManifest.parse(
    read(join(dir, "manifest.json"), control.plan),
  );
  if (
    control.startup &&
    !(await ready(source + ".ready", plan.run, control.startup.timeoutMs))
  ) {
    console.log("ci-gate infrastructure_failure");
    process.exitCode = 2;
    return;
  }
  if (
    !isDeepStrictEqual(plan.candidate, currentCandidate()) ||
    control.jobs.length !== plan.obligations.length ||
    readdirSync(dir).length !== plan.obligations.length + 1
  )
    throw Error();
  let passed = 0;
  const blocked = new Set<"failed" | "flaky" | "infrastructure_failure">();
  for (const obligation of plan.obligations) {
    const { artifact, required } = obligation;
    const job = control.jobs.find((item) => item.artifact === artifact);
    if (!job) throw Error();
    const record = evidenceFor([obligation]).parse(
      read(join(dir, artifact), job.sha256),
    );
    if (
      record.plan !== control.plan ||
      !isDeepStrictEqual(record.candidate, plan.candidate) ||
      record.outcome !== job.outcome ||
      (job.retry && job.outcome !== "failed")
    )
      throw Error();
    if (!required) continue;
    switch (record.outcome) {
      case "passed":
        break;
      case "failed":
      case "flaky":
      case "infrastructure_failure":
        blocked.add(job.retry === "passed" ? "flaky" : record.outcome);
        break;
      default:
        throw Error();
    }
    passed += record.counts?.passed ?? 0;
    if (!Number.isSafeInteger(passed)) throw Error();
  }

  for (const [outcome, code] of [
    ["infrastructure_failure", 2],
    ["failed", 1],
    ["flaky", 3],
  ] as const) {
    if (blocked.has(outcome)) {
      console.log("ci-gate", outcome);
      process.exitCode = code;
      return;
    }
  }
  console.log("ci-gate passed", passed, "tests");
}

try {
  await gate();
} catch {
  console.log("ci-gate invalid_evidence");
  process.exitCode = 4;
}
