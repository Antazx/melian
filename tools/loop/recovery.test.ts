import { Database } from "bun:sqlite";
import { test, expect } from "bun:test";
import { pilot } from "./fixture";
import { join } from "node:path";
import {
  writeFileSync,
  readFileSync,
  existsSync,
  unlinkSync,
  readdirSync,
} from "node:fs";
import { z } from "zod";

test("pause and stop survive restarts until explicit reconciliation, without granting an assignment", () => {
  const p = pilot();
  for (const command of ["pause", "stop"]) {
    expect(p.run(command, p.id).code).toBe(0);
    expect(p.claim().code).toBe(1);
    expect(JSON.parse(p.run("status").out)).toMatchObject({
      state: "waiting",
      reason: command === "pause" ? "paused" : "stopped",
      next: "manual-resume",
      priorStep: "eligible",
    });
    expect(p.run("resume", crypto.randomUUID(), p.target).code).toBe(1);
    expect(p.run("resume", p.id, p.target).code).toBe(0);
    expect(JSON.parse(p.run("status").out)).toMatchObject({
      reason: "eligible",
      next: "supervised-claim",
    });
    expect(p.posts()).toBe(0);
  }
  expect(p.claim().code).toBe(0);
}, 15000);

function supervised(script: string) {
  const p = pilot({
    files: ["value.ts"],
    attempts: 3,
    seconds: 60,
    decisions: [],
  });
  expect(p.claim().code).toBe(0);
  writeFileSync(
    join(p.home, "codex"),
    '#!/bin/sh\ncat > "$HOME/request"\necho invoked >> "$HOME/count"\n' +
      script,
    { mode: 0o700 },
  );
  const args = ["implement", p.id, p.target, "--supervised"];
  return {
    ...p,
    args,
    invoke: () => p.run(...args),
    restart: () => p.run("resume", p.id, p.target),
    status: () =>
      z
        .object({
          reason: z.string(),
          tree: z.string().optional(),
          retryAt: z.number().optional(),
        })
        .passthrough()
        .parse(JSON.parse(p.run("status").out)),
  };
}

// Move only the disposable CLI process's clock. Production has no clock override.
function runAt(
  p: ReturnType<typeof supervised>,
  now: number,
  ...args: string[]
) {
  const clock = join(p.home, "clock.ts");
  writeFileSync(clock, "Date.now=()=>" + now);
  return Bun.spawnSync(
    [
      process.execPath,
      "--no-install",
      "--preload",
      clock,
      "mission.ts",
      ...args,
    ],
    { env: p.env },
  );
}

const report = `echo '{"kind":"ready","checks":{"regression":"red-green","negative":"passed","types":"passed","suite":"passed","diff":"reviewed"},"acceptance":["passed"],"gaps":[]}'`;
const proposed = `echo pending > value.ts
${report}`;

test("resuming with manual changes invalidates a proposal and preserves both versions", () => {
  const p = supervised(proposed);
  expect(p.invoke().code).toBe(0);
  const tree = z.string().parse(p.status().tree);
  expect(p.run("pause", p.id).code).toBe(0);
  writeFileSync(join(p.tree, "value.ts"), "manual");
  expect(p.restart().code).toBe(1);
  expect(p.status()).toMatchObject({
    reason: "manual-changes",
    next: "operator-review",
  });
  expect(p.status()).not.toHaveProperty("evidence");
  expect(p.run("commit", p.id, p.target, tree).code).toBe(1);
  expect(p.git(p.tree, "show", ":value.ts")).toBe("pending");
  expect(readFileSync(join(p.tree, "value.ts"), "utf8")).toBe("manual");
}, 15000);

test("a killed worker needs explicit review of interrupted edits before a fresh context", async () => {
  const p = supervised(`if grep -q '"resume":"verify"' "$HOME/request"; then
    grep -q pending value.ts || exit 1
    echo '{"kind":"handoff","resume":"test"}'
  else
    echo pending > value.ts
    sleep 12
  fi`);
  const proc = Bun.spawn(["./loop", ...p.args], {
    env: p.env,
    stderr: "ignore",
  });
  const edit = join(p.tree, "value.ts");
  for (let i = 0; i < 200 && !existsSync(edit); i++) await Bun.sleep(20);
  proc.kill("SIGKILL");
  await proc.exited;
  expect(readFileSync(edit, "utf8")).toBe("pending\n");
  expect(p.invoke().code).toBe(1);
  expect(p.restart().code).toBe(1);
  expect(p.run("resume", p.id, p.target, "--reviewed-edits").code).toBe(0);
  expect(p.status()).toMatchObject({
    reason: "handoff",
    attempts: 0,
    resume: "verify",
  });
  expect(p.invoke().code).toBe(0);
  expect(p.status()).toMatchObject({ reason: "handoff", resume: "test" });
}, 15000);

test("provider retry-after survives pause and restart without spending a functional attempt", () => {
  const p = supervised(
    `echo '{"kind":"wait","reason":"provider","retryAfterSeconds":120}'`,
  );
  const before = Date.now();
  expect(p.invoke().code).toBe(1);
  expect(p.status()).toMatchObject({ reason: "provider", attempts: 0 });
  expect(z.number().parse(p.status().retryAt)).toBeGreaterThanOrEqual(
    before + 120000,
  );
  expect(p.run("stop", p.id).code).toBe(0);
  expect(p.restart().code).toBe(0);
  expect(p.invoke().code).toBe(1);
  const retry = z.number().parse(p.status().retryAt);
  expect(runAt(p, retry - 1, ...p.args).exitCode).toBe(1);
  expect(readFileSync(join(p.tree, "../worker/count"), "utf8")).toBe(
    "invoked\n",
  );
  expect(runAt(p, retry, ...p.args).exitCode).toBe(1);
  expect(p.status().retryAt).toBe(retry + 120000);
  expect(readFileSync(join(p.tree, "../worker/count"), "utf8")).toBe(
    "invoked\ninvoked\n",
  );
}, 15000);

test("offline continuation uses the approved local input only after work began and cannot commit", () => {
  const p = supervised(`if test -f value.ts; then
    echo continued >> value.ts
    if test -f "$HOME/ready"; then
      ${report}
      exit 0
    fi
  else
    echo partial > value.ts
  fi
  echo '{"kind":"handoff","resume":"verify"}'`);
  const context = join(p.home, "context");
  const offline = () => p.run(...p.args, "--offline", context);
  writeFileSync(
    context,
    JSON.stringify({
      title: "Bootstrap",
      body: "## Acceptance criteria\n- [ ] Check types",
    }),
  );
  expect(offline().code).toBe(1);
  expect(p.invoke().code).toBe(0);
  p.signal("offline");
  expect(p.invoke().code).toBe(1);
  const calls = () => readFileSync(join(p.home, "calls"), "utf8");
  const before = calls();
  const deadline = z.number().parse(p.status().retryAt);
  expect(p.restart().code).toBe(1);
  expect(p.invoke().code).toBe(1);
  expect(offline().code).toBe(0);
  expect(p.status()).toMatchObject({
    reason: "connectivity",
    prior: "handoff",
    attempts: 0,
  });
  expect(calls()).toBe(before);
  const approved = readFileSync(context);
  writeFileSync(context, '{"title":"Changed","body":"Other"}');
  expect(offline().code).toBe(1);
  expect(readFileSync(join(p.tree, "value.ts"), "utf8")).toBe(
    "partial\ncontinued\n",
  );
  expect(p.posts()).toBe(1);
  writeFileSync(context, approved);
  writeFileSync(join(p.tree, "../worker/ready"), "");
  expect(offline().code).toBe(0);
  const tree = z.string().parse(p.status().tree);
  expect(p.run("commit", p.id, p.target, tree).code).toBe(1);
  expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(p.sha);
  expect(calls()).toBe(before);
  unlinkSync(join(p.home, "offline"));
  expect(runAt(p, deadline, "resume", p.id, p.target).exitCode).toBe(0);
  expect(p.status().reason).toBe("proposed");
}, 20000);

test("recover a damaged SQLite file without replaying the assignment or trusting old evidence", () => {
  const p = supervised(proposed);
  expect(p.invoke().code).toBe(0);
  const state = join(
    p.home,
    "Library/Application Support/melian-loop/Antazx/melian",
  );
  const file = join(state, "mission.sqlite");
  expect(p.run("recover", p.id).code).toBe(1);
  writeFileSync(file, "damaged");
  expect(p.status()).toMatchObject({
    reason: "damaged",
    next: "recover",
    id: p.id,
  });
  expect(p.run("recover", crypto.randomUUID()).code).toBe(1);
  expect(p.run("recover", p.id).code).toBe(0);
  const kept = readdirSync(state).find((name) =>
    name.startsWith("mission.sqlite.damaged-"),
  );
  expect(readFileSync(join(state, kept ?? "missing"), "utf8")).toBe("damaged");
  expect(p.status()).not.toHaveProperty("evidence");
  expect(p.status()).toMatchObject({
    reason: "recovered",
    next: "manual-resume",
  });
  expect(JSON.parse(p.run("audit").out)).toContainEqual(
    expect.objectContaining({ operation: "recover", outcome: "recovered" }),
  );
  expect(p.claim().code).toBe(1);
  expect(p.restart().code).toBe(0);
  expect(p.status()).toMatchObject({
    reason: "proposed",
    next: "confirm-local-commit",
  });
  expect(p.posts()).toBe(1);
}, 15000);

test("a stale backup cannot reauthorize an interrupted assignment even after a second recovery", () => {
  const p = pilot();
  p.signal("interrupt-claim");
  expect(p.claim().code).not.toBe(0);
  const file = join(
    p.home,
    "Library/Application Support/melian-loop/Antazx/melian/mission.sqlite",
  );
  for (let i = 0; i < 2; i++) {
    writeFileSync(file, "damaged");
    expect(p.run("recover", p.id).code).toBe(0);
    expect(JSON.parse(p.run("status").out)).toMatchObject({
      reason: "unverified",
      next: "operator-review",
    });
    expect(p.run("resume", p.id, p.target).code).toBe(1);
    expect(p.claim().code).toBe(1);
  }
  expect(p.posts()).toBe(1);
}, 15000);

test("resume confirms a pending assignment without repeating a write or creating a worktree", () => {
  const p = pilot();
  p.signal("interrupt-claim");
  expect(p.claim().code).not.toBe(0);
  expect(p.run("resume", p.id, p.target).code).toBe(0);
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    reason: "claimed",
    next: "verify-base",
  });
  expect(p.posts()).toBe(1);
  expect(existsSync(p.tree)).toBeFalse();
});

test("pause interrupts an active worker and keeps a resumable handoff without an incident", async () => {
  const p = supervised("echo pending > value.ts\nexec sleep 12");
  const proc = Bun.spawn(["./loop", ...p.args], {
    env: p.env,
    stderr: "ignore",
  });
  const edit = join(p.tree, "value.ts");
  try {
    for (let i = 0; i < 200 && !existsSync(edit); i++) await Bun.sleep(20);
    expect(existsSync(edit)).toBeTrue();
    expect(p.run("pause", p.id).code).toBe(0);
    expect(
      await Promise.race([proc.exited, Bun.sleep(2500).then(() => -1)]),
    ).toBe(1);
    expect(p.status()).toMatchObject({
      state: "waiting",
      reason: "paused",
      priorStep: "handoff",
    });
    expect(p.restart().code).toBe(0);
    expect(p.status()).toMatchObject({ reason: "handoff", resume: "verify" });
    expect(readFileSync(edit, "utf8")).toBe("pending\n");
    expect(p.git(p.tree, "diff", "--cached", "--name-only")).toBe("");
  } finally {
    if (proc.exitCode === null) proc.kill();
  }
}, 15000);

test("resume verifies an interrupted commit exactly once and refuses ownership drift", () => {
  const p = supervised(proposed);
  expect(p.invoke().code).toBe(0);
  p.signal("interrupt-commit");
  expect(
    p.run("commit", p.id, p.target, z.string().parse(p.status().tree)).code,
  ).not.toBe(0);
  const head = p.git(p.tree, "rev-parse", "HEAD");
  expect(p.restart().code).toBe(0);
  expect(p.status()).toMatchObject({ reason: "implemented", candidate: head });
  expect(p.run("stop", p.id).code).toBe(0);
  writeFileSync(
    p.ticket,
    readFileSync(p.ticket, "utf8").replace("operator", "other"),
  );
  expect(p.restart().code).toBe(1);
  expect(p.status().reason).toBe("stopped");
  expect(JSON.parse(p.run("audit").out)).toContainEqual(
    expect.objectContaining({ operation: "resume", decision: "deny" }),
  );
  expect(p.status()).not.toHaveProperty("evidence");
  expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(head);
}, 16000);

test("a busy database is never replaced as damaged", () => {
  const p = pilot();
  const state = join(
    p.home,
    "Library/Application Support/melian-loop/Antazx/melian",
  );
  using writer = new Database(join(state, "mission.sqlite"), {
    readwrite: true,
  });
  writer.run("BEGIN EXCLUSIVE");
  expect(p.run("recover", p.id).code).toBe(1);
  writer.run("ROLLBACK");
  expect(
    readdirSync(state).some((name) => name.includes(".damaged-")),
  ).toBeFalse();
  expect(p.claim().code).toBe(0);
}, 10000);

test("pausing independent diagnosis retains the third failure and the read-only next step", async () => {
  const p =
    supervised(`if grep -q 'Independent read-only diagnosis only' "$HOME/request"; then
    touch "$HOME/entered"
    exec sleep 12
  fi
  echo '{"kind":"failed","check":"types","caseId":"example"}'`);
  for (let i = 0; i < 3; i++) expect(p.invoke().code).toBe(1);
  const marker = join(p.tree, "../worker/entered");
  const proc = Bun.spawn(["./loop", ...p.args, "diagnose"], {
    env: p.env,
    stderr: "ignore",
  });
  try {
    for (let i = 0; i < 200 && !existsSync(marker); i++) await Bun.sleep(20);
    expect(existsSync(marker)).toBeTrue();
    expect(p.run("pause", p.id).code).toBe(0);
    expect(await proc.exited).toBe(1);
    expect(p.restart().code).toBe(0);
    expect(p.status()).toMatchObject({
      attempts: 3,
      next: "independent-diagnosis",
    });
    expect(p.invoke().code).toBe(1);
  } finally {
    if (proc.exitCode === null) proc.kill();
  }
}, 20000);

test("temporary Git inspection failure keeps the paused proposal for reconciliation", () => {
  const p = supervised(proposed);
  expect(p.invoke().code).toBe(0);
  const tree = p.status().tree;
  expect(p.run("pause", p.id).code).toBe(0);
  const git = join(p.home, "git");
  const script = readFileSync(git, "utf8");
  writeFileSync(
    git,
    script.replace(
      'case " $* " in',
      'case " $* " in\n*" worktree list "*) exit 1;;',
    ),
  );
  expect(p.restart().code).toBe(1);
  expect(p.status().reason).toBe("paused");
  writeFileSync(git, script);
  expect(p.restart().code).toBe(0);
  expect(p.status()).toMatchObject({ reason: "proposed", tree });
}, 15000);

test("repeated damage preserves recovery and emergency decisions as well as the stop", () => {
  const p = pilot();
  const file = join(
    p.home,
    "Library/Application Support/melian-loop/Antazx/melian/mission.sqlite",
  );
  expect(p.run("recover", p.id).code).toBe(1);
  expect(p.run("emergency-stop").code).toBe(0);
  for (let i = 0; i < 2; i++) {
    writeFileSync(file, "damaged");
    expect(p.run("recover", p.id).code).toBe(0);
    expect(JSON.parse(p.run("status").out)).toMatchObject({
      state: "suspended",
      incident: "emergency-stop",
    });
  }
  const events = z
    .array(z.object({ operation: z.string(), decision: z.string() }))
    .parse(JSON.parse(p.run("audit").out));
  expect(events.filter((event) => event.operation === "recover")).toEqual([
    { operation: "recover", decision: "deny" },
    { operation: "recover", decision: "allow" },
    { operation: "recover", decision: "allow" },
  ]);
  expect(events).toContainEqual({
    operation: "emergency-stop",
    decision: "allow",
  });
  expect(p.posts()).toBe(0);
}, 10000);
