import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const current = {
  version: 1,
  run: "04cbcf25-bb13-46a9-958a-caf5b02fe0fa",
  candidate: "b".repeat(64),
  recordedAt: "2026-01-01T10:00:00Z",
  cohort: {
    location: "local",
    execution: "native",
    os: "darwin",
    arch: "arm64",
    bun: "1.3.14",
    cpus: 8,
  },
  mode: "full",
  durationMs: 100,
  jobs: [
    {
      job: "tests",
      outcome: "passed",
      reason: "completed",
      durationMs: 90,
      queueMs: 3,
      cpuUs: 3500,
      peakBytes: 1000,
      discovered: 10,
      executed: 9,
      skipped: 1,
    },
  ],
};

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "melian-metrics-"));
  const history = join(root, "history");
  const sample = join(root, "sample.json");
  const save = (value: unknown) => writeFileSync(sample, JSON.stringify(value));
  save(current);
  const run = (format = "json") =>
    Bun.spawnSync(
      [
        process.execPath,
        "--no-install",
        resolve("tools/ci/report.ts"),
        sample,
        format,
        history,
      ],
      { env: { HOME: root, PATH: "/usr/bin:/bin" } },
    );
  return {
    root,
    history,
    save,
    run,
    clean: () => rmSync(root, { recursive: true, force: true }),
  };
}

test("reports the observed execution without manufacturing a baseline", () => {
  const f = fixture();
  try {
    const result = f.run();
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.toString())).toMatchObject({
      current,
      history: { state: "missing", samples: 0, p50Ms: null, p95Ms: null },
      summary: {
        discovered: 10,
        executed: 9,
        skipped: 1,
        flakes: 0,
        cacheHits: 0,
        avoidableJobMs: null,
      },
      budgetsMs: {
        fast: 10000,
        affected: 30000,
        docs: 30000,
        pr: 120000,
        integration: 300000,
        release: 900000,
      },
    });
    const terminal = f.run("terminal");
    expect(terminal.stdout.toString()).toContain("tests");
    expect(terminal.stdout.toString()).toContain("missing");
  } finally {
    f.clean();
  }
});

test("missing JUnit keeps aggregate counts unknown even alongside measured suites", () => {
  const f = fixture();
  try {
    const missing = {
      ...current.jobs[0],
      job: "loop-tests",
      outcome: "infrastructure_failure",
      reason: "invalid-report",
      discovered: null,
      executed: null,
      skipped: null,
    };
    for (const jobs of [[missing], [...current.jobs, missing]]) {
      f.save({ ...current, jobs });
      expect(JSON.parse(f.run().stdout.toString())).toMatchObject({
        summary: {
          status: "infrastructure_failure",
          discovered: null,
          executed: null,
          skipped: null,
        },
      });
      expect(f.run("terminal").stdout.toString()).toContain("executed —");
    }
  } finally {
    f.clean();
  }
});

test("unrun and cached jobs retain their outcome and never skew uncached timings", () => {
  const f = fixture();
  try {
    const lint = {
      ...current.jobs[0],
      job: "lint",
      queueMs: 0,
      discovered: null,
      executed: null,
      skipped: null,
      cpuUs: null,
      peakBytes: null,
    };
    const cached = { ...lint, outcome: "cached", reason: "cache-hit" };
    const ignored = {
      ...lint,
      outcome: "not_affected",
      reason: "outside-scope",
    };
    const absent = {
      ...lint,
      job: "local-filter",
      outcome: "intentionally_skipped",
      reason: "never-introduced",
    };
    for (const job of [cached, ignored, absent]) {
      f.save({ ...current, jobs: [job] });
      expect(JSON.parse(f.run().stdout.toString())).toMatchObject({
        summary: { status: job.outcome, executed: null },
      });
    }
    mkdirSync(f.history);
    writeFileSync(
      join(f.history, "hit.json"),
      JSON.stringify({
        ...current,
        run: crypto.randomUUID(),
        jobs: [...current.jobs, cached],
      }),
    );
    f.save({ ...current, jobs: [...current.jobs, lint] });
    expect(JSON.parse(f.run().stdout.toString())).toMatchObject({
      summary: { status: "passed", executed: 9 },
      history: { samples: 0, p50Ms: null, p95Ms: null },
    });
  } finally {
    f.clean();
  }
});

test("rejects contradictory job evidence without echoing input", () => {
  const f = fixture();
  try {
    const unknown = { discovered: null, executed: null, skipped: null };
    for (const patch of [
      unknown,
      { discovered: 1, executed: 0, skipped: 1 },
      {
        outcome: "intentionally_skipped",
        reason: "never-introduced",
        ...unknown,
      },
      { job: "static-demo", ...unknown },
      { job: "lint" },
      {
        job: "lint",
        outcome: "failed",
        reason: "coverage-below-target",
        ...unknown,
      },
      { outcome: "cached", reason: "cache-hit" },
      { outcome: "infrastructure_failure", reason: "invalid-report" },
      { outcome: "failed", reason: "completed" },
    ]) {
      f.save({ ...current, jobs: [{ ...current.jobs[0], ...patch }] });
      const result = f.run();
      expect(result.exitCode).toBe(2);
      expect(result.stdout.toString()).toBe("");
      expect(result.stderr.toString().trim()).toBe("ci:report invalid input");
    }
  } finally {
    f.clean();
  }
});

test("only instrumented modes can report a coverage shortfall", () => {
  const f = fixture();
  try {
    const jobs = [
      {
        ...current.jobs[0],
        outcome: "failed",
        reason: "coverage-below-target",
      },
    ];
    for (const mode of ["full", "affected"]) {
      f.save({ ...current, mode, jobs });
      expect(JSON.parse(f.run().stdout.toString())).toMatchObject({
        summary: { status: "failed", executed: 9 },
      });
    }
    f.save({ ...current, mode: "fast", jobs });
    expect(f.run().exitCode).toBe(2);
  } finally {
    f.clean();
  }
});

test("reports the applicable advisory target and signed deviation without blocking", () => {
  const f = fixture();
  try {
    for (const [mode, target, targetMs] of [
      ["full", "integration", 300000],
      ["affected", "affected", 30000],
      ["fast", "fast", 10000],
    ] as const) {
      f.save({ ...current, mode, durationMs: targetMs + 50 });
      const result = f.run();
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout.toString())).toMatchObject({
        summary: { status: "passed", target, targetMs, deviationMs: 50 },
      });
      for (const format of ["terminal", "html"])
        expect(f.run(format).stdout.toString()).toContain(
          `Advisory target · ${target} ${targetMs} ms · deviation +50 ms`,
        );
    }
  } finally {
    f.clean();
  }
});

function fullJobs() {
  const job = {
    ...current.jobs[0],
    discovered: null,
    executed: null,
    skipped: null,
  };
  return [
    ...[
      "format",
      "lint",
      "types",
      "knip",
      "docs",
      "architecture",
      "loop-format",
      "loop-types",
    ].map((name) => ({ ...job, job: name })),
    ...["tests", "hooks-tests", "loop-tests"].map((name) => ({
      ...current.jobs[0],
      job: name,
    })),
    ...["local-filter", "static-demo"].map((name) => ({
      ...job,
      job: name,
      queueMs: 0,
      cpuUs: null,
      peakBytes: null,
      outcome: "intentionally_skipped",
      reason: "never-introduced",
    })),
  ];
}

test("a gate pass allows only local loop-format reuse and planned product exclusions", () => {
  const f = fixture();
  try {
    const jobs = fullJobs();
    f.save({ ...current, gate: "passed", jobs });
    expect(f.run().exitCode).toBe(0);
    for (const patch of [
      { outcome: "cached", reason: "cache-hit" },
      {
        outcome: "not_affected",
        reason: "outside-scope",
        queueMs: 0,
        cpuUs: null,
        peakBytes: null,
      },
      { outcome: "failed", reason: "nonzero-exit" },
      { outcome: "flaky", reason: "retry-passed" },
      { outcome: "infrastructure_failure", reason: "interrupted" },
    ]) {
      const changed = jobs.map((row) =>
        row.job === "lint" ? { ...row, ...patch } : row,
      );
      f.save({ ...current, gate: "passed", jobs: changed });
      expect(f.run().exitCode).toBe(2);
      f.save({ ...current, jobs: changed });
      expect(f.run().exitCode).toBe(0);
    }
    const cached = jobs.map((row) =>
      row.job === "loop-format"
        ? {
            ...row,
            outcome: "cached",
            reason: "cache-hit",
            cpuUs: null,
            peakBytes: null,
          }
        : row,
    );
    f.save({ ...current, gate: "passed", jobs: cached });
    expect(f.run().exitCode).toBe(0);
    f.save({
      ...current,
      gate: "passed",
      jobs: cached,
      cohort: { ...current.cohort, location: "hosted" },
    });
    expect(f.run().exitCode).toBe(2);
    f.save({ ...current, mode: "affected", gate: "passed", jobs: cached });
    expect(f.run().exitCode).toBe(2);
    f.save({ ...current, gate: "passed", jobs: jobs.slice(1) });
    expect(f.run().exitCode).toBe(2);
    f.save({ ...current, gate: "failed", jobs });
    expect(f.run().exitCode).toBe(2);
  } finally {
    f.clean();
  }
});

test("fast timings compare equal worker counts while full frequency spans the platform", () => {
  const f = fixture();
  try {
    mkdirSync(f.history);
    const fast = { ...current, mode: "fast" };
    const single = {
      ...fast,
      durationMs: 480,
      cohort: { ...current.cohort, fastJobs: 1 },
    };
    const parallel = {
      ...fast,
      durationMs: 180,
      cohort: { ...current.cohort, fastJobs: 4 },
    };
    [single, parallel, fast, current].forEach((row, i) =>
      writeFileSync(
        join(f.history, i + ".json"),
        JSON.stringify({
          ...row,
          run: crypto.randomUUID(),
        }),
      ),
    );
    for (const [row, expectedMs] of [
      [single, 480],
      [parallel, 180],
      [fast, 100],
    ] as const) {
      f.save(row);
      const result = f.run();
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout.toString())).toMatchObject({
        history: {
          samples: 1,
          p50Ms: expectedMs,
          p95Ms: expectedMs,
          fullRuns: 1,
          totalRuns: 4,
        },
      });
    }
    f.save(parallel);
    expect(f.run("terminal").stdout.toString()).toContain("4 workers");
    f.save({ ...current, cohort: single.cohort });
    expect(f.run().exitCode).toBe(2);
  } finally {
    f.clean();
  }
});

test("rejected affected evidence cannot establish avoidable work", () => {
  const f = fixture();
  try {
    mkdirSync(f.history);
    writeFileSync(
      join(f.history, "rejected.json"),
      JSON.stringify({
        ...current,
        run: crypto.randomUUID(),
        mode: "affected",
        gate: "invalid_evidence",
        jobs: [
          {
            ...current.jobs[0],
            outcome: "not_affected",
            reason: "outside-scope",
            queueMs: 0,
            cpuUs: null,
            peakBytes: null,
            discovered: null,
            executed: null,
            skipped: null,
          },
        ],
      }),
    );
    expect(JSON.parse(f.run().stdout.toString())).toMatchObject({
      summary: { avoidableJobMs: null },
    });
  } finally {
    f.clean();
  }
});

test("a retry known only from the gate never reports zero flaky jobs", () => {
  const f = fixture();
  try {
    for (const [outcome, reason, flakes] of [
      ["failed", "nonzero-exit", null],
      ["flaky", "retry-passed", 1],
    ] as const) {
      const jobs = fullJobs().map((row) =>
        row.job === "lint" ? { ...row, outcome, reason } : row,
      );
      f.save({ ...current, jobs, gate: "flaky" });
      expect(JSON.parse(f.run().stdout.toString())).toMatchObject({
        summary: { status: "flaky", flakes },
      });
      for (const format of ["terminal", "html"])
        expect(f.run(format).stdout.toString()).toContain(
          `flaky jobs ${flakes ?? "—"}`,
        );
    }
  } finally {
    f.clean();
  }
});

test("excluded jobs cannot claim queue time or child resource usage even without a gate", () => {
  const f = fixture();
  try {
    const excluded = fullJobs().find((row) => row.job === "local-filter");
    if (!excluded) throw Error();
    for (const job of [
      excluded,
      {
        ...excluded,
        job: "tests",
        outcome: "not_affected",
        reason: "outside-scope",
      },
    ]) {
      for (const patch of [{ queueMs: 1 }, { cpuUs: 0 }, { peakBytes: 1 }]) {
        for (const gate of [undefined, "invalid_evidence"]) {
          f.save({
            ...current,
            mode: "affected",
            gate,
            jobs: [{ ...job, ...patch }],
          });
          expect(f.run().exitCode).toBe(2);
        }
      }
    }
  } finally {
    f.clean();
  }
});

test("a four-shard gate pass cannot lose its last two shards or the whole suite", () => {
  const f = fixture();
  try {
    const others = fullJobs().filter((job) => job.job !== "tests");
    const shards = [1, 2, 3, 4].map((shard) => ({ ...current.jobs[0], shard }));
    const sample = { ...current, gate: "passed", testShards: 4 };
    f.save({ ...sample, jobs: [...others, ...shards] });
    expect(f.run().exitCode).toBe(0);
    for (const partial of [
      shards.slice(0, 2),
      shards.filter((row) => row.shard !== 2),
      [],
    ]) {
      f.save({ ...sample, jobs: [...others, ...partial] });
      expect(f.run().exitCode).toBe(2);
    }
    f.save({ ...sample, gate: "infrastructure_failure", jobs: others });
    expect(f.run().exitCode).toBe(2);
  } finally {
    f.clean();
  }
});

test("the report accepts complete partitions and rejects duplicate or missing shard identities", () => {
  const f = fixture();
  try {
    const jobs = [1, 2].map((shard) => ({ ...current.jobs[0], shard }));
    f.save({ ...current, jobs });
    expect(f.run().exitCode).toBe(2);
    f.save({ ...current, testShards: 2, jobs });
    const result = f.run();
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.toString())).toMatchObject({
      summary: { discovered: 20, executed: 18 },
    });
    for (const invalid of [
      [jobs[0]],
      [jobs[0], jobs[0]],
      [jobs[0], current.jobs[0]],
    ]) {
      f.save({ ...current, testShards: 2, jobs: invalid });
      expect(f.run().exitCode).toBe(2);
    }
  } finally {
    f.clean();
  }
});

test("full and affected timings compare only the same effective process limit", () => {
  const f = fixture();
  try {
    mkdirSync(f.history);
    for (const mode of ["full", "affected"]) {
      for (const fullJobs of [1, 2, undefined]) {
        const row = {
          ...current,
          mode,
          run: crypto.randomUUID(),
          cohort: { ...current.cohort, fullJobs },
          durationMs: fullJobs === 2 ? 80 : 160,
        };
        writeFileSync(join(f.history, row.run + ".json"), JSON.stringify(row));
      }
      f.save({ ...current, mode, cohort: { ...current.cohort, fullJobs: 2 } });
      const result = f.run();
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout.toString())).toMatchObject({
        history: { samples: 1, p50Ms: 80, p95Ms: 80 },
      });
    }
  } finally {
    f.clean();
  }
});

test("compares only matching execution cohorts, separates modes and counts avoidable work", () => {
  const f = fixture();
  try {
    mkdirSync(f.history);
    const rows = [
      { ...current, durationMs: 120 },
      { ...current, durationMs: 190 },
      { ...current, durationMs: 300 },
      {
        ...current,
        durationMs: 999,
        cohort: { ...current.cohort, location: "hosted" },
      },
      {
        ...current,
        durationMs: 888,
        cohort: { ...current.cohort, execution: "emulated" },
      },
      { ...current, durationMs: 777, cohort: { ...current.cohort, cpus: 4 } },
      {
        ...current,
        mode: "affected",
        recordedAt: "2026-01-01T09:59:59Z",
        jobs: [
          {
            ...current.jobs[0],
            outcome: "not_affected",
            reason: "outside-scope",
            discovered: null,
            executed: null,
            skipped: null,
            durationMs: 0,
            queueMs: 0,
            cpuUs: null,
            peakBytes: null,
          },
        ],
      },
    ];
    rows.forEach((item, i) =>
      writeFileSync(
        join(f.history, i + ".json"),
        JSON.stringify({ ...item, run: crypto.randomUUID() }),
      ),
    );
    writeFileSync(join(f.history, "same.json"), JSON.stringify(current));
    const result = f.run();
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.toString())).toMatchObject({
      history: {
        state: "available",
        samples: 3,
        p50Ms: 190,
        p95Ms: 300,
        fullRuns: 3,
        totalRuns: 4,
      },
      summary: { avoidableJobMs: 90 },
    });
  } finally {
    f.clean();
  }
});

test("offline HTML is self-contained and rejects untrusted labels without echoing them", () => {
  const f = fixture();
  try {
    const html = f.run("html");
    expect(html.exitCode).toBe(0);
    const text = html.stdout.toString();
    expect(text).toContain("<!doctype html>");
    expect(text).toContain("default-src 'none'");
    expect(text).toContain("fast &lt;10000");
    expect(text).toContain("tests");
    expect(text).not.toMatch(/<script|https?:|<iframe|<img/i);
    f.save({
      ...current,
      jobs: [{ ...current.jobs[0], reason: "<script>SENTINEL</script>" }],
    });
    const unsafe = f.run("html");
    expect(unsafe.exitCode).toBe(2);
    expect(unsafe.stdout.toString() + unsafe.stderr.toString()).not.toContain(
      "SENTINEL",
    );
  } finally {
    f.clean();
  }
});

test("an equal timestamp or incompatible shard plan cannot establish avoidable job time", () => {
  const f = fixture();
  try {
    mkdirSync(f.history);
    const shards = [1, 2, 3, 4].map((shard) => ({ ...current.jobs[0], shard }));
    const types = {
      ...current.jobs[0],
      job: "types",
      discovered: null,
      executed: null,
      skipped: null,
    };
    f.save({ ...current, testShards: 4, jobs: [types, ...shards] });
    const skipped = {
      ...types,
      outcome: "not_affected",
      reason: "outside-scope",
      durationMs: 0,
      queueMs: 0,
      cpuUs: null,
      peakBytes: null,
    };
    for (const [testShards, recordedAt, expected] of [
      [2, "2026-01-01T09:59:59Z", null],
      [4, current.recordedAt, null],
      [4, "2026-01-01T09:59:59Z", 90],
    ] as const) {
      writeFileSync(
        join(f.history, "affected.json"),
        JSON.stringify({
          ...current,
          mode: "affected",
          recordedAt,
          run: crypto.randomUUID(),
          testShards,
          jobs: [skipped, ...shards.slice(0, testShards)],
        }),
      );
      expect(JSON.parse(f.run().stdout.toString())).toMatchObject({
        summary: { avoidableJobMs: expected },
      });
    }
  } finally {
    f.clean();
  }
});
