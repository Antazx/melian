import { lstatSync, realpathSync } from "node:fs";
import { join, dirname } from "node:path";
import type { z } from "zod";
import type { affectedManifest } from "./impact";
import { manifest, evidenceFor, type evidence } from "./manifest";
import {
  gateDecisions,
  measurement,
  type Measurement,
  type JobMeasurement,
} from "./metrics";
import { readEvidence } from "./gate";

type Request = {
  command: "check:affected" | "check:full";
  base: string;
  root: string;
  hosted: boolean;
  serial?: boolean;
  verifyPlan: (plan: Plan) => void;
};

type Plan = z.infer<typeof manifest> | z.infer<typeof affectedManifest>;
type Validation = {
  dir: string;
  plan: Plan;
  metrics: Measurement;
  jobs: {
    item: Plan["obligations"][number];
    row: z.infer<typeof evidence>;
    sample: JobMeasurement;
  }[];
  decision: Exclude<(typeof gateDecisions)[number], "invalid_evidence">;
};

export async function runValidation({
  command,
  base,
  root,
  hosted,
  serial,
  verifyPlan,
}: Request): Promise<Validation> {
  const bun = [process.execPath, "--no-install", "--no-env-file"];
  const affected = command === "check:affected";
  const env = {
    HOME: process.env["HOME"],
    PATH: "/usr/bin:/bin",
    TMPDIR: root,
    GITHUB_ACTIONS: hosted ? "true" : undefined,
    MELIAN_EXECUTION: hosted ? "native" : process.env["MELIAN_EXECUTION"],
    MELIAN_COVERAGE_BASE: affected ? undefined : base,
    MELIAN_TEST_SHARDS: process.env["MELIAN_TEST_SHARDS"],
    MELIAN_FULL_JOBS: serial ? "1" : undefined,
  };
  const args = affected ? [command, "--base", base] : [command];
  const child = Bun.spawnSync([...bun, "run", ...args], {
    env,
    timeout: 1800000,
  });
  const paths = [...child.stdout.toString().matchAll(/^Evidence: (.+)$/gm)];
  const dir = paths[0]?.[1];
  if (
    paths.length !== 1 ||
    !dir ||
    !lstatSync(dir).isDirectory() ||
    dirname(realpathSync(dir)) !== root
  )
    throw Error();
  const raw = readEvidence(join(dir, "manifest.json"));
  const plan = affected
    ? (await import("./impact")).affectedManifest.parse(raw)
    : manifest.parse(raw);
  verifyPlan(plan);
  const gate = Bun.spawnSync(
    [...bun, "tools/ci/gate.ts", dir, dir + ".receipt.json"],
    {
      env: { PATH: env.PATH, MELIAN_COVERAGE_BASE: env.MELIAN_COVERAGE_BASE },
      timeout: 15000,
    },
  );
  const decision = gateDecisions[gate.exitCode];
  const metrics = measurement.parse(readEvidence(dir + ".metrics.json"));
  if (
    !decision ||
    decision === "invalid_evidence" ||
    child.signalCode ||
    gate.signalCode ||
    child.exitCode !== (gate.success ? 0 : 1) ||
    metrics.gate !== decision ||
    metrics.run !== plan.run ||
    metrics.cohort.bun !== Bun.version ||
    metrics.cohort.os !== process.platform ||
    metrics.cohort.arch !== process.arch ||
    metrics.cohort.location !== (hosted ? "hosted" : "local") ||
    (hosted && metrics.cohort.execution !== "native") ||
    metrics.jobs.length !== plan.obligations.length ||
    metrics.mode !== (affected ? "affected" : "full") ||
    metrics.candidate !== Bun.SHA256.hash(JSON.stringify(plan.candidate), "hex")
  )
    throw Error();
  const jobs = plan.obligations.map((item) => {
    const row = evidenceFor([item]).parse(
      readEvidence(join(dir, item.artifact)),
    );
    const shard =
      row.job === "tests" && metrics.testShards ? row.shard : undefined;
    const job = metrics.jobs.find(
      (item) => item.job === row.job && item.shard === shard,
    );
    if (
      !job ||
      job.outcome !== row.outcome ||
      job.reason !== row.reason ||
      job.executed !==
        (row.counts ? row.counts.passed + row.counts.failed : null) ||
      job.skipped !== (row.counts?.skipped ?? null) ||
      job.durationMs !== row.durationMs ||
      job.queueMs !== row.queueMs
    )
      throw Error();
    return { item, row, sample: job };
  });
  return { dir, plan, metrics, jobs, decision };
}
