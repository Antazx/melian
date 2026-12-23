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
import { fullCommands, commandDirectory, execution } from "./commands";
import { parseJUnit } from "./junit";
import { processLimit, schedule } from "./scheduler";
import { currentCandidate, evidence, fullPlan, products } from "./manifest";

type Result = z.infer<typeof evidence>;
type Verdict<T extends Result = Result> = T extends Result
  ? Pick<T, "outcome" | "reason" | "counts">
  : never;

async function execute(
  job: Result["job"],
  files: string[],
  file: string,
  report: string,
  home: string,
  limit: number,
): Promise<Verdict> {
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
  const workers =
    job === "loop-tests" && limit > 1 ? ["--parallel=" + limit] : [];
  const inputs = execution[job]?.shards ? files.map((path) => "./" + path) : [];
  const deadline = AbortSignal.timeout(
    execution[job]?.timeoutMs ?? (loop ? 600_000 : 120_000),
  );
  try {
    const result = Bun.spawn(
      [
        bun,
        "--no-install",
        "--no-env-file",
        tool,
        ...args,
        ...workers,
        ...inputs,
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
        signal: deadline,
        killSignal: "SIGKILL",
      },
    );
    await result.exited;
    if (deadline.aborted || result.signalCode)
      return {
        outcome: "infrastructure_failure",
        reason: deadline.aborted ? "timeout" : "interrupted",
        counts: null,
      };
    let totals = null;
    if (tool === "test") {
      try {
        totals = parseJUnit(
          new TextDecoder("utf8", { fatal: true }).decode(readFileSync(report)),
          files,
          cwd,
        );
      } catch {
        return {
          outcome: "infrastructure_failure",
          reason: "invalid-report",
          counts: null,
        };
      }
      if (totals.byFile.some((row) => !row.passed && !row.failed))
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

async function main(home: string) {
  if (process.argv.length !== 2) throw Error();
  const limit = processLimit();
  const expected = fullPlan();
  const dir = mkdtempSync(join(tmpdir(), "melian-full-"));
  const file = join(dir, "manifest.json");
  const content = JSON.stringify(expected, null, 2) + "\n";
  const plan = Bun.SHA256.hash(content, "hex");
  writeFileSync(file, content, { flag: "wx" });
  console.log("Evidence: " + dir);
  const queued = performance.now();
  const parts: NonNullable<Result["counts"]>[] = [];
  await schedule(
    expected.obligations,
    limit,
    async ({ job, suite, shard, artifact, required, files }, blocked) => {
      const start = performance.now();
      const worker = mkdtempSync(join(home, "worker-"));
      const verdict: Verdict = blocked
        ? {
            outcome: "infrastructure_failure",
            reason: "dependency-failed",
            counts: null,
          }
        : await execute(
            job,
            files,
            file,
            join(worker, "result.xml"),
            worker,
            limit,
          );
      const record = evidence.parse({
        version: 1,
        candidate: expected.candidate,
        plan,
        job,
        suite,
        shard,
        queueMs: required ? Math.round(start - queued) : 0,
        durationMs:
          blocked || !required ? 0 : Math.round(performance.now() - start),
        ...verdict,
      });
      writeFileSync(
        join(dir, artifact),
        JSON.stringify(record, null, 2) + "\n",
        {
          flag: "wx",
        },
      );
      console.log(
        job,
        record.outcome,
        record.reason,
        record.queueMs + " ms queued",
        record.durationMs + " ms",
        record.counts ?? "",
      );
      if (required && record.outcome !== "passed") process.exitCode = 1;
      if (job === "tests" && record.counts) parts.push(record.counts);
      return record.outcome === "passed";
    },
  );
  if (execution["tests"]?.shards === parts.length) {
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
    JSON.stringify(expected.candidate) !== JSON.stringify(currentCandidate()) ||
    readFileSync(file, "utf8") !== content
  )
    throw Error();
}
try {
  const home = mkdtempSync(join(tmpdir(), "melian-full-home-"));
  try {
    await main(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
} catch {
  console.error(
    "check:full infrastructure_failure: invalid invocation, candidate, plan or evidence",
  );
  process.exitCode = 2;
}
