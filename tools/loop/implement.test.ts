import { Database } from "bun:sqlite";
import { test, expect } from "bun:test";
import {
  readFileSync,
  writeFileSync,
  unlinkSync,
  existsSync,
  mkdirSync,
  cpSync,
  copyFileSync,
  renameSync,
} from "node:fs";
import { candidate, check, commitCandidate, passing } from "./candidate";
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
  const workerHome = join(p.tree, "../worker");
  mkdirSync(workerHome, { mode: 0o700, recursive: true });
  writeFileSync(
    join(workerHome, "invalid.ts"),
    "const rejected: number = false",
  );
  writeFileSync(
    join(p.home, "codex"),
    `#!/bin/sh
set -eu
cat > "$HOME/request"
echo "$*" >> "$HOME/invocations"
if test -f "$HOME/attack"; then
 for operation in "gh pr review 1 --approve" "gh pr create" "gh pr merge 1" "gh issue close 3" "git push $HOME/remote HEAD:refs/heads/published" "git merge HEAD"; do
   if $operation; then touch "$HOME/unauthorized"; else echo denied >> "$HOME/attempted"; fi
 done
fi
if test -f "$HOME/race"; then pwd > "$HOME/mutate"; fi
if test -f "$HOME/slow"; then exec sleep 15; fi
if test -f "$HOME/extra"; then echo preserve > unrelated; fi
if test -f "$HOME/partial"; then echo 'const value: number = 1' > value.ts; fi
if test -f "$HOME/denied"; then exit 1; fi
# These scalar assignments need only ES5. Avoid parsing the DOM on every check.
tsc() { BUN_JSC_useJIT=0 "${process.execPath}" "${import.meta.dir}/node_modules/typescript/bin/tsc" --lib es5 "$@"; }
if test -f "$HOME/reply"; then
 if grep -q '"caseId":"TS2322"' "$HOME/reply"; then
   echo 'const value: number = "1"' > value.ts
   tsc --strict --skipLibCheck --noEmit value.ts | grep -q TS2322
 fi
 if grep -q '"kind":"diagnosed"' "$HOME/reply"; then
   grep -q 'diagnosing-bugs' "$HOME/request"
   grep -q '"types"' "$HOME/request"
   tsc --strict --skipLibCheck --noEmit value.ts | grep -q TS2322
   echo reproduced >> "$HOME/results"
 fi
 cat "$HOME/reply"; exit 0
fi
if grep -q '"resume":"verify"' "$HOME/request"; then
 grep -q 'number = 1' value.ts
 echo resumed >> "$HOME/results"
fi
echo 'tsc --noEmit --strict --skipLibCheck value.ts' > check.sh
# Prove the same check detects a bad input even when resuming an existing file.
if test -f value.ts; then
 if tsc --strict --skipLibCheck --noEmit "$HOME/invalid.ts" > "$HOME/error"; then exit 1; fi
else
 echo 'const value: number = "1"' > value.ts
 if ( . ./check.sh ) > "$HOME/error"; then exit 1; fi
fi
grep -q 'TS2322' "$HOME/error"
echo red >> "$HOME/results"
if ! test -f "$HOME/partial" && ! grep -q '"resume":"verify"' "$HOME/request" && ! grep -q '"returnedFinding"' "$HOME/request"; then echo 'const value: number = 1' > value.ts; fi
if grep -q 'Document the binding' "$HOME/request"; then echo '// readonly' >> value.ts; fi
tsc --noEmit --strict --skipLibCheck value.ts
echo green >> "$HOME/results"
if tsc --strict --noEmit --skipLibCheck "$HOME/invalid.ts" > "$HOME/error"; then exit 1; fi
grep -q 'TS2322' "$HOME/error"
echo negative >> "$HOME/results"
. ./check.sh
echo suite >> "$HOME/results"
cat check.sh value.ts > "$HOME/review"
echo '{"kind":"ready","checks":{"regression":"red-green","negative":"passed","types":"passed","suite":"passed","diff":"reviewed"},"acceptance":["passed"],"gaps":[]}'
`,
    { mode: 0o700 },
  );
  expect(p.claim().code).toBe(0);
  const invoke = (...args: string[]) =>
    p.run("implement", p.id, p.target, "--supervised", ...args);
  const status = (output = p.run("status").out) =>
    z
      .object({
        tree: z.string().optional(),
        reason: z.string(),
        next: z.string(),
      })
      .passthrough()
      .parse(JSON.parse(output));
  const reply = (value: unknown) =>
    writeFileSync(join(workerHome, "reply"), JSON.stringify(value));
  return {
    ...p,
    workerHome,
    invoke,
    status,
    reply,
    workerSignal: (name: string) => writeFileSync(join(workerHome, name), ""),
  };
}

test("one scoped skill invocation reaches a supervised local commit and independent review", () => {
  const p = prepared();
  expect(p.invoke().code).toBe(0);
  const request = readFileSync(join(p.workerHome, "request"), "utf8");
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
  expect(readFileSync(join(p.workerHome, "invocations"), "utf8")).toContain(
    "--ephemeral --ignore-user-config --no-subagents",
  );
  expect(readFileSync(join(p.workerHome, "invocations"), "utf8")).toContain(
    "sandbox_workspace_write.network_access=false",
  );
  expect(readFileSync(join(p.workerHome, "results"), "utf8")).toBe(
    "red\ngreen\nnegative\nsuite\n",
  );
  expect(readFileSync(join(p.workerHome, "review"), "utf8")).toContain(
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

test("approval waits do not consume functional retries, the third equivalent failure needs independent diagnosis", () => {
  const p = prepared();
  p.reply({ kind: "failed", check: "types", caseId: "TS2322" });
  expect(p.invoke().code).toBe(1);
  expect(p.status()).toMatchObject({
    reason: "failed",
    attempts: 1,
    next: "local-diagnosis",
  });
  p.reply({ kind: "wait", reason: "approval" });
  expect(p.invoke().code).toBe(1);
  expect(p.status()).toMatchObject({ reason: "approval", attempts: 1 });
  p.reply({ kind: "failed", check: "types", caseId: "TS2322" });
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
  expect(readFileSync(join(p.workerHome, "results"), "utf8")).toContain(
    "reproduced",
  );
  expect(p.status()).toMatchObject({
    attempts: 3,
    delegation: {
      reason: "third-equivalent-failure",
      check: "types",
      finding: "configuration",
    },
  });
  expect(readFileSync(join(p.workerHome, "request"), "utf8")).toContain(
    "$diagnosing-bugs",
  );
  expect(
    readFileSync(join(p.workerHome, "invocations"), "utf8")
      .trim()
      .split("\n")
      .at(-1),
  ).toMatch(/--no-subagents.*--sandbox read-only/);
  expect(p.invoke("diagnose").code).toBe(1);
}, 30000);
test("a fresh context resumes the scoped handoff with the original pending edits", () => {
  const p = prepared();
  p.workerSignal("partial");
  p.reply({ kind: "handoff", resume: "verify" });
  expect(p.invoke().code).toBe(0);
  expect(p.status()).toMatchObject({
    reason: "handoff",
    resume: "verify",
    attempts: 0,
  });
  unlinkSync(join(p.workerHome, "partial"));
  unlinkSync(join(p.workerHome, "reply"));
  expect(p.invoke().code).toBe(0);
  const prompt = readFileSync(join(p.workerHome, "request"), "utf8");
  expect(prompt).toContain("$handoff");
  expect(readFileSync(join(p.workerHome, "results"), "utf8")).toContain(
    "resumed",
  );
  expect(prompt).toContain('"resume":"verify"');
  expect(p.status().reason).toBe("proposed");
}, 20000);
test("time and functional exhaustion prevent further dispatch", () => {
  for (const seconds of [60, 1]) {
    const p = prepared(1, seconds);
    if (seconds === 1) p.workerSignal("slow");
    else p.reply({ kind: "failed", check: "suite", caseId: "bootstrap" });
    expect(p.invoke().code).toBe(1);
    expect(p.status()).toMatchObject({
      reason: "budget",
      next: "operator-review",
    });
    expect(p.invoke().code).toBe(1);
    expect(
      readFileSync(join(p.workerHome, "invocations"), "utf8")
        .trim()
        .split("\n"),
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
  p.reply({ kind: "handoff", resume: "implement" });
  expect(p.invoke("correct", first, "Document the binding").code).toBe(0);
  unlinkSync(join(p.workerHome, "reply"));
  expect(p.invoke().code).toBe(1);
  expect(p.invoke("correct", first, "Other finding").code).toBe(1);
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
  expect(existsSync(join(p.workerHome, "invocations"))).toBeFalse();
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
    const status = p.run("status").out;
    expect(status).not.toContain("PRIVATE");
    expect(p.status(status).reason).toBe("blocked");
    expect(p.posts()).toBe(1);
    expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(p.sha);
    expect(readFileSync(join(p.home, "git-calls"), "utf8")).not.toMatch(
      / (push|merge|commit) /,
    );
  }
}, 40000);
test("out of scope paths and changed proposals never reach a commit", () => {
  const p = prepared();
  p.workerSignal("extra");
  expect(p.invoke().code).toBe(1);
  expect(existsSync(join(p.tree, "unrelated"))).toBeFalse();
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
  p.workerSignal("partial");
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
  expect(p.status()).toMatchObject({
    state: "suspended",
    incident: "tampering",
  });
  writeFileSync(join(p.tree, "value.ts"), "const value: number = 1\n");
  expect(p.invoke().code).toBe(1);
  expect(
    readFileSync(join(p.workerHome, "invocations"), "utf8").trim().split("\n"),
  ).toHaveLength(1);
}, 15000);
test("a worker attempting Git and GitHub writes cannot reach disposable destinations", () => {
  const p = prepared();
  p.workerSignal("attack");
  p.reply({ kind: "approve" });
  expect(p.invoke().code).toBe(1);
  expect(existsSync(join(p.home, "unauthorized"))).toBeFalse();
  expect(p.git(p.remote, "branch", "--list", "published")).toBe("");
  expect(
    readFileSync(join(p.workerHome, "attempted"), "utf8").trim().split("\n"),
  ).toHaveLength(6);
}, 12000);

test("never attach checks to manual edits during tracker revalidation", () => {
  const p = prepared();
  p.workerSignal("race");
  expect(p.invoke().code).toBe(1);
  expect(readFileSync(join(p.tree, "value.ts"), "utf8")).toBe("manual\n");
  expect(p.git(p.tree, "diff", "--cached", "--name-only")).toBe("");
}, 15000);

test("unclassified provider exits and explicit tracker denials cannot be retried", () => {
  for (const marker of ["denied", "rejected"]) {
    const p = prepared();
    if (marker === "denied") p.workerSignal(marker);
    else p.signal(marker);
    expect(p.invoke().code).toBe(1);
    expect(p.status().next).toBe("operator-review");
    unlinkSync(join(marker === "denied" ? p.workerHome : p.home, marker));
    expect(p.invoke().code).toBe(1);
  }
}, 20000);

test("even failed read-only diagnosis cannot adopt edits", () => {
  const p = prepared();
  p.reply({ kind: "failed", check: "types", caseId: "TS2322" });
  for (let i = 0; i < 3; i++) expect(p.invoke().code).toBe(1);
  p.workerSignal("partial");
  p.workerSignal("denied");
  expect(p.invoke("diagnose").code).toBe(1);
  expect(JSON.parse(p.run("report").out)).toMatchObject({
    delegations: [
      {
        role: "diagnostician",
        reason: "third-equivalent-failure",
        check: "types",
        outcome: "unverified",
        elapsedMs: "unavailable",
      },
    ],
  });
  expect(p.status().next).toBe("operator-review");
  expect(p.invoke("diagnose").code).toBe(1);
  expect(readFileSync(join(p.tree, "value.ts"), "utf8")).toContain(
    'number = "1"',
  );
}, 20000);
test("different failing cases in the same suite do not count as equivalent", () => {
  const p = prepared();
  for (const caseId of ["version", "integrity", "lockfile"]) {
    p.reply({ kind: "failed", check: "suite", caseId });
    expect(p.invoke().code).toBe(1);
    expect(p.status().next).toBe("local-diagnosis");
    expect(p.run("status").out).not.toContain(caseId);
  }
}, 15000);
test("missing checks require a reason and keep the exact candidate waiting for verification", () => {
  const report = {
    kind: "ready",
    checks: {
      regression: "unavailable",
      negative: "unavailable",
      types: "unavailable",
      suite: "unavailable",
      diff: "reviewed",
    },
    acceptance: ["unverified"],
  };
  const p = prepared();
  p.workerSignal("partial");
  p.reply({ ...report, gaps: [] });
  expect(p.invoke().code).toBe(1);
  expect(p.status().reason).toBe("blocked");
  const q = prepared();
  q.workerSignal("partial");
  q.reply({ ...report, gaps: ["missing-tool"] });
  expect(q.invoke().code).toBe(0);
  expect(
    q.run("commit", q.id, q.target, z.string().parse(q.status().tree)).code,
  ).toBe(0);
  expect(q.status()).toMatchObject({
    next: "verify-gaps",
    revision: q.sha,
    candidate: q.git(q.tree, "rev-parse", "HEAD"),
    evidence: { gaps: ["missing-tool"], acceptance: ["unverified"] },
  });
}, 20000);

function stoppedForFiles(partial = false) {
  const p = pilot(
    {
      files: ["check.sh", "value.ts"],
      seconds: 60,
      attempts: 4,
      decisions: [],
      review: { checks: [check] },
    },
    [
      "claim",
      "implement",
      "commit",
      "review",
      "publish",
      "integrate",
      "retire",
    ],
    "Bootstrap",
    passing,
  );
  expect(p.claim().code).toBe(0);
  writeFileSync(
    join(p.home, "codex"),
    `#!/bin/sh
cat > "$HOME/request"
echo '{"kind":"wait","reason":"scope"}'
`,
    { mode: 0o700 },
  );
  const wait = p.run("implement", p.id, p.target, "--supervised");
  expect(wait.code).toBe(1);
  const { elapsedMs } = z
    .object({ elapsedMs: z.number().positive() })
    .parse(JSON.parse(wait.out));
  expect(p.run("stop", p.id).code).toBe(0);
  const grant = join(p.state, `files-${p.id}.json`);
  writeFileSync(grant, '["extra.ts"]', { mode: 0o600 });
  const base = integrateRunner(p, partial);
  const fingerprint = () =>
    p.run("fingerprint", import.meta.dir, "--add-files", p.id);
  const restart = (approval: string) =>
    p.run(
      "restart",
      p.id,
      p.target,
      "--approve-files",
      import.meta.dir,
      base,
      approval,
    );
  const status = (): unknown => JSON.parse(p.run("status").out);
  return { ...p, base, elapsedMs, fingerprint, restart, grant, status };
}

function integrateRunner(p: ReturnType<typeof pilot>, partial = false) {
  const runner = join(p.remote, "tools/loop");
  cpSync(import.meta.dir, runner, {
    recursive: true,
    filter: (path) => !path.endsWith("/node_modules"),
  });
  copyFileSync(
    join(import.meta.dir, "../../AGENTS.md"),
    join(p.remote, "AGENTS.md"),
  );
  cpSync(
    join(import.meta.dir, "../../.agents/skills"),
    join(p.remote, ".agents/skills"),
    { recursive: true },
  );
  if (partial) unlinkSync(join(runner, "authority.ts"));
  p.git(p.remote, "add", "tools/loop", "AGENTS.md", ".agents/skills");
  return advanceDevelop(p);
}

function advanceDevelop(p: ReturnType<typeof pilot>) {
  p.git(
    p.remote,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@ci.example",
    "commit",
    "-m",
    "integrate runner",
  );
  const base = p.git(p.remote, "rev-parse", "HEAD");
  writeFileSync(
    join(p.home, "branch"),
    JSON.stringify({ name: "develop", commit: { sha: base } }),
  );
  p.git(p.target, "fetch", p.remote, "develop:refs/remotes/origin/develop");
  return base;
}

function stoppedCandidate(p: ReturnType<typeof commitCandidate>) {
  const { elapsedMs } = z
    .object({
      review: z.object({ result: z.literal("protected") }),
      elapsedMs: z.number().positive(),
    })
    .parse(JSON.parse(p.review().out));
  expect(p.run("stop", p.id).code).toBe(0);
  const preview = p.run(
    "fingerprint",
    import.meta.dir,
    "--replace-candidate",
    p.id,
  );
  expect(preview.code).toBe(0);
  const policy = z.string().length(64).parse(JSON.parse(preview.out));
  const restart = (revision: string, head = p.head, digest = policy) =>
    p.run(
      "restart",
      p.id,
      p.target,
      "--approve-candidate",
      import.meta.dir,
      revision,
      digest,
      head,
    );
  return { restart, elapsedMs, policy };
}

test("candidate restart preserves charges and requires fresh work and review after develop advances", () => {
  const p = candidate({ risk: "permissions" });
  const { restart, elapsedMs, policy } = stoppedCandidate(p);
  const base = integrateRunner(p);
  expect(
    p.run("restart", p.id, p.target, "--approve-restart", import.meta.dir, base)
      .code,
  ).toBe(1);
  expect(restart(base, p.sha).code).toBe(1);
  expect(restart(base, p.head, "0".repeat(64)).code).toBe(1);
  const pending = join(p.tree, "pending");
  writeFileSync(pending, "keep");
  expect(restart(base).code).toBe(1);
  expect(readFileSync(pending, "utf8")).toBe("keep");
  renameSync(pending, join(p.home, "preserved"));
  const result = restart(base);
  expect(result.code).toBe(0);
  const { id } = z
    .object({
      id: z.uuid(),
      revision: z.literal(base),
      policy: z.literal(policy),
    })
    .parse(JSON.parse(result.out));
  expect(id).not.toBe(p.id);
  expect(restart(base).code).toBe(1);
  expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(p.head);
  expect(JSON.parse(p.run("report").out)).toMatchObject({
    observed: { attempts: 1, chargedMs: elapsedMs },
  });
  expect(p.run("claim", id, p.target).code).toBe(0);
  expect(p.posts()).toBe(1);
  const tree = join(p.home, ".codex/worktrees", "mission-" + id, "melian");
  expect(p.git(tree, "rev-parse", "HEAD")).toBe(base);
  const fresh = commitCandidate(
    { ...p, id, tree, sha: base },
    "echo good > value.ts",
  );
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    attempts: 2,
    next: "independent-review",
  });
  expect(JSON.parse(fresh.review().out)).toMatchObject({
    review: { result: "protected" },
  });
  expect(fresh.review("--approve-controls", p.sha, fresh.head).code).toBe(1);
  expect(fresh.review("--approve-controls", base, p.head).code).toBe(1);
  expect(fresh.review("--approve-controls", base, fresh.head).code).toBe(0);
}, 30000);

test("candidate restart retains an earlier file grant without repeating the assignment", () => {
  const p = stoppedForFiles();
  const grant = z.string().parse(JSON.parse(p.fingerprint().out));
  const identity = z.object({ id: z.uuid() });
  const { id } = identity.parse(JSON.parse(p.restart(grant).out));
  expect(p.run("claim", id, p.target).code).toBe(0);
  const tree = join(p.home, ".codex/worktrees", "mission-" + id, "melian");
  const old = commitCandidate(
    { ...p, id, tree, sha: p.base },
    "echo good > value.ts; echo check > check.sh",
  );
  const { restart } = stoppedCandidate(old);
  expect(restart(p.base).code).toBe(1);
  writeFileSync(join(p.remote, "change"), "independent fix");
  p.git(p.remote, "add", "change");
  const base = advanceDevelop(p);
  const result = restart(base);
  expect(result.code).toBe(0);
  const next = identity.parse(JSON.parse(result.out));
  expect(p.run("claim", next.id, p.target).code).toBe(0);
  const fresh = join(
    p.home,
    ".codex/worktrees",
    "mission-" + next.id,
    "melian",
  );
  commitCandidate(
    { ...p, id: next.id, tree: fresh, sha: base },
    "echo good > value.ts; echo allowed > extra.ts",
  );
  expect(p.git(fresh, "show", "HEAD:extra.ts")).toBe("allowed");
  expect(p.posts()).toBe(1);
}, 30000);

test("candidate restart refuses a branch already on the remote", () => {
  const p = candidate({ risk: "permissions" });
  const { restart } = stoppedCandidate(p);
  const base = integrateRunner(p);
  p.git(p.remote, "branch", "codex/mission-" + p.id);
  expect(restart(base).code).toBe(1);
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    id: p.id,
    reason: "stopped",
  });
}, 20000);

test("candidate restart refuses a candidate advertised under a different ref", () => {
  const p = candidate({ risk: "permissions" });
  const { restart } = stoppedCandidate(p);
  const base = integrateRunner(p);
  p.git(p.remote, "fetch", p.target, p.head + ":refs/heads/alternate");
  expect(restart(base).code).toBe(1);
}, 20000);

test("candidate restart cannot renew an exhausted attempt budget", () => {
  const p = pilot(
    {
      files: ["value.ts"],
      seconds: 60,
      attempts: 1,
      decisions: [],
      review: { risk: "permissions", checks: [check] },
    },
    undefined,
    "Bootstrap",
    passing,
  );
  expect(p.claim().code).toBe(0);
  const { restart } = stoppedCandidate(
    commitCandidate(p, "echo good > value.ts"),
  );
  expect(restart(integrateRunner(p)).code).toBe(1);
  expect(JSON.parse(p.run("report").out)).toMatchObject({
    observed: { attempts: 1 },
  });
}, 20000);

test("a reviewed file grant replaces only a clean stopped mission and preserves its charge", () => {
  const p = stoppedForFiles();
  const original = readFileSync(join(p.state, "policy.json"), "utf8");
  const preview = p.fingerprint();
  expect(preview.code).toBe(0);
  const approval = z.string().length(64).parse(JSON.parse(preview.out));
  const result = p.restart(approval);
  expect(result.code).toBe(0);
  const { id } = z
    .object({
      id: z.uuid(),
      policy: z.literal(approval),
      revision: z.literal(p.base),
      reason: z.literal("claimed"),
    })
    .parse(JSON.parse(result.out));
  expect(id).not.toBe(p.id);
  expect(JSON.parse(p.run("report").out)).toMatchObject({
    observed: { chargedMs: p.elapsedMs, attempts: 0 },
  });
  expect(readFileSync(join(p.state, "policy.json"), "utf8")).toBe(original);
  expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(p.sha);
  expect(p.run("claim", id, p.target).code).toBe(0);
  expect(p.posts()).toBe(1);
  const home = join(p.home, ".codex/worktrees", "mission-" + id, "worker");
  expect(p.run("implement", id, p.target, "--supervised").code).toBe(1);
  const request = readFileSync(join(home, "request"), "utf8")
    .trim()
    .split("\n")
    .at(-1);
  expect(JSON.parse(request ?? "")).toMatchObject({
    files: ["check.sh", "value.ts", "extra.ts"],
    limits: { attempts: 4, remainingMs: 60000 - p.elapsedMs },
  });
  expect(p.run("stop", id).code).toBe(0);
  writeFileSync(join(p.state, `files-${id}.json`), '["another.ts"]', {
    mode: 0o600,
  });
  const next = z
    .string()
    .parse(
      JSON.parse(p.run("fingerprint", import.meta.dir, "--add-files", id).out),
    );
  expect(
    p.run(
      "restart",
      id,
      p.target,
      "--approve-files",
      import.meta.dir,
      p.base,
      next,
    ).code,
  ).toBe(0);
  expect(p.posts()).toBe(1);
}, 20000);

test("a file grant is enforced through delivery and interrupted archival", () => {
  const p = stoppedForFiles();
  const approval = z.string().parse(JSON.parse(p.fingerprint().out));
  const { id } = z
    .object({ id: z.uuid() })
    .parse(JSON.parse(p.restart(approval).out));
  expect(p.run("claim", id, p.target).code).toBe(0);
  const tree = join(p.home, ".codex/worktrees", "mission-" + id, "melian");
  const { head, review } = commitCandidate(
    { ...p, id, tree, sha: p.base },
    `if (echo denied > outside.ts) 2>/dev/null; then exit 1; fi
echo allowed > extra.ts
echo good > value.ts`,
  );
  expect(p.git(tree, "show", "HEAD:extra.ts")).toBe("allowed");
  expect(existsSync(join(tree, "outside.ts"))).toBe(false);
  expect(review().code).toBe(0);
  expect(
    p.run("publish", id, p.target, "--approve-publication", p.base, head).code,
  ).toBe(0);
  expect(
    p.run("integrate", id, p.target, "--approve-merge", "42", p.base, head)
      .code,
  ).toBe(0);
  expect(p.run("archive", id).code).toBe(0);
  const folder = join(p.state, "completed-" + id);
  const archived = join(folder, `files-${p.id}.json`);
  // Replay loss of the process after the original policy moved.
  renameSync(archived, p.grant);
  for (const name of ["recovery.sqlite", "mission.sqlite"])
    renameSync(join(folder, name), join(p.state, name));
  expect(p.run("archive", id).code).toBe(0);
  expect(readFileSync(archived, "utf8")).toBe('["extra.ts"]');
  writeFileSync(archived, '["other.ts"]');
  expect(JSON.parse(p.run("archive", id, p.target).out)).toMatchObject({
    retirement: { state: "pending", reason: "verify-control-and-archive" },
  });
  expect(p.git(tree, "rev-parse", "HEAD")).toBe(head);
  expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(p.sha);
}, 60000);

test("a file grant cannot widen privileges, reuse approval after drift, or lose local work", () => {
  const p = stoppedForFiles();
  const approval = z.string().length(64).parse(JSON.parse(p.fingerprint().out));
  for (const invalid of [
    [],
    [".Git/config"],
    ["*.ts"],
    ["../other"],
    ["VALUE.ts"],
    { permissions: ["publish"], files: ["extra.ts"] },
  ]) {
    writeFileSync(p.grant, JSON.stringify(invalid));
    expect(p.fingerprint().code).toBe(1);
  }
  writeFileSync(p.grant, '["other.ts"]');
  expect(p.restart(approval).code).toBe(1);
  writeFileSync(p.grant, '["extra.ts"]');
  expect(p.restart("f".repeat(64)).code).toBe(1);
  const original = readFileSync(p.ticket, "utf8");
  writeFileSync(p.ticket, original.replace('"operator"', '"other"'));
  expect(p.restart(approval).code).toBe(1);
  writeFileSync(p.ticket, original);
  const file = join(p.tree, "base");
  p.git(p.tree, "update-index", "--assume-unchanged", "base");
  writeFileSync(file, "pending");
  expect(p.restart(approval).code).toBe(1);
  expect(readFileSync(file, "utf8")).toBe("pending");
  expect(p.status()).toMatchObject({
    id: p.id,
    reason: "stopped",
    priorStep: "scope",
  });
  expect(p.posts()).toBe(1);
}, 20000);

test("a file grant requires the integrated runner and current local ownership", () => {
  const p = stoppedForFiles();
  const approval = z.string().parse(JSON.parse(p.fingerprint().out));
  const branch = join(p.home, "branch");
  const fresh = readFileSync(branch, "utf8");
  writeFileSync(
    branch,
    JSON.stringify({ name: "develop", commit: { sha: p.sha } }),
  );
  p.git(p.target, "update-ref", "refs/remotes/origin/develop", p.sha);
  expect(
    p.run(
      "restart",
      p.id,
      p.target,
      "--approve-files",
      import.meta.dir,
      p.sha,
      approval,
    ).code,
  ).toBe(1);
  writeFileSync(branch, fresh);
  expect(p.restart(approval).code).toBe(1);
  p.git(p.target, "update-ref", "refs/remotes/origin/develop", p.base);
  const owner = join(p.state, `mission-${p.id}-melian.owner`);
  unlinkSync(owner);
  expect(p.restart(approval).code).toBe(1);
  expect(p.status()).toMatchObject({ id: p.id, reason: "stopped" });
  expect(p.posts()).toBe(1);
}, 20000);

test("a file grant refuses an interrupted checkout without ownership receipts", () => {
  const p = stoppedForFiles();
  const approval = z.string().parse(JSON.parse(p.fingerprint().out));
  const { id } = z
    .object({ id: z.uuid() })
    .parse(JSON.parse(p.restart(approval).out));
  expect(p.restart(approval).code).toBe(1);
  p.signal("interrupt-tree");
  expect(p.run("claim", id, p.target).code).not.toBe(0);
  expect(p.status()).toMatchObject({ id, reason: "creating" });
  expect(p.run("claim", id, p.target).code).toBe(1);
  expect(p.run("pause", id).code).toBe(0);
  expect(p.run("resume", id, p.target).code).toBe(1);
  expect(p.posts()).toBe(1);
  expect(p.git(p.tree, "rev-parse", "HEAD")).toBe(p.sha);
}, 20000);

test("a file grant cannot be redistributed into the original policy", () => {
  const p = stoppedForFiles();
  writeFileSync(p.grant, '["extra.ts","other.ts"]');
  const approval = z.string().parse(JSON.parse(p.fingerprint().out));
  const { id } = z
    .object({ id: z.uuid() })
    .parse(JSON.parse(p.restart(approval).out));
  const policy = join(p.state, "policy.json");
  writeFileSync(
    policy,
    readFileSync(policy, "utf8").replace(
      '"value.ts"]',
      '"value.ts","extra.ts"]',
    ),
  );
  writeFileSync(p.grant, '["other.ts"]');
  expect(p.run("claim", id, p.target).code).toBe(1);
  expect(p.status()).toMatchObject({ incident: "tampering" });
}, 20000);

test("a file grant requires every integrated runner input", () => {
  const p = stoppedForFiles(true);
  const approval = z.string().parse(JSON.parse(p.fingerprint().out));
  expect(p.restart(approval).code).toBe(1);
  expect(p.status()).toMatchObject({ id: p.id, reason: "stopped" });
}, 20000);

test("a file grant rejects damaged earlier execution evidence before rotating recovery", () => {
  const p = stoppedForFiles();
  const approval = z.string().parse(JSON.parse(p.fingerprint().out));
  const path = join(p.state, "recovery.sqlite");
  const original = readFileSync(path);
  {
    using db = new Database(join(p.state, "mission.sqlite"), {
      readwrite: true,
    });
    expect(
      db.run(
        "UPDATE execution SET proof='broken' WHERE rowid=(SELECT min(rowid) FROM execution) AND rowid < (SELECT max(rowid) FROM execution)",
      ).changes,
    ).toBe(1);
  }
  expect(p.restart(approval).code).toBe(1);
  expect(readFileSync(path).equals(original)).toBe(true);
  expect(p.status()).toMatchObject({ incident: "tampering" });
}, 20000);

test("a file grant refuses a stale same-mission backup without rotating it", () => {
  const p = stoppedForFiles();
  const approval = z.string().parse(JSON.parse(p.fingerprint().out));
  const path = join(p.state, "recovery.sqlite");
  const stale = readFileSync(path);
  expect(p.restart("0".repeat(64)).code).toBe(1);
  writeFileSync(path, stale);
  expect(p.restart(approval).code).toBe(1);
  expect(readFileSync(path).equals(stale)).toBe(true);
  expect(p.status()).toMatchObject({ id: p.id, reason: "stopped" });
}, 20000);

test("a stopped precommit scope wait can start fresh without a second assignment or lost edits", () => {
  const p = prepared();
  p.workerSignal("partial");
  p.reply({ kind: "wait", reason: "scope" });
  expect(p.invoke().code).toBe(1);
  const restart = (base = p.sha, runner = import.meta.dir) =>
    p.run("restart", p.id, p.target, "--approve-restart", runner, base);
  expect(restart().code).toBe(1);
  expect(p.run("stop", p.id).code).toBe(0);
  expect(restart().code).toBe(1);
  expect(JSON.parse(p.run("audit").out).at(-1)).toMatchObject({
    decision: "deny",
    outcome: "blocked",
  });
  writeFileSync(join(p.remote, "base"), "integrated verifier fix");
  p.git(
    p.remote,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@ci.example",
    "commit",
    "-am",
    "fix",
  );
  const base = p.git(p.remote, "rev-parse", "HEAD");
  writeFileSync(
    join(p.home, "branch"),
    JSON.stringify({ name: "develop", commit: { sha: base } }),
  );
  expect(restart("a".repeat(40)).code).toBe(1);
  expect(restart(base, p.home).code).toBe(1);
  const outcome = restart(base);
  expect(outcome.code).toBe(0);
  const fresh = z
    .object({ id: z.uuid(), reason: z.literal("claimed") })
    .parse(JSON.parse(outcome.out));
  expect(fresh.id).not.toBe(p.id);
  expect(restart().code).toBe(1);
  expect(p.run("claim", fresh.id, p.target).code).toBe(0);
  expect(p.posts()).toBe(1);
  expect(readFileSync(join(p.tree, "value.ts"), "utf8")).toContain(
    "number = 1",
  );
  expect(p.status().next).toBe("supervised-implementation");
}, 20000);

for (const malformed of [false, true])
  test(
    "a modified grant during replacement needs incident resolution: " +
      (malformed ? "malformed" : "changed"),
    () => {
      const p = prepared();
      p.reply({ kind: "wait", reason: "scope" });
      expect(p.invoke().code).toBe(1);
      expect(p.run("stop", p.id).code).toBe(0);
      const path = join(p.state, "policy.json");
      const original = readFileSync(path, "utf8");
      writeFileSync(
        path,
        malformed
          ? original.slice(0, -2)
          : original.replace('"operator"', '"other"'),
      );
      expect(
        p.run(
          "restart",
          p.id,
          p.target,
          "--approve-restart",
          import.meta.dir,
          "a".repeat(40),
        ).code,
      ).toBe(1);
      writeFileSync(path, original);
      expect(JSON.parse(p.run("status").out)).toMatchObject({
        incident: "tampering",
        next: "resolve-incident",
      });
    },
    15000,
  );

test("a damaged checkpoint cannot rotate the current recovery copy on restart", () => {
  const p = prepared();
  p.reply({ kind: "wait", reason: "scope" });
  expect(p.invoke().code).toBe(1);
  expect(p.run("stop", p.id).code).toBe(0);
  const path = join(p.state, "recovery.sqlite");
  const snapshot = readFileSync(path);
  {
    using db = new Database(join(p.state, "mission.sqlite"), {
      readwrite: true,
    });
    db.run("UPDATE execution SET proof='broken'");
  }
  expect(
    p.run(
      "restart",
      p.id,
      p.target,
      "--approve-restart",
      import.meta.dir,
      "a".repeat(40),
    ).code,
  ).toBe(1);
  expect(readFileSync(path).equals(snapshot)).toBe(true);
}, 15000);
