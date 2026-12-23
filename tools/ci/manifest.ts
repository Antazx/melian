import type { SelectedJob } from "./impact";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { execution, fullCommands } from "./commands";

export const products = ["local-filter", "static-demo"] as const;
const requiredFiles = {
  root: [
    "tools/bootstrap.test.ts",
    "tools/ci/doctor.test.ts",
    "tools/ci/fast.test.ts",
    "tools/ci/full.test.ts",
    "tools/ci/gate.test.ts",
    "tools/ci/hooks.test.ts",
    "tools/ci/hosted.test.ts",
    "tools/ci/impact.test.ts",
    "tools/ci/offline.test.ts",
    "tools/ci/report.test.ts",
    "tools/ci/supply-chain.test.ts",
  ],
  hooks: ["tools/ci/hooks.integration.ts"],
  loop: [
    "tools/loop/authority.test.ts",
    "tools/loop/boundaries.test.ts",
    "tools/loop/claim.test.ts",
    "tools/loop/handoff.test.ts",
    "tools/loop/implement.test.ts",
    "tools/loop/integrate.test.ts",
    "tools/loop/mission.test.ts",
    "tools/loop/publish.test.ts",
    "tools/loop/recovery.test.ts",
    "tools/loop/report.test.ts",
    "tools/loop/review.test.ts",
  ],
};
export const testSuite = {
  tests: "root",
  "hooks-tests": "hooks",
  "loop-tests": "loop",
} as const;
const testFile = z.enum(Object.values(requiredFiles).flat());
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const candidate = z.strictObject({
  head: z.string().regex(/^[a-f0-9]{40}$/),
  files: digest,
});
export const jobName = z.enum([
  ...fullCommands.map(([job]) => job),
  ...products,
]);
const identity = {
  job: jobName,
  suite: z.enum(Object.values(testSuite)).nullable(),
  shard: z.int().positive().nullable(),
};
export const obligation = z.strictObject({
  ...identity,
  files: z.array(testFile),
  artifact: z.string().regex(/^[a-z-]+(?:-\d+)?\.json$/),
  required: z.boolean(),
  reason: z.enum(["full", "never-introduced"]),
});
export const obligations: z.infer<typeof obligation>[] = [];
for (const [job, command] of fullCommands) {
  const suite = command === "test" ? testSuite[job] : null;
  obligations.push({
    job,
    suite,
    shard: suite ? 1 : null,
    files: suite ? requiredFiles[suite] : [],
    artifact: job + ".json",
    required: true,
    reason: "full",
  });
}
for (const job of products)
  obligations.push({
    job,
    suite: null,
    shard: null,
    artifact: job + ".json",
    files: [],
    required: false,
    reason: "never-introduced",
  });

export function partition<T extends ExpectedJob>(jobs: T[]): T[] {
  return jobs.flatMap((item) => {
    const parts = z.literal([1, 2, 4]).parse(execution[item.job]?.shards ?? 1);
    if (!item.required || parts === 1) return [item];
    if (item.job !== "tests" || parts > item.files.length) throw Error();
    return Array.from({ length: parts }, (_, index) => ({
      ...item,
      shard: index + 1,
      files: item.files.filter((_, offset) => offset % parts === index),
      artifact: item.job + "-" + (index + 1) + ".json",
    }));
  });
}
const localPlan = partition(obligations);

export const manifest = z.strictObject({
  version: z.literal(1),
  run: z.uuid(),
  candidate,
  obligations: z
    .array(obligation)
    .refine((items) => isDeepStrictEqual(items, localPlan)),
});
// A provider may partition a suite. Rebuild the expected identities from
// the registry and require every registered file exactly once.
export function matchesObligations(
  items: readonly ExpectedJob[],
  registry: readonly ExpectedJob[],
): boolean {
  const expected = registry.flatMap((job) => {
    const parts = items.filter((item) => item.job === job.job);
    if (!job.required || !job.suite || parts.length < 2) return [job];
    if (
      parts.some((part) => !part.files.length) ||
      !isDeepStrictEqual(
        parts.flatMap((part) => part.files).sort(),
        [...job.files].sort(),
      )
    )
      return [job];
    return parts.map(({ files }, index) => ({
      ...job,
      files,
      shard: index + 1,
      artifact: job.job + "-" + (index + 1) + ".json",
    }));
  });
  return isDeepStrictEqual(items, expected);
}

export const gateManifest = manifest.extend({
  obligations: z
    .array(obligation)
    .refine((items) => matchesObligations(items, obligations)),
});

const count = z.int().nonnegative();
const totals = z.strictObject({
  passed: count,
  failed: count,
  skipped: count,
});
export const counts = totals.extend({
  additional: totals,
  byFile: z.array(
    totals.extend({
      file: testFile,
    }),
  ),
});
const common = {
  version: z.literal(1),
  candidate,
  plan: digest,
  ...identity,
  queueMs: count,
  durationMs: count,
  counts: counts.nullable(),
};
export function jobResult<T extends z.ZodRawShape>(common: T) {
  return z.discriminatedUnion("outcome", [
    z.strictObject({
      ...common,
      outcome: z.literal("passed"),
      reason: z.literal("completed"),
    }),
    z.strictObject({
      ...common,
      outcome: z.literal("failed"),
      reason: z.enum([
        "nonzero-exit",
        "required-capability-missing",
        "empty-suite",
      ]),
    }),
    z.strictObject({
      ...common,
      outcome: z.literal("cached"),
      reason: z.literal("cache-hit"),
    }),
    z.strictObject({
      ...common,
      outcome: z.literal("not_affected"),
      reason: z.literal("outside-scope"),
    }),
    z.strictObject({
      ...common,
      outcome: z.literal("intentionally_skipped"),
      reason: z.literal("never-introduced"),
    }),
    z.strictObject({
      ...common,
      outcome: z.literal("flaky"),
      reason: z.literal("retry-passed"),
    }),
    z.strictObject({
      ...common,
      outcome: z.literal("infrastructure_failure"),
      reason: z.enum([
        "missing-runtime",
        "invalid-report",
        "interrupted",
        "dependency-failed",
        "timeout",
      ]),
    }),
  ]);
}

const report = jobResult(common);

type ExpectedJob = z.infer<typeof obligation> | SelectedJob;

export function evidenceFor(expected: readonly ExpectedJob[]): typeof report {
  return report.refine((record) => {
    const job = expected.find(
      (item) => item.job === record.job && item.shard === record.shard,
    );
    if (!job || job.suite !== record.suite) return false;
    const { counts: observed, outcome } = record;
    if (job.reason === "outside-scope")
      return !job.required && outcome === "not_affected" && observed === null;
    if (!job.required)
      return (
        job.reason === "never-introduced" &&
        outcome === "intentionally_skipped" &&
        observed === null
      );
    if (outcome === "intentionally_skipped" || outcome === "not_affected")
      return false;
    if (
      outcome === "infrastructure_failure" ||
      record.reason === "required-capability-missing"
    )
      return observed === null;
    if (!job.suite) return observed === null && record.reason !== "empty-suite";
    if (
      !observed ||
      !isDeepStrictEqual(
        observed.byFile.map((row) => row.file),
        job.files,
      )
    )
      return false;
    for (const key of ["passed", "failed", "skipped"] as const)
      if (
        observed.byFile.reduce(
          (total, row) => total + row[key],
          observed.additional[key],
        ) !== observed[key]
      )
        return false;
    const empty = observed.byFile.some((row) => !row.passed && !row.failed);
    if (record.reason === "empty-suite") return empty;
    if (empty) return false;
    return (
      outcome === "failed" || (observed.failed === 0 && observed.passed > 0)
    );
  });
}

export const evidence = evidenceFor(localPlan);

type Result = z.infer<typeof evidence>;
export type Verdict<T extends Result = Result> = T extends Result
  ? Pick<T, "outcome" | "reason" | "counts">
  : never;

export function git(...args: string[]): string {
  const result = Bun.spawnSync(
    ["/usr/bin/git", "--no-replace-objects", ...args],
    {
      env: {
        PATH: "/usr/bin:/bin",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
    },
  );
  if (result.exitCode !== 0) throw Error();
  return new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(
    result.stdout,
  );
}

export function currentCandidate(): z.infer<typeof candidate> {
  const head = git("rev-parse", "--verify", "HEAD").trim();
  const files = git(
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
  )
    .split("\0")
    .filter(Boolean)
    .sort();
  const hash = createHash("sha256");
  for (const path of files) {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) throw Error();
    const content = stat ? Bun.SHA256.hash(readFileSync(path), "hex") : null;
    hash.update(JSON.stringify([path, stat?.mode, content]));
  }
  return candidate.parse({ head, files: hash.digest("hex") });
}

export function fullPlan(run: string = randomUUID()): z.infer<typeof manifest> {
  return manifest.parse({
    version: 1,
    run,
    candidate: currentCandidate(),
    obligations: localPlan,
  });
}
