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
import { fullCommands, commandDirectory } from "./commands";
import { parseJUnit } from "./junit";
import { measureCoverage } from "./coverage";
import {
  belowTarget,
  currentCandidate,
  evidence,
  fullPlan,
  products,
} from "./manifest";

type Result = z.infer<typeof evidence>;
type Verdict<T extends Result = Result> = T extends Result
  ? Pick<T, "outcome" | "reason" | "counts" | "coverage">
  : never;

function execute(
  { job, files, safety }: ReturnType<typeof fullPlan>["obligations"][number],
  base: string | null,
  file: string,
  report: string,
  home: string,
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
  if (job === "tests")
    reporter.push(
      "--coverage",
      "--coverage-reporter=lcov",
      "--coverage-dir=" + home,
    );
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
    if (result.signalCode)
      return {
        outcome: "infrastructure_failure",
        reason: "interrupted",
        counts: null,
      };
    let totals = null;
    if (tool === "test") {
      try {
        totals = parseJUnit(
          new TextDecoder("utf8", { fatal: true }).decode(readFileSync(report)),
          files,
          cwd,
          safety,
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
    if (job === "tests") {
      try {
        const coverage = measureCoverage(home, base);
        if (belowTarget(coverage))
          return {
            outcome: "failed",
            reason: "coverage-below-target",
            counts: totals,
            coverage,
          };
        return {
          outcome: "passed",
          reason: "completed",
          counts: totals,
          coverage,
        };
      } catch {
        return {
          outcome: "infrastructure_failure",
          reason: "invalid-report",
          counts: null,
        };
      }
    }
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

function main(home: string) {
  if (process.argv.length !== 2) throw Error();
  const expected = fullPlan();
  const dir = mkdtempSync(join(tmpdir(), "melian-full-"));
  const file = join(dir, "manifest.json");
  const content = JSON.stringify(expected, null, 2) + "\n";
  const plan = Bun.SHA256.hash(content, "hex");
  writeFileSync(file, content, { flag: "wx" });
  console.log("Evidence: " + dir);
  const jobs = [];
  for (const obligation of expected.obligations) {
    const { job, suite, shard, artifact, required, safety } = obligation;
    const start = performance.now();
    const verdict = execute(
      obligation,
      expected.candidate.coverageBase,
      file,
      join(dir, job + ".xml"),
      home,
    );
    const record = evidence.parse({
      version: 1,
      candidate: expected.candidate,
      plan,
      job,
      suite,
      shard,
      durationMs: Math.round(performance.now() - start),
      ...verdict,
      safety:
        (verdict.outcome === "passed" || verdict.coverage) && safety.length
          ? safety
          : undefined,
    });
    const bytes = JSON.stringify(record, null, 2) + "\n";
    writeFileSync(join(dir, artifact), bytes, { flag: "wx" });
    jobs.push({
      artifact,
      outcome: verdict.outcome,
      sha256: Bun.SHA256.hash(bytes, "hex"),
    });
    console.log(
      job,
      record.outcome,
      record.reason,
      record.durationMs + " ms",
      record.counts ?? "",
      record.safety ?? "",
      record.coverage ?? "",
    );
    if (required && record.outcome !== "passed") process.exitCode = 1;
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
}
try {
  const home = mkdtempSync(join(tmpdir(), "melian-full-home-"));
  try {
    main(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
} catch {
  console.error(
    "check:full infrastructure_failure: invalid invocation, candidate, plan or evidence",
  );
  process.exitCode = 2;
}
