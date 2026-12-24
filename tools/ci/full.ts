import { fullDiagnosis } from "./doctor";
import { gateDecisions, observed, recordMetrics, type Usage } from "./metrics";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import type { affectedPlan } from "./impact";
import type { z } from "zod";
import * as registered from "./commands";
import { fullCommands, commandDirectory, execution } from "./commands";
import { formatCache, cacheDirectory } from "./static-cache";
import { measureCoverage } from "./coverage";
import { jobVerdict } from "./junit";
import { processLimit, schedule } from "./scheduler";
import {
  belowTarget,
  currentCandidate,
  type evidence,
  evidenceFor,
  fullPlan,
  products,
  type Verdict,
} from "./manifest";

type Result = z.infer<typeof evidence>;
type Obligation = Selection["obligations"][number];

// detached gives this worker its own process group. Only the live leader's
// PID can authorize a signal to that group, never a PID read from a report.
async function timedOut(
  child: Bun.Subprocess,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = AbortSignal.timeout(timeoutMs);
  const expired = new Promise<boolean>((resolve) =>
    deadline.addEventListener("abort", () => resolve(true), { once: true }),
  );
  if (!(await Promise.race([child.exited.then(() => false), expired])))
    return false;
  if (child.pid <= 1 || child.exitCode !== null || child.signalCode)
    throw Error();
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch (error) {
    child.kill("SIGKILL");
    throw error;
  }
  const end = performance.now() + 1500;
  try {
    while (performance.now() < end) {
      await Bun.sleep(10);
      process.kill(-child.pid, 0);
    }
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH")
      return true;
    throw error;
  }
  throw Error("worker group did not stop");
}

function testInputs(task: Obligation, plan: Obligation[]) {
  if (task.job !== "tests") return [];
  if (task.shard !== 1) return task.files.map((path) => "./" + path);
  // Keep normal discovery on shard one, excluding only files assigned elsewhere.
  return plan
    .filter((other) => other.job === task.job && other.shard !== 1)
    .flatMap((other) =>
      other.files.map((path) => "--path-ignore-patterns=" + path),
    );
}

async function execute(
  task: Obligation,
  plan: Obligation[],
  file: string,
  home: string,
  limit: number,
  usage: Usage,
): Promise<Verdict> {
  const { job, files } = task;
  const report = join(home, "result.xml");
  const command =
    job === "local-filter" && task.required
      ? registered.filterCommand
      : fullCommands.find(([id]) => id === job);
  if (!command && !products.some((product) => product === job)) throw Error();
  if (!command)
    return {
      outcome: "intentionally_skipped",
      reason: "never-introduced",
      counts: null,
    };
  const [, tool, ...args] = command;
  const cwd = commandDirectory(command[0]);
  const loop = cwd === "tools/loop";
  if (
    files.some((path) => !existsSync(path)) ||
    (loop && !existsSync("tools/loop/package.json"))
  )
    return {
      outcome: "failed",
      reason: "required-capability-missing",
      counts: null,
    };
  const bun = loop
    ? resolve(cwd, "node_modules/@oven/bun-darwin-aarch64/bin/bun")
    : process.execPath;
  if (!existsSync(bun) || (tool !== "test" && !existsSync(join(cwd, tool))))
    return {
      outcome: "infrastructure_failure",
      reason: "missing-runtime",
      counts: null,
    };
  const reporter =
    tool === "test" ? ["--reporter=junit", "--reporter-outfile=" + report] : [];
  if (job === "tests")
    reporter.push(
      "--preload",
      "./tools/ci/coverage-preload.ts",
      "--coverage",
      "--coverage-reporter=lcov",
      "--coverage-dir=" + home,
    );
  const workers =
    job === "loop-tests" && limit > 1 ? ["--parallel=" + limit] : [];
  let result: Bun.Subprocess;
  try {
    result = Bun.spawn(
      [
        bun,
        "--no-install",
        "--no-env-file",
        tool,
        ...args,
        ...workers,
        ...testInputs(task, plan),
        ...reporter,
      ],
      {
        cwd,
        env: {
          HOME: home,
          PATH: "/usr/bin:/bin",
          JITI_FS_CACHE: "false",
          MELIAN_MANIFEST: file,
        },
        stdout: "ignore",
        stderr: "ignore",
        detached: true,
      },
    );
  } catch {
    return {
      outcome: "infrastructure_failure",
      reason: "interrupted",
      counts: null,
    };
  }
  try {
    const expired = await timedOut(
      result,
      execution[job]?.timeoutMs ?? (loop ? 600_000 : 120_000),
    );
    const exitCode = await result.exited;
    const resources = result.resourceUsage();
    usage.cpuUs = resources ? Number(resources.cpuTime.total) : null;
    usage.peakBytes = resources?.maxRSS ?? null;
    if (expired)
      return {
        outcome: "infrastructure_failure",
        reason: "timeout",
        counts: null,
      };
    return jobVerdict(
      exitCode,
      Boolean(result.signalCode),
      tool === "test" ? report : null,
      files,
      cwd,
    );
  } finally {
    if (tool === "test") rmSync(report, { force: true });
  }
}

type Selection = ReturnType<typeof fullPlan> | ReturnType<typeof affectedPlan>;

async function executePlan(expected: Selection, home: string) {
  const limit = processLimit();
  const cache =
    "impact" in expected ? undefined : cacheDirectory(process.argv.slice(2));
  const measurements: { record: Result; usage: Usage }[] = [];
  const dir = mkdtempSync(join(tmpdir(), "melian-full-"));
  const file = join(dir, "manifest.json");
  const content = JSON.stringify(expected, null, 2) + "\n";
  const plan = Bun.SHA256.hash(content, "hex");
  writeFileSync(file, content, { flag: "wx" });
  console.log("Evidence: " + dir);
  const ready = performance.now();
  let pendingFormat: ReturnType<typeof formatCache>;
  const jobs: {
    artifact: string;
    outcome: Result["outcome"];
    cacheKey: string | undefined;
    sha256: string;
  }[] = [];
  const jobEvidence = evidenceFor(expected.obligations);
  const parts: NonNullable<Result["counts"]>[] = [];
  const coverageHomes: string[] = [];
  const expectedParts = expected.obligations.filter(
    (item) => item.job === "tests" && item.required,
  ).length;
  await schedule<Obligation>(
    expected.obligations,
    limit,
    async (task, blocked) => {
      const { job, suite, shard, artifact, required } = task;
      const start = performance.now();
      const usage: Usage = { cpuUs: null, peakBytes: null };
      const entry =
        !blocked && job === "loop-format" && cache
          ? formatCache(cache, expected.candidate.files)
          : undefined;
      let verdict: Verdict;
      if (task.reason === "outside-scope") {
        verdict = {
          outcome: "not_affected",
          reason: task.reason,
          counts: null,
        };
      } else if (blocked) {
        verdict = {
          outcome: "infrastructure_failure",
          reason: "dependency-failed",
          counts: null,
        };
      } else if (entry?.hit) {
        verdict = { outcome: "cached", reason: "cache-hit", counts: null };
      } else {
        const worker = mkdtempSync(join(home, "worker-"));
        verdict = await execute(
          task,
          expected.obligations,
          file,
          worker,
          limit,
          usage,
        );
        // Only the last passing worker can decide coverage for the whole suite.
        if (job === "tests" && verdict.outcome === "passed") {
          coverageHomes.push(worker);
          if (coverageHomes.length === expectedParts) {
            try {
              const coverage = measureCoverage(
                coverageHomes,
                expected.candidate.coverageBase,
              );
              verdict = belowTarget(coverage)
                ? {
                    outcome: "failed",
                    reason: "coverage-below-target",
                    counts: verdict.counts,
                    coverage,
                  }
                : { ...verdict, coverage };
            } catch {
              verdict = {
                outcome: "infrastructure_failure",
                reason: "invalid-report",
                counts: null,
              };
            }
          }
        }
      }
      if (entry && cache && verdict.outcome === "passed") {
        if (formatCache(cache, expected.candidate.files)?.key !== entry.key)
          throw Error();
        pendingFormat = entry;
      }
      const record = jobEvidence.parse({
        version: 1,
        candidate: expected.candidate,
        plan,
        job,
        suite,
        shard,
        queueMs: required ? Math.round(start - ready) : 0,
        durationMs:
          blocked || !required ? 0 : Math.round(performance.now() - start),
        ...verdict,
        safety:
          (verdict.outcome === "passed" || verdict.coverage) &&
          task.safety.length
            ? task.safety
            : undefined,
      });
      measurements.push({ record, usage });
      const bytes = JSON.stringify(record, null, 2) + "\n";
      writeFileSync(join(dir, artifact), bytes, { flag: "wx" });
      jobs.push({
        artifact,
        outcome: record.outcome,
        cacheKey: record.outcome === "cached" ? entry?.key : undefined,
        sha256: Bun.SHA256.hash(bytes, "hex"),
      });
      console.log(
        job,
        record.outcome,
        record.reason,
        record.queueMs + " ms queued",
        record.durationMs + " ms",
        record.counts ?? "",
        record.safety ?? "",
        record.coverage ?? "",
      );
      const accepted =
        record.outcome === "passed" || record.outcome === "cached";
      if (required && !accepted) process.exitCode = 1;
      if (job === "tests" && record.counts) parts.push(record.counts);
      return accepted;
    },
  );
  if (expectedParts > 1 && expectedParts === parts.length) {
    const total = (key: "passed" | "failed" | "skipped") =>
      parts.reduce((sum, part) => sum + part[key], 0);
    console.log(
      "tests merged",
      total("passed"),
      "passed",
      total("failed"),
      "failed",
      total("skipped"),
      "skipped",
    );
  }
  if (
    JSON.stringify(expected.candidate) !==
      JSON.stringify(
        currentCandidate(
          "impact" in expected ? expected.impact.mergeBase : undefined,
        ),
      ) ||
    readFileSync(file, "utf8") !== content
  )
    throw Error();
  const receipt = dir + ".receipt.json";
  writeFileSync(receipt, JSON.stringify({ version: 1, plan, jobs }) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  console.log("Receipt: " + receipt);
  const gate = Bun.spawnSync(
    [
      process.execPath,
      "--no-install",
      "--no-env-file",
      "./tools/ci/gate.ts",
      dir,
      receipt,
      ...(cache ? ["--local-cache", cache] : []),
    ],
    {
      env: {
        HOME: home,
        PATH: "/usr/bin:/bin",
        MELIAN_COVERAGE_BASE: process.env["MELIAN_COVERAGE_BASE"],
      },
      stdout: "inherit",
      stderr: "ignore",
      timeout: 15_000,
    },
  );
  if (!gate.success && !process.exitCode) process.exitCode = 2;
  if (
    gate.success &&
    cache &&
    pendingFormat &&
    formatCache(cache, expected.candidate.files)?.key === pendingFormat.key
  )
    pendingFormat.save();

  return { dir, gate, measurements, limit };
}

export async function runPlan(
  expected: Selection,
  started: number,
  verifyImpact?: () => void,
): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), "melian-full-home-"));
  let completed;
  try {
    completed = await executePlan(expected, home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
  const { dir, gate, measurements, limit } = completed;
  const plannedTests = expected.obligations.filter(
    (task) => task.job === "tests",
  ).length;
  const testShards = plannedTests > 1 ? plannedTests : undefined;
  const mode = "impact" in expected ? "affected" : "full";
  if (mode === "affected") {
    if (!verifyImpact) throw Error();
    verifyImpact();
  }
  // Metrics are diagnostic. Validate and write them only after the gate has run.
  try {
    const decision = gate.signalCode
      ? "infrastructure_failure"
      : gateDecisions[gate.exitCode];
    recordMetrics(
      dir,
      expected.run,
      expected.candidate,
      {
        mode,
        fullJobs: limit,
        testShards,
        gate: decision ?? "infrastructure_failure",
      },
      Math.round(performance.now() - started),
      measurements.map(({ record, usage }) =>
        observed(
          record,
          record.queueMs,
          usage,
          testShards && record.job === "tests"
            ? (record.shard ?? undefined)
            : undefined,
        ),
      ),
    );
  } catch {
    console.error(`check:${mode} infrastructure_failure: metrics unavailable`);
    if (!process.exitCode) process.exitCode = 2;
  }
  if (mode === "full") {
    try {
      console.log("ci:doctor " + fullDiagnosis());
    } catch {
      console.error("ci:doctor invalid input");
      if (!process.exitCode) process.exitCode = 2;
    }
  }
}

if (import.meta.main)
  try {
    const started = performance.now();
    await runPlan(fullPlan(), started);
  } catch {
    console.error(
      "check:full infrastructure_failure: invalid invocation, candidate, plan or evidence",
    );
    process.exitCode = 2;
  }
