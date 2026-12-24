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
import { cacheDirectory, formatCache } from "./static-cache";
import {
  currentCandidate,
  evidenceFor,
  gateManifest,
  matchesObligations,
} from "./manifest";

const receipt = z.strictObject({
  version: z.literal(1),
  plan: z.hash("sha256"),
  startup: z.strictObject({ timeoutMs: z.int().min(1).max(5000) }).optional(),
  jobs: z.array(
    z.strictObject({
      artifact: z.string(),
      outcome: z.string(),
      cacheKey: z.hash("sha256").optional(),
      retry: z.enum(["failed", "passed"]).optional(),
      sha256: z.hash("sha256"),
    }),
  ),
});

export function readEvidence(path: string, digest?: string): unknown {
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 1024 * 1024) throw Error();
    const bytes = readFileSync(fd);
    if (digest && Bun.SHA256.hash(bytes, "hex") !== digest) throw Error();
    const decoded = new TextDecoder("utf8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes);
    const text = decoded.endsWith("\n") ? decoded.slice(0, -1) : decoded;
    const value: unknown = JSON.parse(text);
    // JSON.parse alone discards earlier values of repeated keys.
    if (
      JSON.stringify(value) !== text &&
      JSON.stringify(value, null, 2) !== text
    )
      throw Error();
    return value;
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
        return readEvidence(path) === run && performance.now() < end;
    } catch {
      return false;
    }
    const remaining = end - performance.now();
    if (remaining <= 0) return false;
    await Bun.sleep(Math.min(25, Math.max(1, Math.floor(remaining / 2))));
  } while (performance.now() < end);
  return false;
}

async function parsePlan(raw: unknown) {
  if (!raw || typeof raw !== "object" || !("impact" in raw)) {
    const plan = gateManifest.parse(raw);
    return {
      plan,
      isCurrent: () => isDeepStrictEqual(plan.candidate, currentCandidate()),
    };
  }
  const { affectedManifest, affectedPlan } = await import("./impact");
  const plan = affectedManifest.parse(raw);
  return {
    plan,
    isCurrent: () => {
      const expected = affectedPlan(plan.impact.base, plan.run);
      return (
        isDeepStrictEqual(expected.candidate, plan.candidate) &&
        isDeepStrictEqual(expected.impact, plan.impact) &&
        matchesObligations(plan.obligations, expected.obligations)
      );
    },
  };
}

async function gate() {
  const [dir, source] = z
    .tuple([z.string(), z.string()])
    .parse(process.argv.slice(2, 4));
  if (!lstatSync(dir).isDirectory()) throw Error();
  const control = receipt.parse(readEvidence(source));
  const { plan, isCurrent } = await parsePlan(
    readEvidence(join(dir, "manifest.json"), control.plan),
  );
  const cacheArgs = process.argv.slice(4);
  if ("impact" in plan && cacheArgs.length) throw Error();
  const cache = cacheDirectory(cacheArgs);
  if (
    control.startup &&
    !(await ready(source + ".ready", plan.run, control.startup.timeoutMs))
  ) {
    console.log("ci-gate infrastructure_failure");
    process.exitCode = 2;
    return;
  }
  const files = [
    "manifest.json",
    ...plan.obligations.map((item) => item.artifact),
  ];
  if (
    !isCurrent() ||
    control.jobs.length !== plan.obligations.length ||
    !isDeepStrictEqual(readdirSync(dir).sort(), files.sort())
  )
    throw Error();
  let passed = 0;
  let coverageReports = 0;
  let needsCoverage = plan.obligations.some(
    (item) => item.required && item.job === "tests",
  );
  const blocked = new Set<"failed" | "flaky" | "infrastructure_failure">();
  for (const obligation of plan.obligations) {
    const { artifact, required } = obligation;
    const job = control.jobs.find((item) => item.artifact === artifact);
    if (!job) throw Error();
    const record = evidenceFor([obligation]).parse(
      readEvidence(join(dir, artifact), job.sha256),
    );
    if (
      record.plan !== control.plan ||
      !isDeepStrictEqual(record.candidate, plan.candidate) ||
      record.outcome !== job.outcome ||
      (record.outcome === "cached") !== (job.cacheKey !== undefined) ||
      (job.retry && job.outcome !== "failed")
    )
      throw Error();
    if (!required) continue;
    if (record.coverage) {
      if (
        plan.obligations.some(
          (item) => item.job === "local-filter" && item.required,
        ) !==
        (typeof record.coverage.criticalLines !== "string")
      )
        throw Error();
      coverageReports++;
    }
    if (
      record.job === "tests" &&
      record.outcome !== "passed" &&
      record.reason !== "coverage-below-target"
    )
      needsCoverage = false;
    switch (record.outcome) {
      case "passed":
        break;
      case "failed":
      case "flaky":
      case "infrastructure_failure":
        blocked.add(job.retry === "passed" ? "flaky" : record.outcome);
        break;
      case "cached": {
        if (record.job !== "loop-format" || !cache) throw Error();
        const entry = formatCache(cache, plan.candidate.files);
        if (!entry?.hit || entry.key !== job.cacheKey) throw Error();
        break;
      }
      case "intentionally_skipped":
      case "not_affected":
        throw Error();
      default:
        record satisfies never;
        throw Error();
    }
    passed += record.counts?.passed ?? 0;
    if (!Number.isSafeInteger(passed)) throw Error();
  }

  if (coverageReports !== Number(needsCoverage)) throw Error();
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

if (import.meta.main)
  try {
    await gate();
  } catch {
    console.log("ci-gate invalid_evidence");
    process.exitCode = 4;
  }
