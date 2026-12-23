import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdtempSync,
  realpathSync,
  writeFileSync,
  lstatSync,
  readFileSync,
  mkdirSync,
} from "node:fs";
import { z } from "zod";
import { affectedPlan, auditScopes, holdFile } from "./impact";
import { currentCandidate, fullPlan, git, jobName } from "./manifest";
import { measurement, type Measurement } from "./metrics";
import { verifiedScanner } from "./gitleaks";
import { diagnosisTopic } from "./doctor";
import { metrics } from "./doctor-history";
import { combine } from "./weekly-history";
import { runValidation } from "./validation";

const bun = [process.execPath, "--no-install", "--no-env-file"];
async function validate(
  expected: ReturnType<typeof affectedPlan> | ReturnType<typeof fullPlan>,
  base: string,
  root: string,
) {
  const result = await runValidation({
    command: "impact" in expected ? "check:affected" : "check:full",
    base,
    root,
    hosted: process.env["GITHUB_ACTIONS"] === "true",
    serial: true,
    verifyPlan(plan) {
      if (!isDeepStrictEqual(plan, { ...expected, run: plan.run }))
        throw Error();
    },
  });
  return { ...result, records: result.jobs.map((job) => job.row) };
}

function securityChecks(head: string) {
  if (process.env["GITHUB_ACTIONS"] === "true") {
    const state =
      process.env["MELIAN_INTEGRITY_SHA"] === head ? "passed" : "unavailable";
    return {
      source: "provider",
      inventory: state,
      secrets: state,
      advisories: "unavailable",
    };
  }
  function run(args: string[]) {
    try {
      const result = Bun.spawnSync(args, {
        timeout: 120000,
        env: {
          PATH: "/usr/bin:/bin",
          TMPDIR: tmpdir(),
          GIT_NO_REPLACE_OBJECTS: "1",
          GIT_NO_LAZY_FETCH: "1",
          GITLEAKS_CONFIG_TOML: "[extend]\nuseDefault = true",
        },
        stdout: "ignore",
        stderr: "pipe",
      });
      if (result.stderr.length) return "unavailable";
      return result.success ? "passed" : "failed";
    } catch {
      return "unavailable";
    }
  }
  let secrets;
  try {
    secrets = run([
      verifiedScanner(),
      "git",
      "--ignore-gitleaks-allow",
      "--redact",
      "--no-banner",
      "--log-level=error",
      "--no-color",
      "--log-opts=" + head,
      ".",
    ]);
  } catch {
    secrets = "unavailable";
  }
  return {
    source: "local",
    inventory: run([...bun, "tools/ci/supply-chain.ts", "inventory", head]),
    secrets,
    advisories: "unavailable",
  };
}

const diagnosisReport = z
  .strictObject({
    reviews: z.partialRecord(
      diagnosisTopic,
      z
        .strictObject({
          status: z.enum(["scheduled", "warning", "escalated", "overdue"]),
          since: z.iso.date(),
        })
        .transform(({ status }) => status),
    ),
    releaseBlocked: z.boolean(),
    evidence: z.partialRecord(
      diagnosisTopic,
      z.enum(["waiting", "triggered", "below", "insufficient"]),
    ),
    readings: z.array(
      z.strictObject({
        metric: metrics,
        samples: z.int().positive(),
        breaches: z.int().nonnegative(),
        triggered: z.boolean(),
        cohort: measurement.shape.cohort,
        mode: measurement.shape.mode,
        testShards: measurement.shape.testShards,
        job: jobName.optional(),
        p95Ms: z.int().nonnegative().optional(),
      }),
    ),
    openings: z.array(diagnosisTopic),
  })
  .refine(
    ({ reviews, releaseBlocked }) =>
      Object.values(reviews).includes("overdue") === releaseBlocked,
  );

function doctor(
  root: string,
  affected: Measurement,
  full: Measurement,
  selectorMiss: boolean,
) {
  z.object({
    scripts: z.object({ "ci:doctor": z.string().trim().min(1) }),
  }).parse(JSON.parse(readFileSync("package.json", "utf8")));
  const history = join(root, "history");
  mkdirSync(history);
  const comparison = {
    ...full,
    run: crypto.randomUUID(),
    selectorMiss,
  };
  for (const sample of [affected, comparison])
    writeFileSync(join(history, sample.run + ".json"), JSON.stringify(sample), {
      flag: "wx",
      mode: 0o600,
    });
  const result = Bun.spawnSync(
    [...bun, "run", "ci:doctor", "--history", history],
    { timeout: 30000, env: { HOME: root, PATH: "/usr/bin:/bin" } },
  );
  if (!result.success) throw Error();
  const { evidence, readings, openings, reviews, releaseBlocked } =
    diagnosisReport.parse(JSON.parse(result.stdout.toString()));
  const outcome = evidence.selectorMiss;
  const summary = { doctor: outcome, openings, reviews, releaseBlocked };
  if (full.gate === "infrastructure_failure") {
    if (outcome !== "insufficient") throw Error();
    return summary;
  }
  const expected = selectorMiss ? "triggered" : "below";
  const comparisons = readings.filter((row) => row.metric === "selectorMiss");
  const [reading] = comparisons;
  if (
    outcome !== expected ||
    comparisons.length !== 1 ||
    !reading ||
    reading.mode !== "full" ||
    reading.samples !== 1 ||
    reading.breaches !== Number(selectorMiss) ||
    reading.triggered !== selectorMiss ||
    !isDeepStrictEqual(reading.cohort, full.cohort)
  )
    throw Error();
  return summary;
}

async function audit() {
  const [, ref] = z
    .tuple([z.literal("--base"), z.string()])
    .parse(process.argv.slice(2));
  const selected = affectedPlan(ref);
  const base = selected.impact.mergeBase;
  if (!base || git("status", "--porcelain")) throw Error();
  process.env["MELIAN_COVERAGE_BASE"] = base;
  const expected = fullPlan();
  const root = realpathSync(mkdtempSync(join(tmpdir(), "melian-weekly-")));
  const affected = await validate(affectedPlan(base), base, root);
  const full = await validate(expected, base, root);
  if (
    !isDeepStrictEqual(selected.candidate, currentCandidate()) ||
    !isDeepStrictEqual(affectedPlan(ref, selected.run), selected) ||
    affected.metrics.run === full.metrics.run ||
    !isDeepStrictEqual(affected.metrics.cohort, full.metrics.cohort)
  )
    throw Error();
  const missed = new Set<string>();
  const unstable = new Set<string>();
  const flaky = new Set<string>();
  for (const row of full.records) {
    const other = affected.records.find(
      (item) =>
        item.job === row.job &&
        (item.outcome === "not_affected" || item.shard === row.shard),
    );
    if (!other) throw Error();
    if (
      other.outcome === "flaky" ||
      row.outcome === "flaky" ||
      (other.outcome === "failed" && row.outcome === "passed")
    )
      flaky.add(row.job);
    if (other.outcome === "not_affected") {
      if (row.outcome === "failed" || row.outcome === "flaky")
        missed.add(row.job);
    } else if (
      row.outcome !== other.outcome ||
      row.reason !== other.reason ||
      !isDeepStrictEqual(row.counts, other.counts)
    )
      unstable.add(row.job);
  }
  const scope = selected.impact.reason;
  const suspended = missed.size ? auditScopes(selected.impact.components) : [];
  const prior = process.env["MELIAN_PREVIOUS_HOLDS"] ?? "none";
  let hold = combine(prior === "recovery" ? "none" : prior);
  for (const category of suspended) hold = combine(hold, category);
  for (const category of [
    "all",
    "documentation",
    "functional",
    "loop",
  ] as const) {
    if (lstatSync(holdFile(category), { throwIfNoEntry: false }))
      hold = category === "all" ? "all" : combine(hold, category);
  }
  const security = securityChecks(expected.candidate.head);
  let diagnosis;
  try {
    diagnosis = doctor(root, affected.metrics, full.metrics, missed.size > 0);
  } catch {
    diagnosis = { doctor: "failed" };
  }
  const failed =
    ![
      affected.decision,
      full.decision,
      security.inventory,
      security.secrets,
    ].every((result) => result === "passed") ||
    unstable.size > 0 ||
    hold !== "none" ||
    diagnosis.doctor === "failed";
  // Older stacked branches cannot infer a recovery from their own policy.
  if (failed && prior === "recovery") hold = "all";
  const report = {
    security,
    ...diagnosis,
    hold,
    candidate: expected.candidate,
    base,
    scope,
    selectorMiss: missed.size > 0,
    missed: [...missed],
    unstable: [...unstable],
    flaky: [...flaky],
    durationDeltaMs: full.metrics.durationMs - affected.metrics.durationMs,
    affected: affected.decision,
    full: full.decision,
    affectedMetrics: affected.metrics,
    fullMetrics: full.metrics,
  };
  for (const category of suspended) {
    writeFileSync(holdFile(category), JSON.stringify(report) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
  }
  console.log(JSON.stringify(report));
  if (failed) process.exitCode = 1;
}
try {
  await audit();
} catch {
  console.error(
    "ci:weekly infrastructure_failure: invalid candidate, invocation or evidence",
  );
  process.exitCode = 2;
}
