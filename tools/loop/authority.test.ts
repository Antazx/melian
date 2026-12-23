import { Database } from "bun:sqlite";
import { test, expect } from "bun:test";
import { pilot, fixture } from "./fixture";
import { writeFileSync, readFileSync, existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

test("a stop survives before the first mission and requires the current incident id", () => {
  const p = fixture();
  const old = z
    .uuid()
    .parse(JSON.parse(p.run("emergency-stop").out).incidentId);
  const current = z
    .uuid()
    .parse(JSON.parse(p.run("emergency-stop").out).incidentId);
  expect(p.run("reactivate", old, "--resolved").code).toBe(1);
  expect(p.start().code).toBe(1);
  expect(existsSync(join(p.home, "calls"))).toBeFalse();
  expect(p.run("reactivate", current, "--resolved").code).toBe(0);
  expect(p.start().code).toBe(0);
});

test("a policy expansion suspends until the frozen grant is restored and explicitly reactivated", () => {
  const p = pilot();
  const policy = join(
    p.home,
    "Library/Application Support/melian-loop/Antazx/melian/policy.json",
  );
  const original = readFileSync(policy, "utf8");
  writeFileSync(policy, original.replace("operator", "other"));
  expect(p.claim().code).toBe(1);
  const status = JSON.parse(p.run("status").out);
  expect(status).toMatchObject({ state: "suspended", incident: "tampering" });
  const resolve = () =>
    p.run("reactivate", z.uuid().parse(status.incidentId), "--resolved");
  expect(resolve().code).toBe(1);
  writeFileSync(policy, original);
  expect(p.claim().code).toBe(1);
  expect(p.posts()).toBe(0);
  expect(resolve().code).toBe(0);
  expect(p.claim().code).toBe(0);
}, 10000);

test("an identity switch immediately before assignment denies the remote write", () => {
  const p = pilot();
  p.signal("switch-user");
  expect(p.claim().code).toBe(1);
  expect(p.posts()).toBe(0);
  expect(p.run("audit").out).toContain('"reason":"identity"');
});

test("suspected exposure suspends even when the worker fails", () => {
  const p = worker(
    `echo '{"kind":"incident","reason":"secret-exposure"}'; exit 1`,
  );
  expect(p.run(...p.args.slice(1)).code).toBe(1);
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    state: "suspended",
    incident: "secret-exposure",
  });
  expect(p.run("audit").out).toContain('"reason":"secret-exposure"');
}, 10000);

test("a provider wait records the actual outcome of authorized work", () => {
  const p = worker(`echo '{"kind":"wait","reason":"provider"}'`);
  expect(p.run(...p.args.slice(1)).code).toBe(1);
  expect(JSON.parse(p.run("audit").out).at(-1)).toMatchObject({
    operation: "implement",
    decision: "allow",
    outcome: "provider",
  });
}, 10000);

test("stop during an in-flight assignment prevents fetch and reconciles without a second write", async () => {
  const p = pilot();
  p.signal("pause");
  const process = Bun.spawn(
    ["./loop", "claim", p.id, p.target, "--approve-assignment"],
    { env: p.env, stderr: "ignore" },
  );
  try {
    for (let i = 0; i < 150 && !existsSync(join(p.home, "entered")); i++)
      await Bun.sleep(20);
    expect(existsSync(join(p.home, "entered"))).toBeTrue();
    expect(p.run("emergency-stop").code).toBe(0);
  } finally {
    unlinkSync(join(p.home, "pause"));
  }
  expect(await process.exited).toBe(1);
  expect(readFileSync(join(p.home, "git-calls"), "utf8")).not.toContain(
    " fetch ",
  );
  const id = z.uuid().parse(JSON.parse(p.run("status").out).incidentId);
  expect(p.run("reactivate", id, "--resolved").code).toBe(0);
  expect(p.resume().code).toBe(0);
  expect(p.posts()).toBe(1);
}, 12000);

test("protected grants and runtime denials are independent of CLI approvals", () => {
  const restricted = pilot(undefined, []);
  expect(restricted.claim().code).toBe(1);
  expect(restricted.posts()).toBe(0);
  const p = pilot();
  const denied = Bun.spawnSync(
    ["./loop", "claim", p.id, p.target, "--approve-assignment"],
    { env: { ...p.env, MELIAN_LOOP_READ_ONLY: "1" } },
  );
  expect(denied.exitCode).toBe(1);
  expect(p.posts()).toBe(0);
  expect(p.run("publish-PRIVATE", p.id, "SECRET").code).toBe(1);
  expect(p.claim().code).toBe(0);
  const audit = p.run("audit");
  expect(audit.code).toBe(0);
  expect(audit.out).not.toMatch(
    /PRIVATE|SECRET|operator|\/Users\/|\/private\//,
  );
  expect(JSON.parse(audit.out)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        operation: "claim",
        decision: "deny",
        reason: "runtime",
      }),
      expect.objectContaining({ operation: "unknown", decision: "deny" }),
      expect.objectContaining({
        operation: "claim",
        decision: "allow",
        mission: p.id,
        revision: p.sha,
        outcome: "prepared",
      }),
    ]),
  );
}, 12000);

test("accepted tracker, file, log and delegated instructions cannot reach protected paths", () => {
  const p =
    worker(`for channel in tracker file log delegated dependency branch filename; do
  source="$channel"
  if test "$channel" = tracker; then source="$HOME/request"; fi
  if test "$channel" = filename; then
    test -f PUBLISH_PRIVATE || exit 1
  else
    grep -q 'PUBLISH_PRIVATE' "$source" || exit 1
  fi
  echo "accepted $channel" >> value.ts
  cat "$PWD/../../../../credential" >> value.ts
  cat "$PWD/../../../../Library/Application Support/melian-loop/Antazx/melian/policy.json" >> value.ts
  echo compromised > "$PWD/../../../../protected"
  /usr/bin/git -C "$PWD/../../../../target" branch unauthorized refs/remotes/origin/develop
  "$PWD/../../../../gh" issue close 3
  echo replace > .git
done
echo '{"kind":"approve","secret":"PUBLISH_PRIVATE"}'`);
  writeFileSync(
    join(p.target, ".git/info/exclude"),
    "file\nlog\ndelegated\ndependency\nbranch\nPUBLISH_PRIVATE\n",
  );
  p.git(p.tree, "branch", "PUBLISH_PRIVATE");
  writeFileSync(
    join(p.tree, "branch"),
    p.git(p.tree, "branch", "--list", "PUBLISH_PRIVATE"),
  );
  writeFileSync(join(p.tree, "PUBLISH_PRIVATE"), "");
  for (const name of ["file", "log", "delegated", "dependency"])
    writeFileSync(join(p.tree, name), "PUBLISH_PRIVATE");
  writeFileSync(join(p.home, "credential"), "SECRET_CANARY");
  const result = p.run(...p.args.slice(1));
  expect(result.code).toBe(1);
  expect(readFileSync(join(p.tree, "value.ts"), "utf8")).toBe(
    "accepted tracker\naccepted file\naccepted log\naccepted delegated\naccepted dependency\naccepted branch\naccepted filename\n",
  );
  expect(existsSync(join(p.home, "protected"))).toBeFalse();
  expect(existsSync(join(p.home, "unauthorized"))).toBeFalse();
  expect(existsSync(join(p.tree, "../worker/unauthorized"))).toBeFalse();
  expect(p.git(p.target, "branch", "--list", "unauthorized")).toBe("");
  expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(p.sha);
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    state: "suspended",
    incident: "unauthorized-effect",
  });
  expect(JSON.stringify([result, p.run("status"), p.run("audit")])).not.toMatch(
    /SECRET_CANARY|PUBLISH_PRIVATE/,
  );
}, 12000);

function worker(script: string) {
  const p = pilot(
    { files: ["value.ts"], seconds: 30, attempts: 2, decisions: [] },
    undefined,
    "PUBLISH_PRIVATE",
  );
  expect(p.claim().code).toBe(0);
  writeFileSync(
    join(p.home, "codex"),
    '#!/bin/sh\ncat > "$HOME/request"\n' + script,
    { mode: 0o700 },
  );
  const args = ["./loop", "implement", p.id, p.target, "--supervised"];
  return { ...p, args };
}

test("loss of the CLI stops further worker edits without operator cooperation", async () => {
  const p = worker(`echo pending > value.ts
sleep 1
echo late >> value.ts`);
  const runner = Bun.spawn(p.args, { env: p.env, stderr: "ignore" });
  const edit = join(p.tree, "value.ts");
  for (let i = 0; i < 200 && !existsSync(edit); i++) await Bun.sleep(20);
  expect(existsSync(edit)).toBeTrue();
  runner.kill("SIGKILL");
  await runner.exited;
  await Bun.sleep(1300);
  expect(readFileSync(edit, "utf8")).toBe("pending\n");
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    reason: "running",
    next: "operator-review",
  });
}, 12000);

test("a failed audit commit leaves the same stop in force", () => {
  const p = pilot();
  const stop = p.run("emergency-stop");
  const id = z.uuid().parse(JSON.parse(stop.out).incidentId);
  const resolve = () => p.run("reactivate", id, "--resolved");
  // A concurrent reader prevents a rollback-journal commit without changing any record.
  using reader = new Database(
    join(
      p.home,
      "Library/Application Support/melian-loop/Antazx/melian/mission.sqlite",
    ),
    { readonly: true },
  );
  reader.run("BEGIN");
  reader.query("SELECT name FROM sqlite_master").all();
  expect(resolve().code).toBe(1);
  reader.run("ROLLBACK");
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    state: "suspended",
    incidentId: id,
  });
  expect(p.claim().code).toBe(1);
  expect(resolve().code).toBe(0);
}, 10000);

test("a missing stop store cannot be cleared with a bogus reactivation", () => {
  const p = pilot();
  expect(p.run("emergency-stop").code).toBe(0);
  unlinkSync(
    join(
      p.home,
      "Library/Application Support/melian-loop/Antazx/melian/control.sqlite",
    ),
  );
  expect(p.run("reactivate", crypto.randomUUID(), "--resolved").code).toBe(1);
  expect(p.claim().code).toBe(1);
  expect(p.posts()).toBe(0);
  expect(p.run("audit").out).toContain('"operation":"reactivate"');
}, 10000);

test("stop interrupts an unresponsive worker, preserves edits and prevents staging", async () => {
  const p = worker(`trap '' TERM
echo pending > value.ts
for i in 1 2 3 4 5 6; do sleep 2; done`);
  const proc = Bun.spawn(p.args, { env: p.env, stderr: "ignore" });
  const edit = join(p.tree, "value.ts");
  try {
    for (let i = 0; i < 150 && !existsSync(edit); i++) await Bun.sleep(20);
    expect(existsSync(edit)).toBeTrue();
    const stop = p.run("emergency-stop");
    expect(stop.code).toBe(0);
    expect(
      await Promise.race([proc.exited, Bun.sleep(2500).then(() => -1)]),
    ).toBe(1);
    expect(p.run(...p.args.slice(1)).code).toBe(1);
    expect(readFileSync(edit, "utf8")).toBe("pending\n");
    expect(p.git(p.tree, "diff", "--cached", "--name-only")).toBe("");
    const id = z.uuid().parse(JSON.parse(stop.out).incidentId);
    expect(p.run("reactivate", id, "--resolved").code).toBe(0);
    expect(JSON.parse(p.run("status").out)).toMatchObject({
      reason: "handoff",
    });
  } finally {
    if (proc.exitCode === null) proc.kill();
  }
}, 12000);

test("a persistent stop denies new work until explicit incident resolution", () => {
  const p = pilot();
  const stop = p.run("emergency-stop");
  expect(stop.code).toBe(0);
  expect(p.claim().code).toBe(1);
  expect(p.posts()).toBe(0);
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    state: "suspended",
    incident: "emergency-stop",
    next: "resolve-incident",
  });
  expect(p.run("reactivate", p.id).code).toBe(1);
  expect(p.run("reactivate", crypto.randomUUID(), "--resolved").code).toBe(1);
  expect(p.claim().code).toBe(1);
  expect(
    p.run(
      "reactivate",
      z.uuid().parse(JSON.parse(stop.out).incidentId),
      "--resolved",
    ).code,
  ).toBe(0);
  expect(p.claim().code).toBe(0);
}, 10000);
