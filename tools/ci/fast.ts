import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { jobVerdict } from "./junit";
import { currentCandidate } from "./manifest";
import { observed, recordMetrics, type JobMeasurement } from "./metrics";
import { commands, commandDirectory } from "./commands";

const jobs = z.coerce
  .number()
  .int()
  .min(1)
  .max(4)
  .parse(process.env["MELIAN_FAST_JOBS"] ?? 2);
const start = performance.now();
const remaining = commands.values();
const measurements: JobMeasurement[] = [];
const candidate = existsSync(".git") ? currentCandidate(null) : null;
const directory = mkdtempSync(join(tmpdir(), "melian-fast-"));
const ready = performance.now();

async function worker() {
  for (const [name, ...args] of remaining) {
    const started = performance.now();
    const cwd = commandDirectory(name);
    const report = name === "tests" ? join(directory, "tests.xml") : null;
    const reporter = report
      ? ["--reporter=junit", "--reporter-outfile=" + report]
      : [];
    const command = [process.execPath, "--no-install", ...args];
    const child = Bun.spawn([...command, ...reporter], {
      cwd,
      // Knip loads jiti. Its cache must not change the verified installation.
      env: { ...process.env, JITI_FS_CACHE: "false" },
      stdout: "inherit",
      stderr: "inherit",
    });
    const exitCode = await child.exited;
    const usage = child.resourceUsage();
    const verdict = jobVerdict(
      exitCode,
      Boolean(child.signalCode),
      report,
      [],
      cwd,
    );
    measurements.push(
      observed(
        {
          job: name,
          durationMs: Math.round(performance.now() - started),
          ...verdict,
        },
        Math.round(started - ready),
        {
          cpuUs: usage ? Number(usage.cpuTime.total) : null,
          peakBytes: usage?.maxRSS ?? null,
        },
      ),
    );
    if (verdict.outcome !== "passed") {
      process.exitCode = 1;
      const rerun = command.map((arg) => Bun.$.escape(arg)).join(" ");
      console.error(`FAIL ${name} (from ${cwd}): JITI_FS_CACHE=false ${rerun}`);
    } else {
      console.log(`PASS ${name}`);
    }
  }
}

try {
  await Promise.all(Array.from({ length: jobs }, worker));
  const durationMs = Math.round(performance.now() - start);
  console.log(`check:fast ${durationMs} ms (target <10 s)`);
  try {
    recordMetrics(
      directory,
      crypto.randomUUID(),
      candidate,
      { mode: "fast", fastJobs: jobs },
      durationMs,
      measurements,
    );
  } catch {
    console.error("check:fast infrastructure_failure: metrics unavailable");
    if (!process.exitCode) process.exitCode = 2;
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
