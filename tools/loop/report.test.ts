import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { candidate } from "./candidate";
import { pilot, runAt } from "./fixture";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";

function missionFile(home: string) {
  return join(
    home,
    "Library/Application Support/melian-loop/Antazx/melian/mission.sqlite",
  );
}

test("untrusted audit fields fail closed without quoting payloads", () => {
  const p = pilot();
  using db = new Database(missionFile(p.home));
  db.run(
    "UPDATE audit SET event = json_set(event, '$.outcome', 'PRIVATE secret')",
  );
  const result = p.run("report");
  expect(result.code).toBe(1);
  expect(result.out).toBe("");
  expect(result.error).not.toContain("PRIVATE");
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    state: "suspended",
    incident: "tampering",
  });
  expect(p.claim().code).toBe(1);
  expect(p.posts()).toBe(0);
});

test("a busy database prevents reading the report without raising a tampering incident", () => {
  const p = pilot();
  using db = new Database(missionFile(p.home));
  db.run("BEGIN EXCLUSIVE");
  expect(p.run("report").code).toBe(1);
  db.run("ROLLBACK");
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    state: "waiting",
    reason: "eligible",
  });
}, 10000);

test("the offline report survives restarts and distinguishes missing measurements from zero", () => {
  const p = pilot(undefined, undefined, "PUBLISH_PRIVATE");
  p.signal("offline");
  const file = missionFile(p.home);
  const before = readFileSync(file);
  const first = p.run("report");
  expect(first.code).toBe(0);
  expect(p.run("report")).toEqual(first);
  expect(readFileSync(file)).toEqual(before);
  expect(first.out).not.toContain("PRIVATE");
  expect(first.out).not.toContain(p.id);
  expect(first.out).not.toContain(p.home);
  expect(first.out).not.toContain(p.sha);
  expect(first.out).not.toContain("operator");
  expect(JSON.parse(first.out)).toMatchObject({
    state: "eligible",
    observed: { auditSpanSeconds: 0, attempts: 0, missionBytes: before.length },
    unavailable: ["cpu", "peakMemory", "tokens", "cost"],
    estimates: [],
    outcomes: [{ operation: "start", outcome: "eligible" }],
    failures: [],
    interventions: [],
    delegations: [],
  });
}, 10000);

test("recovery keeps prior attempts, intervention history and diagnostic evidence without replaying work", () => {
  const p = pilot({
    files: ["value.ts"],
    attempts: 4,
    seconds: 60,
    decisions: [],
  });
  expect(p.claim().code).toBe(0);
  writeFileSync(
    join(p.home, "codex"),
    `#!/bin/sh
if grep -q 'Independent read-only diagnosis' ; then
  echo '{"kind":"diagnosed","finding":"configuration"}'
else
  echo '{"kind":"failed","check":"types","caseId":"PRIVATE"}'
fi`,
    { mode: 0o700 },
  );
  const args = ["implement", p.id, p.target, "--supervised"];
  for (let n = 0; n < 3; n++) expect(p.run(...args).code).toBe(1);
  expect(p.run(...args, "diagnose").code).toBe(0);
  expect(p.run("pause", p.id).code).toBe(0);
  const file = missionFile(p.home);
  writeFileSync(file, "PRIVATE damaged");
  expect(p.run("recover", p.id).code).toBe(0);
  const result = p.run("report");
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out)).toMatchObject({
    state: "recovered",
    observed: { attempts: 3, chargedMs: expect.any(Number) },
    failures: Array(3).fill({ operation: "implement", outcome: "failed" }),
    interventions: [
      { operation: "pause", outcome: "paused" },
      { operation: "recover", outcome: "recovered" },
    ],
    delegations: [
      {
        role: "diagnostician",
        reason: "third-equivalent-failure",
        check: "types",
        outcome: "configuration",
        elapsedMs: expect.any(Number),
      },
    ],
  });
  expect(result.out).not.toContain("PRIVATE");
  expect(result.out).not.toContain(p.id);
  expect(p.posts()).toBe(1);
  expect(p.claim().code).toBe(1);
}, 20000);

test("delivery reminders recognize both early triggers and the UTC review date without changing authority", () => {
  const p = pilot();
  function delivery(date: string, ...signals: string[]): unknown {
    const result = runAt(p, Date.parse(date), "report", ...signals);
    expect(result.exitCode).toBe(0);
    return JSON.parse(result.stdout.toString());
  }
  expect(delivery("2026-12-29")).toMatchObject({
    deferred: expect.arrayContaining([
      expect.objectContaining({
        capability: "extraction",
        reason: expect.any(String),
        trigger: expect.any(String),
        nextReview: "2026-12-30",
        decision: "defer",
        due: false,
      }),
    ]),
  });
  expect(
    delivery("2026-12-29", "--second-consumer", "--repeated-waits"),
  ).toMatchObject({
    deferred: expect.arrayContaining([
      expect.objectContaining({
        capability: "extraction",
        due: true,
        triggered: true,
      }),
      expect.objectContaining({
        capability: "concurrency",
        due: true,
        triggered: true,
      }),
    ]),
  });
  expect(delivery("2026-12-30")).toMatchObject({
    deferred: expect.arrayContaining([
      expect.objectContaining({
        capability: "concurrency",
        due: true,
        triggered: false,
      }),
    ]),
  });
  expect(p.run("report", "--approve-assignment").code).toBe(1);
  expect(p.posts()).toBe(0);
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    state: "waiting",
    reason: "eligible",
  });
}, 10000);

const rejectMissingTest =
  'report.reports[1]={axis:"specification",verdict:"reject",findings:[{code:"missing-test",criterion:1}]}';

test("the report retains each independent review once across a rejection and correction", () => {
  const p = candidate();
  p.reviewer(rejectMissingTest);
  expect(p.review().code).toBe(1);
  p.implementer("printf good > value.ts");
  p.commit();
  p.reviewer();
  expect(p.review().code).toBe(0);
  const result = p.run("report");
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out)).toMatchObject({
    state: "reviewed",
    observed: { attempts: 2 },
    delegations: [
      {
        role: "reviewer",
        reason: "ordinary",
        axes: ["standards", "specification"],
        outcome: "rejected",
        findings: ["missing-test"],
      },
      {
        role: "reviewer",
        reason: "ordinary",
        axes: ["standards", "specification"],
        outcome: "passed",
        findings: [],
      },
    ],
  });
  expect(result.out).not.toContain(p.head);
  expect(result.out).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
  expect(result.out).not.toContain("verify.sh");
}, 25000);

test("exhausting the budget cannot erase an independent rejection already recorded", () => {
  const p = candidate({}, undefined, undefined, false, false, 3);
  p.reviewer(rejectMissingTest);
  p.signal("slow-final");
  const result = p.review();
  expect(result.code).toBe(1);
  expect(result.out).toContain('"reason":"budget"');
  expect(JSON.parse(p.run("report").out)).toMatchObject({
    failures: [],
    waits: [{ operation: "review", outcome: "budget" }],
    delegations: [
      { role: "reviewer", outcome: "rejected", findings: ["missing-test"] },
    ],
  });
}, 20000);

test("an outage is a wait and cannot hide or duplicate an offline functional failure", () => {
  const p = pilot({
    files: ["value.ts"],
    attempts: 4,
    seconds: 60,
    decisions: [],
  });
  expect(p.claim().code).toBe(0);
  writeFileSync(
    join(p.home, "codex"),
    `#!/bin/sh
cat > "$HOME/request"
if test -f "$HOME/continued"; then
  echo '{"kind":"failed","check":"types","caseId":"PRIVATE"}'
else
  touch "$HOME/continued"
  echo '{"kind":"handoff","resume":"verify"}'
fi`,
    { mode: 0o700 },
  );
  const args = ["implement", p.id, p.target, "--supervised"];
  expect(p.run(...args).code).toBe(0);
  p.signal("offline");
  expect(p.run(...args).code).toBe(1);
  const waiting = p.run("report");
  const source = join(p.home, "context");
  writeFileSync(
    source,
    JSON.stringify({
      title: "Bootstrap",
      body: "## Acceptance criteria\n- [ ] Check types",
    }),
  );
  expect(p.run(...args, "--offline", source).code).toBe(1);
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    reason: "connectivity",
    prior: "failed",
  });
  expect(JSON.parse(waiting.out)).toMatchObject({
    waits: [{ operation: "implement", outcome: "connectivity" }],
    failures: [],
  });
  const result = p.run("report");
  expect(JSON.parse(result.out)).toMatchObject({
    failures: [{ operation: "implement", outcome: "failed", check: "types" }],
  });
  expect(result.out).not.toContain("PRIVATE");
}, 20000);
