import { runAt } from "./fixture";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { candidate } from "./candidate";

function publication() {
  const p = candidate({}, undefined, undefined, false, false, 60, [
    "claim",
    "implement",
    "commit",
    "review",
    "publish",
  ]);
  const branch = "codex/mission-" + p.id;
  const publish = (head = p.head, ...flags: string[]) =>
    p.run(
      "publish",
      p.id,
      p.target,
      "--approve-publication",
      p.sha,
      head,
      ...flags,
    );
  return { ...p, branch, publish };
}

test("only an explicitly approved local review can push its exact SHA to the mission branch", () => {
  const p = publication();
  expect(p.publish().code).toBe(1);
  expect(p.review().code).toBe(0);
  expect(p.publish(p.sha).code).toBe(1);
  expect(p.publish(p.head, "--force").code).toBe(1);
  expect(p.git(p.remote, "branch", "--format=%(refname:short)")).toBe(
    "develop",
  );
  p.signal("interrupt-push");
  p.publish();
  expect(p.git(p.remote, "rev-parse", p.branch)).toBe(p.head);
  expect(p.git(p.remote, "rev-parse", "develop")).toBe(p.sha);
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    publication: { stage: "pushing" },
  });
}, 30000);

test("a transport outage cannot turn an interrupted push into a harmless wait", () => {
  const p = publication();
  expect(p.review().code).toBe(0);
  p.signal("interrupt-push");
  p.publish();
  p.signal("offline");
  expect(p.publish().code).toBe(1);
  expect(JSON.parse(p.run("report").out)).toMatchObject({
    state: "connectivity",
    publication: { stage: "pushing" },
    waits: [],
    failures: [{ operation: "publish", outcome: "unconfirmed" }],
  });
  expect(p.posts()).toBe(1);
}, 30000);

test("resume observes both interrupted writes without repeating either or adopting another PR", () => {
  const p = publication();
  expect(p.review().code).toBe(0);
  p.signal("interrupt-push");
  p.publish();
  const resume = () => p.run("resume", p.id, p.target);
  expect(JSON.parse(resume().out)).toMatchObject({
    publication: { stage: "pushed" },
  });
  p.signal("interrupt-pr");
  p.publish();
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    publication: { stage: "creating" },
  });
  const pr = readFileSync(join(p.home, "pr"), "utf8");
  expect(pr).toContain("Acceptance");
  expect(pr).toContain("unavailable");
  expect(pr).toContain("Reproduce");
  expect(pr).not.toContain("PRIVATE");
  expect(pr).not.toContain(p.home);
  expect(pr).not.toContain("verify.sh");
  expect(JSON.parse(resume().out)).toMatchObject({
    publication: { stage: "draft", number: 42, candidate: p.head },
  });
  expect(JSON.parse(p.run("report").out)).toMatchObject({
    next: "reconcile-publication",
    publication: { stage: "draft", ci: null },
  });
  writeFileSync(join(p.home, "pr"), pr.replace('"number":42', '"number":43'));
  expect(p.publish().code).toBe(1);
  expect(resume().code).toBe(1);
  expect(p.posts()).toBe(2);
  expect(
    readFileSync(join(p.home, "git-calls"), "utf8").match(/ push /g),
  ).toHaveLength(1);
}, 30000);

test("bootstrap without hosted CI prepares the draft for human review and never reports a hosted pass", () => {
  const p = publication();
  expect(p.review().code).toBe(0);
  const result = p.publish();
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out)).toMatchObject({
    next: "human-review",
    publication: {
      stage: "ready",
      number: 42,
      ci: { result: "unavailable", runs: [], checks: [] },
    },
  });
  const summary = p.run("report");
  expect(JSON.parse(summary.out)).toMatchObject({
    next: "human-review",
    publication: { stage: "ready", ci: { result: "unavailable" } },
  });
  expect(summary.out).not.toContain(p.head);
  expect(summary.out).not.toContain('"number"');
  expect(JSON.parse(readFileSync(join(p.home, "pr"), "utf8"))).toMatchObject({
    draft: false,
  });
  expect(p.publish().code).toBe(0);
  expect(
    readFileSync(join(p.home, "calls"), "utf8").match(
      /markPullRequestReadyForReview/g,
    ),
  ).toHaveLength(1);
  expect(p.run("pause", p.id).code).toBe(0);
  writeFileSync(join(p.tree, "value.ts"), "manual edit");
  expect(p.run("resume", p.id, p.target).code).toBe(1);
  expect(JSON.parse(p.run("report").out)).toMatchObject({
    state: "manual-changes",
    next: "operator-review",
    publication: {
      historical: true,
      stage: "ready",
      ci: { result: "unavailable" },
    },
  });
}, 30000);

test("required evidence must exist on this candidate, remain present and finish successfully", () => {
  const p = publication();
  expect(p.review().code).toBe(0);
  p.signal("required");
  const observe = (result: string, code = 1) => {
    const response = p.publish();
    expect(response.code).toBe(code);
    expect(JSON.parse(response.out)).toMatchObject({
      publication: { ci: { result } },
    });
    expect(response.out).not.toContain("PRIVATE");
  };
  observe("missing");
  p.signal("running");
  observe("pending");
  p.signal("passed");
  observe("passed", 0);
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    publication: {
      ci: {
        runs: [{ id: 80, conclusion: "success" }],
        checks: [{ id: 81, conclusion: "success" }],
      },
    },
  });
  p.signal("disappeared");
  observe("missing");
}, 60000);

test("failed CI requires a new reviewed commit before updating the same PR", () => {
  const p = publication();
  expect(p.review().code).toBe(0);
  p.signal("required");
  p.signal("failed");
  const failed = p.publish();
  expect(failed.code).toBe(1);
  expect(JSON.parse(failed.out)).toMatchObject({
    next: "supervised-implementation",
    publication: {
      ci: { result: "failed", runs: [{ id: 80, conclusion: "failure" }] },
    },
  });
  expect(p.publish().code).toBe(1);
  expect(p.review().code).toBe(1);
  p.implementer(`grep -q hosted-validation-failed "$HOME/request"
echo good > value.ts
echo >> value.ts`);
  const corrected = p.commit();
  expect(p.publish(corrected).code).toBe(1);
  p.reviewer();
  expect(p.review().code).toBe(0);
  expect(p.publish().code).toBe(1);
  p.signal("passed");
  const result = p.publish(corrected);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out)).toMatchObject({
    next: "human-review",
    publication: {
      candidate: corrected,
      stage: "ready",
      number: 42,
      ci: { result: "passed" },
    },
  });
  expect(p.git(p.remote, "rev-parse", p.branch)).toBe(corrected);
  expect(p.posts()).toBe(2);
  expect(readFileSync(join(p.home, "pr"), "utf8")).toContain(corrected);
  expect(p.requests()).toHaveLength(2);
}, 60000);

test("publication is opt-in even when earlier commands need no permission list", () => {
  const p = candidate();
  expect(p.review().code).toBe(0);
  expect(
    p.run("publish", p.id, p.target, "--approve-publication", p.sha, p.head)
      .code,
  ).toBe(1);
  expect(p.git(p.remote, "branch", "--format=%(refname:short)")).toBe(
    "develop",
  );
  expect(p.posts()).toBe(1);
}, 30000);

test("drift and protection checks run before any remote write", () => {
  const p = publication();
  expect(p.review().code).toBe(0);
  function rejected() {
    expect(p.publish().code).toBe(1);
    expect(p.posts()).toBe(1);
    expect(readFileSync(join(p.home, "git-calls"), "utf8")).not.toContain(
      " push ",
    );
  }
  function change(path: string, text: string) {
    const initial = readFileSync(path, "utf8");
    writeFileSync(path, text);
    rejected();
    writeFileSync(path, initial);
  }
  change(join(p.home, "reply-0"), '{"login":"someone"}');
  change(p.ticket, readFileSync(p.ticket, "utf8").replace("operator", "other"));
  change(
    p.ticket,
    readFileSync(p.ticket, "utf8").replace("Check types", "Change scope"),
  );
  change(
    join(p.home, "branch"),
    JSON.stringify({ name: "develop", commit: { sha: p.head } }),
  );
  change(join(p.tree, "value.ts"), "manual");
  p.signal("protected");
  rejected();
}, 60000);

test("an interrupted push cannot authorize a draft for a different remote SHA", () => {
  const p = publication();
  expect(p.review().code).toBe(0);
  p.signal("interrupt-push");
  p.publish();
  p.git(
    p.remote,
    "-c",
    "user.name=Other",
    "-c",
    "user.email=other@ci.example",
    "switch",
    p.branch,
  );
  p.git(
    p.remote,
    "-c",
    "user.name=Other",
    "-c",
    "user.email=other@ci.example",
    "commit",
    "--allow-empty",
    "-m",
    "external change",
  );
  expect(p.run("resume", p.id, p.target).code).toBe(1);
  expect(p.publish().code).toBe(1);
  expect(p.posts()).toBe(1);
  expect(
    readFileSync(join(p.home, "git-calls"), "utf8").match(/ push /g),
  ).toHaveLength(1);
}, 30000);

test("a stale run and a check from another app cannot release a draft", () => {
  const p = publication();
  expect(p.review().code).toBe(0);
  p.signal("required");
  p.signal("passed");
  p.signal("wrong-app");
  const first = p.publish();
  expect(first.code).toBe(1);
  expect(JSON.parse(first.out)).toMatchObject({
    publication: { stage: "draft", ci: { result: "missing" } },
  });
  p.signal("stale");
  expect(p.publish().code).toBe(1);
  expect(JSON.parse(readFileSync(join(p.home, "pr"), "utf8"))).toMatchObject({
    draft: true,
  });
}, 30000);

test("ready intent is reconciled after process loss with no second mutation", () => {
  const p = publication();
  expect(p.review().code).toBe(0);
  p.signal("interrupt-ready");
  p.publish();
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    publication: { stage: "marking" },
  });
  expect(JSON.parse(p.run("resume", p.id, p.target).out)).toMatchObject({
    publication: { stage: "ready" },
  });
  expect(p.publish().code).toBe(0);
  expect(
    readFileSync(join(p.home, "calls"), "utf8").match(
      /markPullRequestReadyForReview/g,
    ),
  ).toHaveLength(1);
}, 30000);

for (const scenario of [
  "lost-response",
  "classic-drift",
  "rules-outage",
  "workflow-rule",
  "wrong-pr",
  "duplicate-check",
]) {
  test(
    "a draft stays blocked on " + scenario,
    () => {
      const p = publication();
      expect(p.review().code).toBe(0);
      p.signal(scenario);
      if (
        scenario === "lost-response" ||
        scenario === "wrong-pr" ||
        scenario === "duplicate-check"
      ) {
        p.signal("required");
        p.signal("passed");
      }
      const first = p.publish();
      expect(first.code).toBe(1);
      if (scenario === "lost-response" || scenario === "rules-outage")
        expect(first.out).toBe("");
      if (scenario === "lost-response")
        expect(JSON.parse(p.run("report").out)).toMatchObject({
          failures: [{ operation: "publish", outcome: "unconfirmed" }],
          waits: [],
        });
      p.signal("remove-obligation");
      const second = p.publish();
      expect(second.code).toBe(1);
      expect(JSON.parse(second.out)).toMatchObject({
        publication: { ci: { result: "missing" } },
      });
      expect(
        JSON.parse(readFileSync(join(p.home, "pr"), "utf8")),
      ).toMatchObject({ draft: true });
    },
    40000,
  );
}

test("a late failure requires restoring the draft before publishing a correction", () => {
  const p = publication();
  expect(p.review().code).toBe(0);
  expect(p.publish().code).toBe(0);
  p.signal("required");
  p.signal("failed");
  expect(JSON.parse(p.publish().out)).toMatchObject({
    next: "supervised-implementation",
  });
  p.implementer("echo >> value.ts");
  const corrected = p.commit();
  p.reviewer();
  expect(p.review().code).toBe(0);
  expect(p.publish(corrected).code).toBe(1);
  expect(p.git(p.remote, "rev-parse", p.branch)).toBe(p.head);
  const path = join(p.home, "pr");
  writeFileSync(
    path,
    readFileSync(path, "utf8").replace('"draft":false', '"draft":true'),
  );
  p.signal("running");
  const result = p.publish(corrected);
  expect(JSON.parse(result.out)).toMatchObject({
    publication: {
      stage: "draft",
      candidate: corrected,
      ci: { result: "pending" },
    },
  });
}, 60000);

test("repeated Actions outages retain backoff despite successful issue reads", () => {
  const p = publication();
  expect(p.review().code).toBe(0);
  p.signal("actions-offline");
  const command = [
    "publish",
    p.id,
    p.target,
    "--approve-publication",
    p.sha,
    p.head,
  ];
  const now = Date.now();
  for (const [offset, delay] of [
    [0, 30000],
    [30000, 120000],
  ] as const) {
    expect(runAt(p, now + offset, ...command).exitCode).toBe(1);
    expect(JSON.parse(p.run("status").out)).toMatchObject({
      reason: "connectivity",
      retryAt: now + offset + delay,
    });
  }
  expect(JSON.parse(p.run("report").out)).toMatchObject({
    state: "connectivity",
    waits: Array(2).fill({ operation: "publish", outcome: "connectivity" }),
    failures: [],
  });
  expect(p.posts()).toBe(2);
}, 30000);
