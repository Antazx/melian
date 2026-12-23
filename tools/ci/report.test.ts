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
