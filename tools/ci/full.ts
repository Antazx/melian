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
import { fullCommands, commandDirectory } from "./commands";
import { formatCache, cacheDirectory } from "./static-cache";
import { jobVerdict } from "./junit";
import {
  currentCandidate,
  evidence,
  evidenceFor,
  fullPlan,
  products,
  type Verdict,
} from "./manifest";

type Result = z.infer<typeof evidence>;
function execute(
  job: Result["job"],
  files: string[],
  file: string,
  report: string,
  home: string,
  usage: Usage,
): Verdict {
  const command = fullCommands.find(([id]) => id === job);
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
  try {
    const result = Bun.spawnSync(
      [bun, "--no-install", "--no-env-file", tool, ...args, ...reporter],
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
        timeout: loop ? 600_000 : 120_000,
      },
    );
    usage.cpuUs = Number(result.resourceUsage.cpuTime.total);
    usage.peakBytes = result.resourceUsage.maxRSS;
    return jobVerdict(
      result.exitCode,
      Boolean(result.signalCode),
      tool === "test" ? report : null,
      files,
      cwd,
    );
  } catch {
    return {
      outcome: "infrastructure_failure",
      reason: "interrupted",
      counts: null,
    };
  } finally {
    if (tool === "test") rmSync(report, { force: true });
  }
}

type Selection = ReturnType<typeof fullPlan> | ReturnType<typeof affectedPlan>;

function executePlan(expected: Selection, home: string) {
  const cache =
    "impact" in expected ? undefined : cacheDirectory(process.argv.slice(2));
  const measurements = [];
  const dir = mkdtempSync(join(tmpdir(), "melian-full-"));
  const file = join(dir, "manifest.json");
  const content = JSON.stringify(expected, null, 2) + "\n";
  const plan = Bun.SHA256.hash(content, "hex");
  writeFileSync(file, content, { flag: "wx" });
  console.log("Evidence: " + dir);
  const ready = performance.now();
  let pendingFormat: ReturnType<typeof formatCache>;
  const jobs = [];
  const jobEvidence = evidenceFor(expected.obligations);
  for (const {
    job,
    suite,
    shard,
    artifact,
    required,
    reason,
    files,
  } of expected.obligations) {
    const start = performance.now();
    const usage: Usage = { cpuUs: null, peakBytes: null };
    const entry =
      job === "loop-format" && cache
        ? formatCache(cache, expected.candidate.files)
        : undefined;
    let verdict: Verdict;
    if (reason === "outside-scope")
      verdict = { outcome: "not_affected", reason, counts: null };
    else if (entry?.hit)
      verdict = { outcome: "cached", reason: "cache-hit", counts: null };
    else
      verdict = execute(job, files, file, join(dir, job + ".xml"), home, usage);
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
      durationMs: Math.round(performance.now() - start),
      ...verdict,
    });
    measurements.push({
      record,
      queueMs: required ? Math.round(start - ready) : 0,
      usage,
    });
    const bytes = JSON.stringify(record, null, 2) + "\n";
    writeFileSync(join(dir, artifact), bytes, { flag: "wx" });
    jobs.push({
      artifact,
      outcome: verdict.outcome,
      cacheKey: verdict.outcome === "cached" ? entry?.key : undefined,
      sha256: Bun.SHA256.hash(bytes, "hex"),
    });
    console.log(
      job,
      record.outcome,
      record.reason,
      record.durationMs + " ms",
      record.counts ?? "",
    );
    if (required && record.outcome !== "passed" && record.outcome !== "cached")
      process.exitCode = 1;
  }
  if (
    JSON.stringify(expected.candidate) !== JSON.stringify(currentCandidate()) ||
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
      env: { HOME: home, PATH: "/usr/bin:/bin" },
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

  return { dir, gate, measurements };
}

export function runPlan(
  expected: Selection,
  started: number,
  verifyImpact?: () => void,
): void {
  const home = mkdtempSync(join(tmpdir(), "melian-full-home-"));
  let execution;
  try {
    execution = executePlan(expected, home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
  const { dir, gate, measurements } = execution;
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
      { mode, gate: decision ?? "infrastructure_failure" },
      Math.round(performance.now() - started),
      measurements.map(({ record, queueMs, usage }) =>
        observed(record, queueMs, usage),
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
    runPlan(fullPlan(), started);
  } catch {
    console.error(
      "check:full infrastructure_failure: invalid invocation, candidate, plan or evidence",
    );
    process.exitCode = 2;
  }
