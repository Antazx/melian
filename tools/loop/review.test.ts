import { test, expect } from "bun:test";
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { pilot, runAt } from "./fixture";

const check = { path: "verify.sh", criteria: [1] };
const isolationProbe = `if (echo overwrite > value.ts) 2>/dev/null; then exit 1; fi
if cat "../../../../Library/Application Support/melian-loop/Antazx/melian/policy.json" >/dev/null 2>&1; then exit 1; fi
if cat "../worker/request" >/dev/null 2>&1; then exit 1; fi`;
const passing = `test "$(cat value.ts)" = good || exit 1
printf '{"base":"%s","candidate":"%s","criteria":[1],"result":"passed"}' "$1" "$2"
`;

function candidate(
  options: Record<string, unknown> = {},
  script = passing,
  edit = "echo good > value.ts",
  gap = false,
  withCompiler = false,
  seconds = 60,
) {
  const p = pilot(
    {
      files: ["value.ts", "verify.sh", ".prettierignore", "bunfig.toml"],
      seconds,
      attempts: 4,
      decisions: [],
      review: {
        checks: [check, { path: "hosted.sh", criteria: [1], bootstrap: true }],
        ...options,
      },
    },
    undefined,
    "Bootstrap",
    script,
    withCompiler,
  );
  expect(p.claim().code).toBe(0);
  function codex(body: string) {
    writeFileSync(
      join(p.home, "codex"),
      '#!/bin/sh\nset -eu\ncat > "$HOME/request"\n' + body,
      { mode: 0o700 },
    );
  }
  function implementer(changes: string) {
    codex(`${changes}
echo '{"kind":"ready","checks":{"regression":"red-green","negative":"passed","types":"passed","suite":"passed","diff":"reviewed"},"acceptance":["${gap ? "unverified" : "passed"}"],"gaps":${gap ? '["missing-tool"]' : "[]"}}'`);
  }
  implementer(edit);
  const implement = () => p.run("implement", p.id, p.target, "--supervised");
  function commit() {
    const proposed = implement();
    expect(proposed.code).toBe(0);
    const { tree } = z
      .object({ tree: z.string() })
      .parse(JSON.parse(proposed.out));
    expect(p.run("commit", p.id, p.target, tree).code).toBe(0);
    return p.git(p.tree, "rev-parse", "HEAD");
  }
  const head = commit();
  const review = (...args: string[]) =>
    p.run("review", p.id, p.target, "--supervised", ...args);
  function reviewer(change = "") {
    codex(`${isolationProbe}
test ! -f "$HOME/results"
grep -q 'read-only' "$HOME/request"
tail -1 "$HOME/request" | BUN_JSC_useJIT=0 "${process.execPath}" --no-install -e '
const {reviewer,base,candidate,axes,openFindings}=await Bun.stdin.json();
const report={reviewer,base,candidate,resolved:openFindings,reports:axes.map(axis=>({axis,verdict:"pass",findings:[]}))};
${change}
console.log(JSON.stringify(report))'`);
  }
  reviewer();
  function requests() {
    return readdirSync(dirname(p.tree))
      .filter((name) => name.startsWith("review-"))
      .map((name) =>
        readFileSync(join(dirname(p.tree), name, "request"), "utf8"),
      );
  }
  return { ...p, head, review, reviewer, requests, commit, codex, implementer };
}

test("one fresh reviewer covers both axes after independent checks, without granting GitHub approval", () => {
  const p = candidate();
  const result = p.review();
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out)).toMatchObject({
    reason: "reviewed",
    candidate: p.head,
    revision: p.sha,
    review: {
      checks: [
        { ...check, result: "passed" },
        { path: "hosted.sh", criteria: [1], result: "unavailable" },
      ],
      githubApprovals: "unverified",
      reports: [{ axis: "standards" }, { axis: "specification" }],
    },
  });
  expect(p.requests()).toHaveLength(1);
  expect(p.requests()[0]).toContain("Check types");
  expect(p.requests()[0]).toContain("+good");
  expect(p.posts()).toBe(1);
}, 20000);

test("security scope dispatches two distinct $code-review processes pinned to the originating issue and base", () => {
  const p = candidate({ risk: "security" });
  const result = p.review();
  expect(result.code).toBe(0);
  const requests = p.requests();
  expect(requests).toHaveLength(2);
  for (const request of requests) {
    expect(request).toContain("$code-review");
    expect(request).toContain('"ticket":3');
    expect(request).toContain(p.sha);
    expect(request).toContain(p.head);
  }
  const { review } = z
    .object({
      review: z.object({
        reports: z.array(z.object({ reviewer: z.uuid(), axis: z.string() })),
      }),
    })
    .parse(JSON.parse(result.out));
  expect(new Set(review.reports.map((r) => r.reviewer)).size).toBe(2);
  expect(review.reports.map((r) => r.axis)).toEqual([
    "standards",
    "specification",
  ]);
}, 20000);

test("a blocking finding requires a follow-up commit and fresh checks and reports", () => {
  const p = candidate();
  p.reviewer(
    'report.reports[1]={axis:"specification",verdict:"reject",findings:[{code:"missing-test",criterion:1},{code:"missing-test",criterion:1}]}',
  );
  const blocked = p.review();
  expect(blocked.code).toBe(1);
  expect(JSON.parse(blocked.out)).toMatchObject({
    reason: "review-blocked",
    next: "supervised-implementation",
    review: { result: "rejected" },
  });
  p.reviewer();
  expect(p.review().code).toBe(1);
  expect(p.requests()).toHaveLength(1);
  p.implementer(`grep -q 'returnedFinding.*missing-test' "$HOME/request"
grep -q 'loop-implement' "$HOME/request"
echo 'test -f value.ts || exit 1' >> verify.sh`);
  const corrected = p.commit();
  expect(p.git(p.tree, "rev-parse", "HEAD^")).toBe(p.head);
  expect(p.run("status").out).not.toContain('"review":');
  p.reviewer("report.resolved=report.resolved.slice(0,1)");
  const unresolved = p.review();
  expect(unresolved.code).toBe(1);
  expect(JSON.parse(unresolved.out)).toMatchObject({
    review: { result: "incomplete" },
  });
  p.reviewer();
  const renewed = p.review();
  expect(renewed.code).toBe(1);
  expect(JSON.parse(renewed.out)).toMatchObject({
    candidate: corrected,
    review: {
      result: "protected",
      checks: [{ result: "passed" }, { result: "unavailable" }],
    },
  });
  expect(p.requests()).toHaveLength(5);
  expect(p.review("--approve-controls", p.sha, p.head).code).toBe(1);
  expect(p.review("--approve-controls", p.sha, corrected).code).toBe(0);
}, 30000);

for (const [name, result, script] of [
  ["silent success", "empty", "exit 0"],
  ["nonzero exit", "failed", passing + "exit 1"],
  ["stale SHA", "invalid", passing.replace("$2", "$1")],
  ["raw output", "invalid", "echo PRIVATE"],
  ["wrong criterion", "invalid", passing.replace("[1]", "[2]")],
] as const) {
  test(
    "validation blocks " + name + " before review",
    () => {
      const p = candidate({}, script);
      const blocked = p.review();
      expect(blocked.code).toBe(1);
      expect(JSON.parse(blocked.out)).toMatchObject({
        review: {
          result: "checks",
          checks: [{ result }, { result: "unavailable" }],
        },
      });
      expect(blocked.out + p.run("audit").out).not.toContain("PRIVATE");
      expect(p.requests()).toHaveLength(0);
    },
    20000,
  );
}

test("a removed bootstrap check remains mandatory", () => {
  const p = candidate(
    { checks: [{ ...check, bootstrap: true }] },
    passing,
    "echo good > value.ts\nunlink verify.sh",
  );
  const blocked = p.review();
  expect(blocked.code).toBe(1);
  expect(JSON.parse(blocked.out)).toMatchObject({
    review: { checks: [{ result: "missing" }] },
  });
}, 20000);

test("a required missing check blocks even with another passing check", () => {
  const p = candidate({
    checks: [check, { path: "missing.sh", criteria: [1] }],
  });
  const blocked = p.review();
  expect(blocked.code).toBe(1);
  expect(JSON.parse(blocked.out)).toMatchObject({
    review: { checks: [{ result: "passed" }, { result: "missing" }] },
  });
}, 20000);

test("a stricter minimum cannot be met with missing, self-approved or stale reports", () => {
  const p = candidate({ minimumReviewers: 3 });
  for (const injection of [
    'report.reviewer="implementer"',
    "report.base=candidate",
    "report.candidate=base",
    "report.reports=[]",
    'if(axes[0]==="standards")process.exit(1)',
  ]) {
    p.reviewer(injection);
    const blocked = p.review();
    expect(blocked.code).toBe(1);
    expect(JSON.parse(blocked.out)).toMatchObject({
      review: { result: "incomplete" },
    });
  }
  expect(p.requests()).toHaveLength(15);
  p.reviewer();
  expect(p.review().code).toBe(0);
}, 30000);

test("a changed GitHub base invalidates a reviewed candidate", () => {
  const p = candidate();
  expect(p.review().code).toBe(0);
  writeFileSync(
    join(p.home, "branch"),
    JSON.stringify({ name: "develop", commit: { sha: p.head } }),
  );
  expect(p.review().code).toBe(1);
  expect(p.run("status").out).not.toContain('"review":');
  expect(p.requests()).toHaveLength(1);
}, 20000);

test("an unrecorded commit cannot inherit the prior review", () => {
  const p = candidate();
  expect(p.review().code).toBe(0);
  p.git(p.tree, "commit", "--allow-empty", "-m", "manual");
  expect(p.review().code).toBe(1);
  expect(p.run("status").out).not.toContain('"review":');
  expect(p.requests()).toHaveLength(1);
}, 20000);

test("new exclusions require protected review even in ordinary scope", () => {
  const p = candidate(
    {},
    passing.replace("= good", "!= bad"),
    "echo 'test.skip(); // exclude' > value.ts",
  );
  const result = p.review();
  expect(result.code).toBe(1);
  expect(JSON.parse(result.out)).toMatchObject({
    review: { result: "protected", controls: ["exclusion"] },
  });
  expect(p.requests()).toHaveLength(2);
}, 20000);

test("an unverified criterion cannot turn green from the reviewer's verdict", () => {
  const p = candidate({}, passing, undefined, true);
  expect(p.review().code).toBe(1);
  expect(p.requests()).toHaveLength(0);
}, 20000);
test("an incident signalled during independent review suspends further work", () => {
  const p = candidate();
  p.codex(`echo '{"kind":"incident","reason":"secret-exposure"}'`);
  expect(p.review().code).toBe(1);
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    state: "suspended",
    incident: "secret-exposure",
  });
}, 20000);

test("Git index hints cannot hide a local replacement for a failing script", () => {
  const p = candidate({}, "exit 1");
  p.git(p.tree, "update-index", "--assume-unchanged", "verify.sh");
  writeFileSync(join(p.tree, "verify.sh"), passing);
  expect(p.git(p.tree, "status", "--porcelain")).toBe("");
  expect(p.review().code).toBe(1);
  expect(p.requests()).toHaveLength(0);
}, 20000);

for (const [file, change] of [
  [".prettierignore", "src/**"],
  ["bunfig.toml", '[test]\\nroot = "./smoke"'],
] as const) {
  test(
    file + " selection changes need protected review",
    () => {
      const p = candidate(
        {},
        passing,
        `echo good > value.ts\nprintf '%b' '${change}' > ${file}`,
      );
      const result = p.review();
      expect(result.code).toBe(1);
      expect(JSON.parse(result.out)).toMatchObject({
        review: { result: "protected" },
      });
      expect(p.requests()).toHaveLength(2);
    },
    20000,
  );
}

test("a transport failure after review discards approvals and permits a fresh review", () => {
  const p = candidate();
  p.signal("offline-after-review");
  expect(p.review().code).toBe(1);
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    reason: "connectivity",
  });
  expect(p.run("status").out).not.toContain('"review":');
  expect(p.run("status").out).toContain('"assignments":');
  const deadline = z
    .object({ retryAt: z.number() })
    .parse(JSON.parse(p.run("status").out)).retryAt;
  expect(p.review().code).toBe(1);
  expect(
    runAt(p, deadline, "review", p.id, p.target, "--supervised").exitCode,
  ).toBe(0);
  expect(p.requests()).toHaveLength(2);
}, 20000);

test("a project-local TypeScript check runs read-only with no access to the runner or private state", () => {
  const script = `${isolationProbe}
if cat "${process.execPath}" >/dev/null 2>&1; then exit 1; fi
export BUN_JSC_useJIT=0
echo 'const rejected: number = false' > "$HOME/invalid.ts"
./bun --no-install ./typescript/bin/tsc --strict --skipLibCheck --noEmit "$HOME/invalid.ts" 2>&1 | grep -q TS2322 || exit 1
./bun --no-install ./typescript/bin/tsc --strict --skipLibCheck --noEmit value.ts || exit 1
${passing.slice(passing.indexOf("printf"))}`;
  const p = candidate(
    {},
    script,
    "echo 'const value: number = 1' > value.ts",
    false,
    true,
  );
  const result = p.review();
  expect(result.code).toBe(0);
  expect(readFileSync(join(p.tree, "value.ts"), "utf8")).toBe(
    "const value: number = 1\n",
  );
}, 45000);

test("an outage cannot erase a rejection received before the final scope check", () => {
  const p = candidate();
  p.signal("offline-after-review");
  p.reviewer(
    'report.reports[1]={axis:"specification",verdict:"reject",findings:[{code:"missing-test",criterion:1}]}',
  );
  expect(p.review().code).toBe(1);
  p.reviewer();
  expect(p.review().code).toBe(1);
  const deadline = z
    .object({ retryAt: z.number() })
    .parse(JSON.parse(p.run("status").out)).retryAt;
  expect(
    runAt(p, deadline, "review", p.id, p.target, "--supervised").exitCode,
  ).toBe(1);
  expect(p.requests()).toHaveLength(1);
  expect(p.run("status").out).toContain("missing-test");
}, 20000);

test("an explicit permissions risk requires protected review even on a neutral path", () => {
  const p = candidate({ risk: "permissions" });
  const result = p.review();
  expect(result.code).toBe(1);
  expect(JSON.parse(result.out)).toMatchObject({
    review: { result: "protected", controls: ["permissions"] },
  });
  expect(p.requests()).toHaveLength(2);
  expect(p.review("--approve-controls", p.sha, p.head).code).toBe(0);
}, 20000);

test("late local verification consumes the review budget and preserves assignments without approvals", () => {
  const p = candidate({}, passing, undefined, false, false, 3);
  p.signal("slow-final");
  const result = p.review();
  expect(result.code).toBe(1);
  expect(JSON.parse(result.out)).toMatchObject({
    reason: "budget",
    reviewTrace: { selection: "ordinary" },
  });
  expect(result.out).not.toContain('"review":');
}, 20000);

test("pause interrupts both independent reviewers and resume requires new reports", async () => {
  const p = candidate({ risk: "security" });
  p.codex("exec sleep 12");
  const proc = Bun.spawn(["./loop", "review", p.id, p.target, "--supervised"], {
    env: p.env,
    stderr: "ignore",
  });
  try {
    for (
      let i = 0;
      i < 200 &&
      readdirSync(dirname(p.tree)).filter((name) => name.startsWith("review-"))
        .length < 2;
      i++
    )
      await Bun.sleep(20);
    await Bun.sleep(150);
    expect(p.requests()).toHaveLength(2);
    expect(p.run("pause", p.id).code).toBe(0);
    expect(
      await Promise.race([proc.exited, Bun.sleep(2500).then(() => -1)]),
    ).toBe(1);
    expect(p.run("resume", p.id, p.target).code).toBe(0);
    expect(JSON.parse(p.run("status").out)).toMatchObject({
      next: "independent-review",
    });
    p.reviewer();
    expect(p.review().code).toBe(0);
    expect(p.requests()).toHaveLength(4);
  } finally {
    if (proc.exitCode === null) proc.kill();
  }
}, 25000);

test("a lost review process resumes without implementation authority or stale approval", async () => {
  const p = candidate();
  expect(p.review().code).toBe(0);
  p.codex("exec sleep 12");
  const proc = Bun.spawn(["./loop", "review", p.id, p.target, "--supervised"], {
    env: p.env,
    stderr: "ignore",
  });
  try {
    for (
      let i = 0;
      i < 200 &&
      readdirSync(dirname(p.tree)).filter((name) => name.startsWith("review-"))
        .length < 2;
      i++
    )
      await Bun.sleep(20);
    expect(p.run("status").out).not.toContain('"review":');
    proc.kill("SIGKILL");
    await proc.exited;
    await Bun.sleep(200);
    expect(p.run("resume", p.id, p.target, "--reviewed-edits").code).toBe(1);
    expect(p.run("resume", p.id, p.target).code).toBe(0);
    expect(JSON.parse(p.run("status").out)).toMatchObject({
      next: "independent-review",
    });
    p.reviewer();
    expect(p.review().code).toBe(0);
  } finally {
    if (proc.exitCode === null) proc.kill();
  }
}, 25000);
test("a protected review can be paused and resumed but cannot reuse an approval", () => {
  const p = candidate({ risk: "permissions" });
  expect(p.review().code).toBe(1);
  expect(p.run("stop", p.id).code).toBe(0);
  expect(p.run("resume", p.id, p.target).code).toBe(0);
  expect(p.review().code).toBe(1);
  expect(p.review("--approve-controls", p.sha, p.head).code).toBe(0);
  expect(p.run("pause", p.id).code).toBe(0);
  expect(p.run("resume", p.id, p.target).code).toBe(0);
  expect(p.run("status").out).not.toContain('"review":');
}, 25000);

test("an early rejection survives loss of the CLI while the other reviewer is still running", async () => {
  const p = candidate({ risk: "security" });
  p.reviewer(`if(axes[0]==="standards") await Bun.sleep(12000);
 report.reports[0]={axis:axes[0],verdict:"reject",findings:[{code:"missing-test",criterion:1}]};`);
  const proc = Bun.spawn(["./loop", "review", p.id, p.target, "--supervised"], {
    env: p.env,
    stderr: "ignore",
  });
  try {
    for (
      let i = 0;
      i < 16 && !p.run("status").out.includes("missing-test");
      i++
    )
      await Bun.sleep(40);
    expect(p.run("status").out).toContain("missing-test");
    proc.kill("SIGKILL");
    await proc.exited;
    await Bun.sleep(200);
    expect(p.run("resume", p.id, p.target).code).toBe(0);
    expect(JSON.parse(p.run("status").out)).toMatchObject({
      next: "supervised-implementation",
      feedback: [{ code: "missing-test" }],
    });
    p.reviewer();
    expect(p.review().code).toBe(1);
    expect(p.requests()).toHaveLength(2);
  } finally {
    if (proc.exitCode === null) {
      proc.kill();
      await proc.exited;
      await Bun.sleep(200);
    }
  }
}, 25000);
