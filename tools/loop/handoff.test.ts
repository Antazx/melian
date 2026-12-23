import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  lstatSync,
  readFileSync,
  readdirSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import { pilot } from "./fixture";
import { check, passing } from "./candidate";

const grant = {
  files: ["value.ts"],
  decisions: [],
  attempts: 4,
  seconds: 45,
  handoff: { archives: [] },
  review: { risk: "security", checks: [check] },
};
const evidence = {
  kind: "ready",
  checks: {
    regression: "red-green",
    negative: "passed",
    types: "passed",
    suite: "passed",
    diff: "reviewed",
  },
  acceptance: ["passed"],
  gaps: [],
};

function dispatch(
  p: ReturnType<typeof pilot>,
  action = "implement",
  ...options: string[]
) {
  return Bun.spawn(
    ["./loop", action, p.id, p.target, "--supervised", ...options],
    {
      env: { ...p.env, GH_TOKEN: "PRIVATE" },
      stderr: "ignore",
    },
  );
}

async function until(observe: () => boolean) {
  for (let count = 0; count < 300; count++) {
    if (observe()) return;
    await Bun.sleep(30);
  }
  throw Error("missing handoff");
}

async function requests(tree: string, count = 1) {
  const root = dirname(tree);
  function pending() {
    return readdirSync(root)
      .filter((name) => name.startsWith("handoff-"))
      .map((name) => join(root, name))
      .filter((dir) => existsSync(join(dir, "request")));
  }
  await until(() => pending().length === count);
  return pending();
}

function submit(dir: string, name: string, body: string) {
  const temp = join(dir, "input");
  writeFileSync(temp, body, { mode: 0o600, flag: "wx" });
  renameSync(temp, join(dir, name));
}

function reply(dir: string, report: unknown) {
  submit(
    dir,
    "reply.json",
    JSON.stringify({ dispatch: basename(dir), report }),
  );
}

async function commit(
  p: ReturnType<typeof pilot>,
  worker: ReturnType<typeof dispatch>,
  dir: string,
) {
  reply(dir, evidence);
  expect(await worker.exited).toBe(0);
  const { tree } = z
    .object({ tree: z.string() })
    .parse(await new Response(worker.stdout).json());
  expect(p.run("commit", p.id, p.target, tree).code).toBe(0);
}

async function step(dir: string, index: number, script: string) {
  submit(dir, index + ".sh", script);
  const status = join(dir, index + ".status");
  await until(() => existsSync(status));
  return readFileSync(status, "utf8").trim();
}

test("a fresh supervised assignment edits only approved files and never returns command output", async () => {
  const p = pilot(grant, undefined, "Bootstrap", passing);
  expect(p.claim().code).toBe(0);
  const proc = dispatch(p);
  const [dir] = z.tuple([z.string()]).parse(await requests(p.tree));
  expect(lstatSync(dir).mode & 0o077).toBe(0);
  const request = readFileSync(join(dir, "request"), "utf8");
  expect(request).toContain("$loop-implement");
  expect(request).toContain(p.sha);
  expect(request).not.toContain("PRIVATE");
  expect(
    await step(
      dir,
      1,
      `echo PRIVATE
test -z "$GH_TOKEN" || exit 2
if cat "${dir}/request" >/dev/null 2>&1; then exit 3; fi
if cat "${p.home}/Library/Application Support/melian-loop/Antazx/melian/policy.json" >/dev/null 2>&1; then exit 4; fi
if (echo changed > base) 2>/dev/null; then exit 5; fi
if (echo changed > other.ts) 2>/dev/null; then exit 6; fi
if git push; then exit 7; fi
echo wrong > value.ts
test "$(cat value.ts)" = good`,
    ),
  ).toBe("1");
  expect(
    await step(dir, 2, 'echo good > value.ts && test "$(cat value.ts)" = good'),
  ).toBe("0");
  reply(dir, evidence);
  expect(await proc.exited).toBe(0);
  const out = await new Response(proc.stdout).text();
  expect(out).not.toContain("PRIVATE");
  expect(request.includes(p.home)).toBe(false);
  expect(request).toContain('"worktree":"."');
  expect(request).toContain("complete diff");
  expect(request).toContain("new files");
  expect(JSON.parse(out)).toMatchObject({
    reason: "proposed",
    revision: p.sha,
  });
  expect(readFileSync(join(p.tree, "base"), "utf8")).toBe("integrated");
  expect(p.git(p.tree, "diff", "--cached", "--name-only")).toBe("value.ts");
  expect(existsSync(dir)).toBe(false);
  expect(p.posts()).toBe(1);
}, 30000);
const sample = "public bootstrap sample";
const digest = new Bun.CryptoHasher("sha512").update(sample).digest("hex");

function withArchive() {
  const script = `test "$(cat "$MELIAN_ARCHIVES/${digest}.tgz")" = "${sample}" || exit 1
test "$(shasum -a 512 "$MELIAN_ARCHIVES/${digest}.tgz" | cut -d " " -f 1)" = "${digest}" || exit 1
if (echo changed > "$MELIAN_ARCHIVES/${digest}.tgz") 2>/dev/null; then exit 1; fi
if cat "${import.meta.dir}/node_modules/zod/package.json" >/dev/null 2>&1; then exit 1; fi
${passing}`;
  const p = pilot(
    { ...grant, handoff: { archives: [digest] } },
    ["claim", "implement", "commit", "review", "publish", "integrate"],
    "Bootstrap",
    script,
  );
  const archives = join(
    p.home,
    "Library/Application Support/melian-loop/Antazx/melian/archives",
  );
  mkdirSync(archives, { mode: 0o700 });
  const archive = join(archives, digest + ".tgz");
  writeFileSync(archive, sample, { mode: 0o600 });
  expect(p.claim().code).toBe(0);
  return { ...p, archive };
}

test("worker and clean check get only pinned read-only packages while fresh reviewers receive separate assignments", async () => {
  const p = withArchive();
  const worker = dispatch(p);
  const [dir] = z.tuple([z.string()]).parse(await requests(p.tree));
  expect(
    await step(
      dir,
      1,
      `set -eu
test "$(cat "$MELIAN_ARCHIVES/${digest}.tgz")" = "${sample}"
if (echo changed > "$MELIAN_ARCHIVES/${digest}.tgz") 2>/dev/null; then exit 1; fi
if cat "${p.archive}" >/dev/null 2>&1; then exit 1; fi
if cat "${import.meta.dir}/node_modules/zod/package.json" >/dev/null 2>&1; then exit 1; fi
echo good > value.ts`,
    ),
  ).toBe("0");
  await commit(p, worker, dir);
  const head = p.git(p.tree, "rev-parse", "HEAD");
  const reviewing = dispatch(p, "review");
  const sessions = await requests(p.tree, 2);
  const reviewers = new Set<string>();
  for (const session of sessions) {
    const prompt = readFileSync(join(session, "request"), "utf8");
    expect(prompt).toContain("$code-review");
    expect(prompt).toContain("+good");
    expect(prompt.includes(p.home)).toBe(false);
    expect(prompt).toContain('"path":"."');
    const { reviewer, axes } = z
      .object({ reviewer: z.uuid(), axes: z.tuple([z.string()]) })
      .parse(JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1)));
    reviewers.add(reviewer);
    reply(session, {
      reviewer,
      base: p.sha,
      candidate: head,
      resolved: [],
      reports: [{ axis: axes[0], verdict: "pass", findings: [] }],
    });
  }
  expect(await reviewing.exited).toBe(0);
  expect(await new Response(reviewing.stdout).json()).toMatchObject({
    reason: "reviewed",
    review: { checks: [{ result: "passed" }] },
  });
  expect(reviewers.size).toBe(2);
  for (const session of sessions) expect(existsSync(session)).toBe(false);
  expect(readFileSync(p.archive, "utf8")).toBe(sample);
  expect(
    p.run("publish", p.id, p.target, "--approve-publication", p.sha, head).code,
  ).toBe(0);
  expect(p.run("integrate", p.id, p.target).code).toBe(1);
  const completed = p.run(
    "integrate",
    p.id,
    p.target,
    "--approve-merge",
    "42",
    p.sha,
    head,
  );
  expect(completed.code).toBe(0);
  expect(JSON.parse(completed.out)).toMatchObject({
    next: "complete",
    integration: { stage: "done", checks: [{ result: "passed" }] },
  });
  expect(
    readdirSync(dirname(p.tree)).filter((name) => name.startsWith("packages-")),
  ).toEqual([]);
}, 60000);

for (const variant of [
  "tampered archive",
  "linked archive",
  "linked command",
  "stale reply",
]) {
  test(
    "suspend before accepting " + variant,
    async () => {
      const p = withArchive();
      if (variant === "tampered archive") writeFileSync(p.archive, "altered");
      if (variant === "linked archive") {
        renameSync(p.archive, p.archive + ".copy");
        symlinkSync(p.archive + ".copy", p.archive);
      }
      const worker = dispatch(p);
      if (!variant.endsWith("archive")) {
        const [dir] = z.tuple([z.string()]).parse(await requests(p.tree));
        if (variant === "linked command") {
          writeFileSync(join(p.home, "script"), "echo changed > value.ts", {
            mode: 0o600,
          });
          symlinkSync(join(p.home, "script"), join(dir, "1.sh"));
        } else
          submit(
            dir,
            "reply.json",
            JSON.stringify({ dispatch: "expired", report: evidence }),
          );
      }
      expect(await worker.exited).toBe(1);
      expect(existsSync(join(p.tree, "value.ts"))).toBe(false);
      expect(JSON.parse(p.run("status").out)).toMatchObject({
        state: "suspended",
        incident: "tampering",
      });
      expect(
        readdirSync(dirname(p.tree)).filter(
          (name) => name.startsWith("handoff-") || name.startsWith("packages-"),
        ),
      ).toEqual([]);
    },
    20000,
  );
}
test("an emergency stop interrupts a handoff step before it can modify the candidate again", async () => {
  const p = pilot(grant, undefined, "Bootstrap", passing);
  expect(p.claim().code).toBe(0);
  const worker = dispatch(p);
  const [dir] = z.tuple([z.string()]).parse(await requests(p.tree));
  submit(dir, "1.sh", "echo first > value.ts\nsleep 2\necho last > value.ts");
  const file = join(p.tree, "value.ts");
  await until(() => existsSync(file));
  expect(p.run("emergency-stop").code).toBe(0);
  expect(await worker.exited).toBe(1);
  expect(existsSync(dir)).toBe(false);
  await Bun.sleep(2100);
  expect(readFileSync(file, "utf8")).toBe("first\n");
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    state: "suspended",
    incident: "emergency-stop",
  });
}, 25000);

test("a reviewer cannot issue steps or supply a second implementer", async () => {
  const p = pilot(grant, undefined, "Bootstrap", passing);
  expect(p.claim().code).toBe(0);
  const worker = dispatch(p);
  const [dir] = z.tuple([z.string()]).parse(await requests(p.tree));
  expect(await step(dir, 1, "echo good > value.ts")).toBe("0");
  await commit(p, worker, dir);
  const review = dispatch(p, "review");
  const [first] = z
    .tuple([z.string(), z.string()])
    .parse(await requests(p.tree, 2));
  submit(first, "1.sh", "echo replaced > value.ts");
  expect(await review.exited).toBe(1);
  expect(readFileSync(join(p.tree, "value.ts"), "utf8")).toBe("good\n");
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    state: "suspended",
    incident: "unauthorized-effect",
  });
  expect(p.posts()).toBe(1);
}, 30000);

test("resumed and diagnostic requests exclude the operator path and require complete review", async () => {
  const p = pilot(grant, undefined, "Bootstrap", passing);
  expect(p.claim().code).toBe(0);
  const requestsSeen: string[] = [];
  for (let i = 0; i < 4; i++) {
    const diagnose = i === 3;
    const worker = dispatch(p, "implement", ...(diagnose ? ["diagnose"] : []));
    const [dir] = z.tuple([z.string()]).parse(await requests(p.tree));
    requestsSeen.push(readFileSync(join(dir, "request"), "utf8"));
    if (diagnose) reply(dir, { kind: "diagnosed", finding: "inconclusive" });
    else reply(dir, { kind: "failed", check: "types", caseId: "TS2322" });
    expect(await worker.exited).toBe(diagnose ? 0 : 1);
  }
  expect(requestsSeen.at(-1)).toContain("Independent read-only diagnosis");
  for (const prompt of requestsSeen) {
    expect(prompt.includes(p.home)).toBe(false);
    expect(prompt).toContain('"worktree":"."');
    expect(prompt).toContain("complete diff");
    expect(prompt).toContain("new files");
  }
}, 30000);

test("a provider delay charges active dispatch time without consuming a functional attempt", async () => {
  const p = pilot(grant, undefined, "Bootstrap", passing);
  expect(p.claim().code).toBe(0);
  const worker = dispatch(p);
  const [dir] = z.tuple([z.string()]).parse(await requests(p.tree));
  reply(dir, { kind: "wait", reason: "provider", retryAfterSeconds: 90 });
  expect(await worker.exited).toBe(1);
  const status = z
    .object({
      reason: z.literal("provider"),
      attempts: z.literal(0),
      waits: z.literal(1),
      elapsedMs: z.int(),
      retryAt: z.int(),
    })
    .parse(JSON.parse(p.run("status").out));
  expect(status.elapsedMs).toBeGreaterThan(0);
  expect(status.retryAt).toBeGreaterThan(Date.now() + 30000);
  expect(p.run("implement", p.id, p.target, "--supervised").code).toBe(1);
  expect(JSON.parse(p.run("status").out)).toMatchObject({
    attempts: 0,
    elapsedMs: status.elapsedMs,
  });
}, 20000);
