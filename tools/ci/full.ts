import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import type { z } from "zod";
import { fullCommands } from "./commands";
import { counts, currentCandidate, evidence, fullPlan } from "./manifest";

type Result = z.infer<typeof evidence>;
type Verdict = Pick<Result, "outcome" | "reason" | "counts">;

function testCounts(report: string): z.infer<typeof counts> {
  // Keep only the pinned Bun reporter's aggregate header. Test names are private.
  const header = readFileSync(report, "utf8").split("\n", 2)[1] ?? "";
  const match =
    /^<testsuites name="bun test" tests="(\d+)" assertions="\d+" failures="(\d+)" skipped="(\d+)" time="[\d.]+">$/.exec(
      header,
    );
  if (!match) throw Error();
  const failed = Number(match[2]);
  const skipped = Number(match[3]);
  return counts.parse({
    passed: Number(match[1]) - failed - skipped,
    failed,
    skipped,
  });
}

function execute(
  job: Result["job"],
  files: string[],
  file: string,
  report: string,
): Verdict {
  const command = fullCommands.find(([id]) => id === job);
  if (!command && job !== "local-filter" && job !== "static-demo")
    throw Error();
  if (!command)
    return {
      outcome: "intentionally_skipped",
      reason: "never-introduced",
      counts: null,
    };
  const [, tool, ...args] = command;
  const loop = job.startsWith("loop-");
  let cwd = loop ? "tools/loop" : ".";
  if (job === "architecture") cwd = "tools";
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
      [bun, "--no-install", tool, ...args, ...reporter],
      {
        cwd,
        env: { ...process.env, JITI_FS_CACHE: "false", MELIAN_MANIFEST: file },
        stdout: "ignore",
        stderr: "ignore",
        timeout: loop ? 600_000 : 120_000,
      },
    );
    if (result.signalCode)
      return {
        outcome: "infrastructure_failure",
        reason: "interrupted",
        counts: null,
      };
    let totals = null;
    if (tool === "test") {
      try {
        totals = testCounts(report);
      } catch {
        return {
          outcome: "infrastructure_failure",
          reason: "invalid-report",
          counts: null,
        };
      }
      if (!totals.passed && !totals.failed)
        return { outcome: "failed", reason: "empty-suite", counts: totals };
    }
    if (result.exitCode !== 0 || totals?.failed)
      return { outcome: "failed", reason: "nonzero-exit", counts: totals };
    return { outcome: "passed", reason: "completed", counts: totals };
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

function main() {
  if (process.argv.length !== 2) throw Error();
  const expected = fullPlan();
  const dir = mkdtempSync(join(tmpdir(), "melian-full-"));
  const file = join(dir, "manifest.json");
  const content = JSON.stringify(expected, null, 2) + "\n";
  const plan = Bun.SHA256.hash(content, "hex");
  writeFileSync(file, content, { flag: "wx" });
  console.log("Evidence: " + dir);
  for (const {
    job,
    suite,
    shard,
    artifact,
    required,
    files,
  } of expected.obligations) {
    const start = performance.now();
    const verdict = execute(job, files, file, join(dir, job + ".xml"));
    const record = evidence.parse({
      version: 1,
      candidate: expected.candidate,
      plan,
      job,
      suite,
      shard,
      durationMs: Math.round(performance.now() - start),
      ...verdict,
    });
    writeFileSync(join(dir, artifact), JSON.stringify(record, null, 2) + "\n", {
      flag: "wx",
    });
    console.log(
      job,
      record.outcome,
      record.reason,
      record.durationMs + " ms",
      record.counts ?? "",
    );
    if (required && record.outcome !== "passed") process.exitCode = 1;
  }
  if (
    JSON.stringify(expected.candidate) !== JSON.stringify(currentCandidate()) ||
    readFileSync(file, "utf8") !== content
  )
    throw Error();
}
try {
  main();
} catch {
  console.error(
    "check:full infrastructure_failure: invalid invocation, candidate, plan or evidence",
  );
  process.exitCode = 2;
}
