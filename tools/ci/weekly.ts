import { isDeepStrictEqual } from "node:util";
import { join, dirname } from "node:path";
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
import { affectedPlan, holdFile } from "./impact";
import { currentCandidate, fullPlan, git, evidenceFor } from "./manifest";
import { gateDecisions, measurement } from "./metrics";
import { combine } from "./weekly-history";
import { readEvidence } from "./gate";

const bun = [process.execPath, "--no-install", "--no-env-file"];
function validate(
  plan: ReturnType<typeof affectedPlan> | ReturnType<typeof fullPlan>,
  base: string,
  root: string,
) {
  const affected = "impact" in plan;
  const env = {
    HOME: process.env["HOME"],
    PATH: "/usr/bin:/bin",
    TMPDIR: root,
    GITHUB_ACTIONS: process.env["GITHUB_ACTIONS"],
    MELIAN_EXECUTION: process.env["MELIAN_EXECUTION"],
    MELIAN_COVERAGE_BASE: base,
    MELIAN_FULL_JOBS: "1",
  };
  const command = affected
    ? ["check:affected", "--base", base]
    : ["check:full"];
  const child = Bun.spawnSync([...bun, "run", ...command], {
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
  const run = z.object({ run: z.uuid() }).parse(raw).run;
  if (!isDeepStrictEqual(raw, { ...plan, run })) throw Error();
  const gate = Bun.spawnSync(
    [...bun, "tools/ci/gate.ts", dir, dir + ".receipt.json"],
    { env, timeout: 15000 },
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
    metrics.run !== run ||
    metrics.cohort.bun !== Bun.version ||
    metrics.cohort.os !== process.platform ||
    metrics.cohort.arch !== process.arch ||
    metrics.cohort.location !==
      (env.GITHUB_ACTIONS === "true" ? "hosted" : "local") ||
    metrics.jobs.length !== plan.obligations.length ||
    metrics.mode !== (affected ? "affected" : "full") ||
    metrics.candidate !== Bun.SHA256.hash(JSON.stringify(plan.candidate), "hex")
  )
    throw Error();
  const records = plan.obligations.map((item) =>
    evidenceFor([item]).parse(readEvidence(join(dir, item.artifact))),
  );
  for (const row of records) {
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
  }
  return { metrics, records, decision };
}

function securityChecks(head: string) {
  function run(args: string[]) {
    try {
      const result = Bun.spawnSync(args, {
        timeout: 120000,
        env: {
          PATH: "/usr/bin:/bin",
          GIT_NO_LAZY_FETCH: "1",
          GITLEAKS_CONFIG_TOML: "[extend]\nuseDefault = true",
        },
        stdout: "ignore",
        stderr: "ignore",
      });
      return result.success ? "passed" : "failed";
    } catch {
      return "unavailable";
    }
  }
  return {
    inventory: run([...bun, "tools/ci/supply-chain.ts", "inventory", head]),
    secrets: run([
      "./.melian-tools/gitleaks",
      "git",
      "--ignore-gitleaks-allow",
      "--redact",
      "--no-banner",
      "--log-opts=--all",
      ".",
    ]),
    advisories: "unavailable",
  };
}

function doctor(
  root: string,
  affected: ReturnType<typeof validate>,
  full: ReturnType<typeof validate>,
  selectorMiss: boolean,
) {
  const pkg = z
    .object({ scripts: z.record(z.string(), z.string()) })
    .parse(JSON.parse(readFileSync("package.json", "utf8")));
  if (!pkg.scripts["ci:doctor"]) return "not-introduced";
  const history = join(root, "history");
  mkdirSync(history);
  const comparison = {
    ...full.metrics,
    run: crypto.randomUUID(),
    selectorMiss,
  };
  for (const sample of [affected.metrics, comparison])
    writeFileSync(join(history, sample.run + ".json"), JSON.stringify(sample), {
      flag: "wx",
      mode: 0o600,
    });
  const result = Bun.spawnSync(
    [...bun, "run", "ci:doctor", "--history", history],
    { timeout: 30000, env: { HOME: root, PATH: "/usr/bin:/bin" } },
  );
  if (!result.success) return "failed";
  const status = z
    .object({
      evidence: z.object({
        selectorMiss: z.enum(["triggered", "below", "insufficient"]),
      }),
    })
    .parse(JSON.parse(result.stdout.toString()));
  return status.evidence.selectorMiss;
}

function audit() {
  const [, ref] = z
    .tuple([z.literal("--base"), z.string()])
    .parse(process.argv.slice(2));
  const selected = affectedPlan(ref);
  const base = selected.impact.mergeBase;
  if (!base || git("status", "--porcelain")) throw Error();
  process.env["MELIAN_COVERAGE_BASE"] = base;
  const expected = fullPlan();
  const root = realpathSync(mkdtempSync(join(tmpdir(), "melian-weekly-")));
  const affected = validate(affectedPlan(base), base, root);
  const full = validate(expected, base, root);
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
  let hold = combine(
    process.env["MELIAN_PREVIOUS_HOLDS"] ?? "none",
    missed.size ? scope : undefined,
  );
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
    diagnosis = doctor(root, affected, full, missed.size > 0);
  } catch {
    diagnosis = "failed";
  }
  const report = {
    security,
    doctor: diagnosis,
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
  if (missed.size) {
    if (scope !== "documentation" && scope !== "functional" && scope !== "loop")
      throw Error();
    writeFileSync(holdFile(scope), JSON.stringify(report) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
  }
  console.log(JSON.stringify(report));
  if (
    ![
      affected.decision,
      full.decision,
      security.inventory,
      security.secrets,
    ].every((result) => result === "passed") ||
    unstable.size ||
    hold !== "none" ||
    diagnosis === "failed"
  )
    process.exitCode = 1;
}
try {
  audit();
} catch {
  console.error(
    "ci:weekly infrastructure_failure: invalid candidate, invocation or evidence",
  );
  process.exitCode = 2;
}
