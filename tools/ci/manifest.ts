import type { SelectedJob } from "./impact";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import { execution, fullCommands } from "./commands";

export const products = ["local-filter", "static-demo"] as const;
const filterTest = "tests/filter/filter.test.ts";
export const filterFiles = [
  "src/filter/index.ts",
  "src/filter/filter.ts",
  filterTest,
];
export const hasFilter = filterFiles.some((path) =>
  lstatSync(path, { throwIfNoEntry: false }),
);
const requiredFiles = {
  // Round-robin order keeps impact, full and weekly on separate workers.
  root: [
    "tools/bootstrap.test.ts",
    "tools/ci/benchmark.test.ts",
    "tools/ci/doctor.test.ts",
    "tools/ci/fast.test.ts",
    "tools/ci/offline.test.ts",
    "tools/ci/full.test.ts",
    "tools/ci/hooks.test.ts",
    "tools/ci/hosted.test.ts",
    "tools/ci/impact.test.ts",
    "tools/ci/gate.test.ts",
    "tools/ci/promotion.test.ts",
    "tools/ci/release.test.ts",
    "tools/ci/report.test.ts",
    "tools/ci/supply-chain.test.ts",
    "tools/ci/weekly.test.ts",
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
const testFile = z.enum([...Object.values(requiredFiles).flat(), filterTest]);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const revision = z.string().regex(/^[a-f0-9]{40}$/);
const candidate = z.strictObject({
  head: revision,
  coverageBase: revision.nullable(),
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
export const safetyCases = [
  ...[
    "filter-invoice",
    "filter-payment-domain",
    "filter-opted-in",
    "filter-urgent-sms",
    "filter-instructions",
    "filter-truncated",
    "filter-false-negative",
    "filter-invalid-event",
    "filter-invalid-prediction",
    "filter-timeout",
    "filter-restart",
  ].map((id) => ({ id, file: filterTest })),
  { id: "ci-forced-false-negative", file: "tools/ci/gate.test.ts" },
] as const;
const safety = z.enum(safetyCases.map(({ id }) => id));
function requiredSafety(files: string[]) {
  return safetyCases
    .filter(({ file }) => files.includes(file))
    .map(({ id }) => id);
}

export const obligation = z.strictObject({
  ...identity,
  files: z.array(testFile),
  safety: z.array(safety),
  artifact: z.string().regex(/^[a-z-]+(?:-\d+)?\.json$/),
  required: z.boolean(),
  reason: z.enum(["full", "never-introduced"]),
});
export function registry(filter: boolean) {
  const obligations: z.infer<typeof obligation>[] = [];
  for (const [job, command] of fullCommands) {
    const suite = command === "test" ? testSuite[job] : null;
    const files = suite ? [...requiredFiles[suite]] : [];
    if (filter && suite === "root") files.push(filterTest);
    obligations.push({
      job,
      suite,
      shard: suite ? 1 : null,
      files,
      safety: requiredSafety(files),
      artifact: job + ".json",
      required: true,
      reason: "full",
    });
  }
  for (const job of products) {
    const active = filter && job === "local-filter";
    obligations.push({
      job,
      suite: null,
      shard: null,
      artifact: job + ".json",
      files: [],
      safety: [],
      required: active,
      reason: active ? "full" : "never-introduced",
    });
  }
  const localPlan = partition(obligations);
  const manifest = planSchema(localPlan);
  const gateManifest = manifest.extend({
    obligations: z
      .array(obligation)
      .refine((items) => matchesObligations(items, obligations)),
  });
  return { obligations, localPlan, manifest, gateManifest };
}

const targets = {
  changedLines: 90,
  changedBranches: 85,
  criticalLines: 95,
} as const;
const rootShards = z
  .enum(["2", "4"])
  .optional()
  .safeParse(process.env["MELIAN_TEST_SHARDS"]);

export function partition<T extends ExpectedJob>(
  jobs: T[],
  policy = execution,
): T[] {
  return jobs.flatMap((item) => {
    const requested = item.job === "tests" ? Number(rootShards.data ?? 1) : 1;
    const parts = z
      .literal([1, 2, 4])
      .parse(policy[item.job]?.shards ?? requested);
    if (!item.required || parts === 1) return [item];
    if (item.job !== "tests" || parts > item.files.length) throw Error();
    return Array.from({ length: parts }, (_, index) => {
      const files = item.files.filter((_, offset) => offset % parts === index);
      return {
        ...item,
        shard: index + 1,
        files,
        safety: requiredSafety(files),
        artifact: item.job + "-" + (index + 1) + ".json",
      };
    });
  });
}
function planSchema(localPlan: ExpectedJob[]) {
  return z.strictObject({
    coverageTargets: z.strictObject({
      changedLines: z.literal(targets.changedLines),
      changedBranches: z.literal(targets.changedBranches),
      criticalLines: z.literal(targets.criticalLines),
    }),
    version: z.literal(1),
    run: z.uuid(),
    candidate,
    obligations: z
      .array(obligation)
      .refine(
        (items) => rootShards.success && isDeepStrictEqual(items, localPlan),
      ),
  });
}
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
      safety: requiredSafety(files),
      shard: index + 1,
      artifact: job.job + "-" + (index + 1) + ".json",
    }));
  });
  return isDeepStrictEqual(items, expected);
}

const current = registry(hasFilter);
export const { manifest, gateManifest, obligations } = current;
const { localPlan } = current;

const count = z.int().nonnegative();
const totals = z.strictObject({
  passed: count,
  failed: count,
  skipped: count,
});
export const counts = totals.extend({
  additional: totals,
  byFile: z.array(
    totals
      .extend({
        file: testFile,
        firstFailure: z.int().positive().optional(),
      })
      .refine(
        (row) =>
          row.firstFailure === undefined ||
          (row.failed > 0 && row.firstFailure <= row.passed + row.skipped + 1),
      ),
  ),
});
export const coverage = z.strictObject({
  changedLines: z.union([
    z.literal("unavailable-no-base"),
    z
      .strictObject({ hit: count, total: count, unmeasuredFiles: count })
      .refine(({ hit, total }) => hit <= total),
  ]),
  changedBranches: z.literal("unavailable"),
  criticalLines: z.union([
    z.literal("never-introduced"),
    z
      .strictObject({ hit: count, total: z.int().positive() })
      .refine(({ hit, total }) => hit <= total),
  ]),
});

export function belowTarget(result: z.infer<typeof coverage>): boolean {
  const lines = result.changedLines;
  const critical = result.criticalLines;
  if (
    typeof critical !== "string" &&
    BigInt(critical.hit) * 100n <
      BigInt(critical.total) * BigInt(targets.criticalLines)
  )
    return true;
  return (
    typeof lines !== "string" &&
    BigInt(lines.hit) * 100n <
      BigInt(lines.total) * BigInt(targets.changedLines)
  );
}

const common = {
  version: z.literal(1),
  candidate,
  plan: digest,
  ...identity,
  queueMs: count,
  durationMs: count,
  counts: counts.nullable(),
  safety: z.array(safety).optional(),
  coverage: coverage.optional(),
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
        "coverage-below-target",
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
    const belowThreshold = record.reason === "coverage-below-target";
    // The gate reconciles one combined measurement across partitioned reports.
    if (record.coverage) {
      if (
        job.job !== "tests" ||
        (outcome !== "passed" && !belowThreshold) ||
        belowTarget(record.coverage) !== belowThreshold ||
        (record.candidate.coverageBase === null) !==
          (record.coverage.changedLines === "unavailable-no-base")
      )
        return false;
    } else if (
      belowThreshold ||
      (outcome === "passed" && job.artifact === "tests.json")
    )
      return false;
    if ((outcome === "passed" || belowThreshold) && job.safety.length) {
      if (!isDeepStrictEqual(record.safety, job.safety)) return false;
    } else if (record.safety) return false;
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
      (outcome === "failed" && !belowThreshold) ||
      (observed.failed === 0 && observed.passed > 0)
    );
  });
}

export const evidence = evidenceFor(localPlan);

type Result = z.infer<typeof evidence>;
export type Verdict<T extends Result = Result> = T extends Result
  ? Pick<T, "outcome" | "reason" | "counts" | "coverage">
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

function fullCoverageBase() {
  const base = process.env["MELIAN_COVERAGE_BASE"];
  try {
    const ref =
      base === undefined ? "refs/remotes/origin/develop" : revision.parse(base);
    return git("merge-base", "HEAD", ref).trim();
  } catch {
    if (base !== undefined) throw Error();
    return null;
  }
}

export function currentCandidate(
  coverageBase = fullCoverageBase(),
): z.infer<typeof candidate> {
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
  return candidate.parse({ head, coverageBase, files: hash.digest("hex") });
}

export function fullPlan(
  run: string = randomUUID(),
  coverageBase?: string | null,
): z.infer<typeof manifest> {
  return manifest.parse({
    coverageTargets: targets,
    version: 1,
    run,
    candidate: currentCandidate(coverageBase),
    obligations: localPlan,
  });
}
