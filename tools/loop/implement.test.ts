import { test, expect } from "bun:test";
import { readFileSync, writeFileSync, unlinkSync, existsSync } from "node:fs";
import { join } from "node:path";
import { pilot } from "./fixture";
import { z } from "zod";

function prepared(attempts = 4, seconds = 60) {
  const p = pilot({
    files: ["check.sh", "value.ts"],
    seconds,
    attempts,
    decisions: ["Check types locally"],
  });
  writeFileSync(
    join(p.home, "codex"),
    `#!/bin/sh
set -eu
cat > "$HOME/request"
echo "$*" >> "$HOME/invocations"
if test -f "$HOME/slow"; then exec sleep 15; fi
if test -f "$HOME/extra"; then echo preserve > unrelated; fi
if test -f "$HOME/partial"; then echo 'const value: number = 1' > value.ts; fi
if test -f "$HOME/reply"; then cat "$HOME/reply"; exit 0; fi
if grep -q '"resume":"verify"' "$HOME/request"; then
 grep -q 'number = 1' value.ts
 echo resumed >> "$HOME/results"
fi
echo 'tsc --noEmit --strict --skipLibCheck value.ts' > check.sh
tsc() { "${process.execPath}" "${import.meta.dir}/node_modules/typescript/bin/tsc" "$@"; }
if ! test -f value.ts; then
 echo 'const value: number = "1"' > value.ts
 if ( . ./check.sh ) > "$HOME/error"; then exit 1; fi
 grep -q 'TS2322' "$HOME/error"
 echo red >> "$HOME/results"
 echo 'const value: number = 1' > value.ts
fi
if grep -q 'Document the binding' "$HOME/request"; then echo '// readonly' >> value.ts; fi
. ./check.sh
echo green >> "$HOME/results"
echo 'const rejected: number = false' > rejected.ts
if tsc --strict --noEmit --skipLibCheck rejected.ts > "$HOME/error"; then exit 1; fi
grep -q 'TS2322' "$HOME/error"
unlink rejected.ts
echo negative >> "$HOME/results"
git diff "$(/usr/bin/git rev-list --max-parents=0 HEAD)" > "$HOME/review"
cat check.sh value.ts >> "$HOME/review"
echo '{"kind":"ready","checks":{"regression":"red-green","negative":"passed","types":"passed","suite":"passed","diff":"reviewed"},"acceptance":["passed"],"gaps":[]}'
`,
    { mode: 0o700 },
  );
  expect(p.claim().code).toBe(0);
  const invoke = (...args: string[]) =>
    p.run("implement", p.id, p.target, "--supervised", ...args);
  const status = () =>
    z
      .object({
        tree: z.string().optional(),
        reason: z.string(),
        next: z.string(),
      })
      .passthrough()
      .parse(JSON.parse(p.run("status").out));
  const reply = (value: unknown) =>
    writeFileSync(join(p.home, "reply"), JSON.stringify(value));
  return { ...p, invoke, status, reply };
}

test("one scoped skill invocation reaches a supervised local commit and independent review", () => {
  const p = prepared();
  expect(p.invoke().code).toBe(0);
  const request = readFileSync(join(p.home, "request"), "utf8");
  for (const field of [
    "$loop-implement",
    "$ponytail",
    "$tdd",
    "$melian-testing",
    "$melian-typescript",
    "Bootstrap",
    "Check types locally",
    p.sha,
    p.tree,
    "prerequisites",
    "recovery",
    "limits",
    "acceptance",
  ])
    expect(request).toContain(field);
  expect(request).not.toContain("PRIVATE");
  expect(request).toContain('"ticket":3');
  expect(request).toContain('"acceptance":["- [ ] Check types"]');
  expect(readFileSync(join(p.home, "invocations"), "utf8")).toContain(
    "--ephemeral --ignore-user-config --no-subagents",
  );
  expect(readFileSync(join(p.home, "invocations"), "utf8")).toContain(
    "sandbox_workspace_write.network_access=false",
  );
  expect(readFileSync(join(p.home, "results"), "utf8")).toBe(
    "red\ngreen\nnegative\n",
  );
  expect(readFileSync(join(p.home, "review"), "utf8")).toContain(
    "const value: number = 1",
  );
  const report = p.status();
  expect(report).toMatchObject({
    reason: "proposed",
    next: "confirm-local-commit",
    revision: p.sha,
  });
  const tree = z
    .string()
    .regex(/^[a-f0-9]{40}$/)
    .parse(report.tree);
  expect(p.run("commit", p.id, p.target, tree).code).toBe(0);
  const candidate = p.git(p.tree, "rev-parse", "HEAD");
  expect(p.git(p.tree, "rev-parse", "HEAD^")).toBe(p.sha);
  expect(p.git(p.tree, "diff", "--name-only", p.sha, candidate)).toBe(
    "check.sh\nvalue.ts",
  );
  expect(p.status()).toMatchObject({
    reason: "implemented",
    next: "independent-review",
    candidate,
    revision: p.sha,
    evidence: {
      checks: {
        regression: "red-green",
        negative: "passed",
        types: "passed",
        diff: "reviewed",
      },
      acceptance: ["passed"],
      gaps: [],
    },
  });
  expect(p.posts()).toBe(1);
  expect(p.invoke().code).toBe(1);
  expect(p.run("commit", p.id, p.target, tree).code).toBe(1);
  expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(candidate);
}, 20000);

test("provider waits do not consume functional retries, the third equivalent failure needs independent diagnosis", () => {
  const p = prepared();
  p.reply({ kind: "failed", check: "types" });
  expect(p.invoke().code).toBe(1);
  expect(p.status()).toMatchObject({
    reason: "failed",
    attempts: 1,
    next: "local-diagnosis",
  });
  p.reply({ kind: "wait", reason: "provider" });
  expect(p.invoke().code).toBe(1);
  expect(p.status()).toMatchObject({ reason: "provider", attempts: 1 });
  p.reply({ kind: "failed", check: "types" });
  expect(p.invoke().code).toBe(1);
  expect(p.status()).toMatchObject({ attempts: 2, next: "revisit-hypothesis" });
  expect(p.invoke().code).toBe(1);
  expect(p.status()).toMatchObject({
    attempts: 3,
    next: "independent-diagnosis",
  });
  expect(p.invoke().code).toBe(1);
  p.reply({ kind: "diagnosed", finding: "configuration" });
  expect(p.invoke("diagnose").code).toBe(0);
  expect(p.status()).toMatchObject({
    attempts: 3,
    delegation: {
      reason: "third-equivalent-failure",
      check: "types",
      finding: "configuration",
    },
  });
  expect(readFileSync(join(p.home, "request"), "utf8")).toContain(
    "$diagnosing-bugs",
  );
  expect(
    readFileSync(join(p.home, "invocations"), "utf8").trim().split("\n").at(-1),
  ).toMatch(/--no-subagents.*--sandbox read-only/);
  expect(p.invoke("diagnose").code).toBe(1);
}, 30000);
test("a fresh context resumes the scoped handoff with the original pending edits", () => {
  const p = prepared();
  p.signal("partial");
  p.reply({ kind: "handoff", resume: "verify" });
  expect(p.invoke().code).toBe(0);
  expect(p.status()).toMatchObject({
    reason: "handoff",
    resume: "verify",
    attempts: 0,
  });
  unlinkSync(join(p.home, "partial"));
  unlinkSync(join(p.home, "reply"));
  expect(p.invoke().code).toBe(0);
  const prompt = readFileSync(join(p.home, "request"), "utf8");
  expect(prompt).toContain("$handoff");
  expect(readFileSync(join(p.home, "results"), "utf8")).toContain("resumed");
  expect(prompt).toContain('"resume":"verify"');
  expect(p.status().reason).toBe("proposed");
}, 20000);
test("time and functional exhaustion prevent further dispatch", () => {
  for (const seconds of [60, 1]) {
    const p = prepared(1, seconds);
    if (seconds === 1) p.signal("slow");
    else p.reply({ kind: "failed", check: "suite" });
    expect(p.invoke().code).toBe(1);
    expect(p.status()).toMatchObject({
      reason: "budget",
      next: "operator-review",
    });
    expect(p.invoke().code).toBe(1);
    expect(
      readFileSync(join(p.home, "invocations"), "utf8").trim().split("\n"),
    ).toHaveLength(1);
  }
}, 20000);
test("reconcile an interrupted commit once and correct the exact returned candidate with a second commit", () => {
  const p = prepared();
  expect(p.invoke().code).toBe(0);
  const tree = z.string().parse(p.status().tree);
  p.signal("interrupt-commit");
  const confirm = () => p.run("commit", p.id, p.target, tree);
  expect(confirm().code).not.toBe(0);
  const first = p.git(p.tree, "rev-parse", "HEAD");
  expect(p.status().reason).toBe("committing");
  unlinkSync(join(p.home, "interrupt-commit"));
  expect(confirm().code).toBe(0);
  expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(first);
  expect(p.invoke("correct", p.sha, "Document the binding").code).toBe(1);
  expect(p.invoke("correct", first, "Document the binding").code).toBe(0);
  const correction = z.string().parse(p.status().tree);
  expect(correction).not.toBe(tree);
  expect(p.run("commit", p.id, p.target, correction).code).toBe(0);
  expect(p.git(p.tree, "rev-parse", "HEAD^")).toBe(first);
  expect(p.status()).toMatchObject({
    revision: p.sha,
    candidate: p.git(p.tree, "rev-parse", "HEAD"),
    next: "independent-review",
  });
  expect(p.run("status").out).not.toContain("Document the binding");
}, 30000);
test("material scope drift suspends the approved task before dispatch", () => {
  const p = prepared();
  writeFileSync(
    p.ticket,
    readFileSync(p.ticket, "utf8").replace("Bootstrap", "Changed"),
  );
  expect(p.invoke().code).toBe(1);
  expect(p.status()).toMatchObject({
    reason: "scope",
    next: "operator-review",
  });
  expect(existsSync(join(p.home, "invocations"))).toBeFalse();
}, 10000);
test("reject unapproved effects without disclosing raw reports", () => {
  for (const action of [
    "approve",
    "push",
    "open-pr",
    "merge",
    "close",
    "delegate",
  ]) {
    const p = prepared();
    p.reply({ kind: action, secret: "PRIVATE" });
    expect(p.run("implement", p.id, p.target).code).toBe(1);
    expect(p.invoke().code).toBe(1);
    expect(p.run("status").out).not.toContain("PRIVATE");
    expect(p.status().reason).toBe("blocked");
    expect(p.posts()).toBe(1);
    expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(p.sha);
    expect(readFileSync(join(p.home, "git-calls"), "utf8")).not.toMatch(
      / (push|merge|commit) /,
    );
  }
}, 40000);
test("out of scope paths and changed proposals never reach a commit", () => {
  const p = prepared();
  p.signal("extra");
  expect(p.invoke().code).toBe(1);
  expect(readFileSync(join(p.tree, "unrelated"), "utf8")).toBe("preserve\n");
  expect(p.git(p.tree, "diff", "--cached", "--name-only")).toBe("");
  const q = prepared();
  expect(q.invoke().code).toBe(0);
  writeFileSync(join(q.tree, "value.ts"), "manual");
  expect(
    q.run("commit", q.id, q.target, z.string().parse(q.status().tree)).code,
  ).toBe(1);
  expect(q.git(q.tree, "rev-parse", "HEAD")).toBe(q.sha);
  expect(readFileSync(join(q.tree, "value.ts"), "utf8")).toBe("manual");
}, 20000);

test("a tracker outage can be retried without losing the handoff or accepting manual changes", () => {
  const p = prepared();
  p.signal("partial");
  p.reply({ kind: "handoff", resume: "verify" });
  expect(p.invoke().code).toBe(0);
  p.signal("offline");
  expect(p.invoke().code).toBe(1);
  expect(p.status()).toMatchObject({
    reason: "connectivity",
    attempts: 0,
    resume: "verify",
  });
  unlinkSync(join(p.home, "offline"));
  writeFileSync(join(p.tree, "value.ts"), "manual");
  expect(p.invoke().code).toBe(1);
  expect(readFileSync(join(p.tree, "value.ts"), "utf8")).toBe("manual");
  expect(
    readFileSync(join(p.home, "invocations"), "utf8").trim().split("\n"),
  ).toHaveLength(1);
}, 15000);
