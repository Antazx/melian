import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { candidate, passing } from "./candidate";

function ready(script = passing, hosted = false) {
  const p = candidate({}, script, undefined, false, false, 60, [
    "claim",
    "implement",
    "commit",
    "review",
    "publish",
    "integrate",
  ]);
  expect(p.review().code).toBe(0);
  if (hosted) {
    p.signal("required");
    p.signal("passed");
  }
  expect(
    p.run("publish", p.id, p.target, "--approve-publication", p.sha, p.head)
      .code,
  ).toBe(0);
  const integrate = (...args: string[]) =>
    p.run("integrate", p.id, p.target, ...args);
  const approve = () => integrate("--approve-merge", "42", p.sha, p.head);
  const calls = () => readFileSync(join(p.home, "calls"), "utf8");
  function external() {
    p.git(
      p.remote,
      "-c",
      "user.name=Other",
      "-c",
      "user.email=other@ci.example",
      "merge",
      "--no-ff",
      "--no-edit",
      "codex/mission-" + p.id,
    );
    const revision = p.git(p.remote, "rev-parse", "develop");
    writeFileSync(
      join(p.home, "branch"),
      JSON.stringify({ name: "develop", commit: { sha: revision } }),
    );
    const file = join(p.home, "pr");
    writeFileSync(
      file,
      JSON.stringify({
        ...JSON.parse(readFileSync(file, "utf8")),
        merged: true,
        state: "closed",
        merge_commit_sha: revision,
      }),
    );
    return revision;
  }
  return { ...p, integrate, approve, calls, external };
}

test("only fresh explicit approval of the reviewed PR, base and candidate can merge", () => {
  const p = ready();
  expect(p.integrate().code).toBe(1);
  expect(p.integrate("--approve-merge", "43", p.sha, p.head).code).toBe(1);
  expect(p.integrate("--approve-merge", "42", p.sha, p.sha).code).toBe(1);
  p.signal("review-required");
  expect(p.approve().code).toBe(1);
  expect(p.calls()).not.toContain("PUT repos/Antazx/melian/pulls/42/merge");
  expect(p.git(p.remote, "rev-parse", "develop")).toBe(p.sha);
  p.signal("approved");
  p.signal("interrupt-merge");
  p.approve();
  expect(p.git(p.remote, "rev-parse", "develop^2")).toBe(p.head);
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    integration: { stage: "merging" },
  });
}, 60000);

test("recover after merge, evidence and closure, without repeating a write", () => {
  const p = ready('case "$PWD" in */recheck) exit 18;; esac\n' + passing);
  p.signal("interrupt-merge");
  p.approve();
  const revision = p.git(p.remote, "rev-parse", "develop");
  const resume = () => p.run("resume", p.id, p.target);
  expect(JSON.parse(resume().out)).toMatchObject({
    integration: { stage: "merged", revision },
  });
  p.signal("interrupt-comment");
  p.integrate();
  expect(JSON.parse(resume().out)).toMatchObject({
    integration: { stage: "commented", comment: 71 },
  });
  const evidence = readFileSync(join(p.home, "reply-4"), "utf8");
  expect(evidence).toContain(revision);
  expect(evidence).toContain("unavailable");
  expect(evidence).not.toContain("verify.sh");
  expect(evidence).not.toContain(p.home);
  p.signal("interrupt-close");
  p.integrate();
  expect(JSON.parse(resume().out)).toMatchObject({
    integration: { stage: "done", revision },
    next: "complete",
  });
  expect(p.integrate().code).toBe(0);
  expect(p.integrate("--confirm-regression", revision).code).toBe(1);
  expect(p.calls()).not.toContain("state=open");
  expect(p.calls().match(/PUT .*\/merge/g)).toHaveLength(1);
  expect(p.calls().match(/POST .*\/issues\/3\/comments/g)).toHaveLength(1);
  expect(p.calls().match(/PATCH .*\/issues\/3 /g)).toHaveLength(1);
  expect(p.calls()).not.toMatch(/(POST|PUT|PATCH) .*\/issues\/(?!3\b)/);
  expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(p.head);
}, 60000);

test("late CI obligations and a changed develop block integration", () => {
  const p = ready();
  writeFileSync(
    join(p.home, "branch"),
    JSON.stringify({ name: "develop", commit: { sha: "b".repeat(40) } }),
  );
  expect(p.approve().code).toBe(1);
  writeFileSync(
    join(p.home, "branch"),
    JSON.stringify({ name: "develop", commit: { sha: p.sha } }),
  );
  expect(
    p.run("publish", p.id, p.target, "--approve-publication", p.sha, p.head)
      .code,
  ).toBe(0);
  p.signal("required");
  p.signal("running");
  expect(p.approve().code).toBe(1);
  p.signal("disappeared");
  expect(p.approve().code).toBe(1);
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    next: "check-ci",
    publication: { ci: { result: "pending" } },
  });
  expect(p.calls()).not.toContain("PUT repos/Antazx/melian/pulls/42/merge");
  expect(p.posts()).toBe(2);
}, 60000);

test("failed checks on the actual external merge preserve evidence and block closure", () => {
  const p = ready('case "$PWD" in */integrated) exit 1;; esac\n' + passing);
  const revision = p.external();
  const result = p.integrate();
  expect(result.code).toBe(1);
  expect(JSON.parse(result.out)).toMatchObject({
    next: "operator-review",
    integration: {
      stage: "failed",
      revision,
      checks: [{ result: "failed" }, { result: "unavailable" }],
    },
  });
  expect(p.posts()).toBe(2);
  expect(p.calls()).not.toMatch(/(PUT|PATCH) /);
  expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(p.head);
}, 60000);

test("external merge needs no second merge, regression needs explicit confirmation on that revision", () => {
  const p = ready(`case "$PWD" in */recheck)
  printf '{"base":"%s","candidate":"%s","criteria":[1],"result":"failed"}' "$1" "$2"
  exit 0;;
esac
${passing}`);
  const revision = p.external();
  expect(p.integrate().code).toBe(0);
  expect(p.calls()).not.toContain("PUT ");
  const confirm = (sha: string) => p.integrate("--confirm-regression", sha);
  expect(confirm(p.head).code).toBe(1);
  expect(p.calls()).not.toContain("state=open");
  p.signal("interrupt-reopen");
  confirm(revision);
  expect(JSON.parse(p.run("resume", p.id, p.target).out)).toMatchObject({
    integration: {
      stage: "regression",
      revision,
      regression: [{ result: "regression" }, { result: "unavailable" }],
    },
    next: "suspended",
  });
  expect(p.integrate().code).toBe(1);
  expect(p.calls().match(/PATCH .*\/issues\/3 .*state=open/g)).toHaveLength(1);
  expect(p.calls()).not.toMatch(/(POST|PUT|PATCH) .*\/issues\/(?!3\b)/);
  expect(p.git(p.remote, "rev-parse", "develop")).toBe(revision);
}, 60000);

test("a successful hosted merge still requires the operator's unchanged evidence comment", () => {
  const p = ready(passing, true);
  p.signal("interrupt-comment");
  p.approve();
  const file = join(p.home, "reply-4");
  const original = readFileSync(file, "utf8");
  expect(original).toContain("Hosted CI on candidate: passed");
  writeFileSync(file, original.replace("operator", "other"));
  expect(p.integrate().code).toBe(1);
  expect(p.calls()).not.toContain("PATCH ");
  expect(p.posts()).toBe(3);
  writeFileSync(file, original);
  expect(p.integrate().code).toBe(0);
  expect(p.posts()).toBe(3);
  expect(p.calls().match(/PUT .*\/merge/g)).toHaveLength(1);
}, 60000);
