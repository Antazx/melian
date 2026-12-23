import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { deferred } from "../loop/delivery";
import { thresholds } from "./doctor.json";
import { checkRelease } from "./release";
import { promotionCommand, rehearsePromotion } from "./promotion";

const original = process.cwd();
const home = process.env["HOME"];
const root = mkdtempSync(join(tmpdir(), "melian-promotion-"));
const cwd = join(root, "repo");
const today =
  deferred
    .map(({ reviewedOn }) => reviewedOn)
    .sort()
    .at(-1) ?? "";
function git(...args: string[]) {
  const result = Bun.spawnSync(
    [
      "/usr/bin/git",
      "-c",
      "user.name=CI",
      "-c",
      "user.email=ci@melian.example",
      ...args,
    ],
    { cwd, env: { HOME: root, PATH: "/usr/bin:/bin" } },
  );
  expect(result.success).toBe(true);
  return result.stdout.toString();
}
beforeAll(() => {
  mkdirSync(join(cwd, "tools/ci"), { recursive: true });
  for (const name of [
    "LICENSE",
    "NOTICE",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
  ])
    copyFileSync(name, join(cwd, name));
  writeFileSync(
    join(cwd, "tools/ci/doctor.json"),
    JSON.stringify({ version: 1, thresholds, reviews: {} }),
  );
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "fixture");
  process.env["HOME"] = root;
  setSystemTime(new Date(today));
});
// Bun records the JUnit file relative to the working directory between tests.
beforeEach(() => process.chdir(cwd));
afterEach(() => process.chdir(original));
afterAll(() => {
  setSystemTime();
  if (home === undefined) delete process.env["HOME"];
  else process.env["HOME"] = home;
  rmSync(root, { recursive: true });
});

function candidate(tag: string) {
  const product = tag.startsWith("demo-") ? "static-demo" : "local-filter";
  const result = checkRelease([product, tag, "--rehearse", "darwin-arm64"]);
  if (result.kind !== "synthetic") throw Error(result.reason);
  try {
    return {
      bytes: readFileSync(result.path).toString("base64"),
      sha256: result.sha256,
    };
  } finally {
    rmSync(dirname(result.path), { recursive: true });
  }
}

function request(
  current: ReturnType<typeof candidate>,
  previous: ReturnType<typeof candidate>,
  destination = "releases",
) {
  return {
    destination,
    candidate: current.bytes,
    previous: previous.bytes,
    approval: {
      destination,
      ...(destination === "pages" ? { cost: "free" } : {}),
      sha256: current.sha256,
      previousSha256: previous.sha256,
      security: "clear",
      compatibility: "verified",
    },
    scenario: "healthy",
  };
}

test("Releases promotes only the approved bytes and keeps the previous verified envelope across revisions", () => {
  const previous = candidate("filter-v0.1.9");
  git("commit", "--allow-empty", "-qm", "next revision");
  const current = candidate("filter-v0.1.10");
  const plan = request(current, previous);
  expect(
    rehearsePromotion({ ...plan, scenario: "smoke-failure" }),
  ).toMatchObject({
    kind: "restored",
    active: previous.sha256,
    action: "offer-previous",
  });
  expect(rehearsePromotion(plan)).toEqual({
    kind: "promoted",
    destination: "releases",
    attempts: 1,
    smoke: "passed",
    active: current.sha256,
    retained: previous.sha256,
  });
}, 15000);

test("only an earlier stable patch of the approved product is safe to restore", () => {
  const current = candidate("demo-v0.1.10+new");
  const plan = request(current, candidate("demo-v0.1.9"));
  expect(rehearsePromotion(plan)).toEqual({
    kind: "blocked",
    reason: "wrong_destination",
  });
  const approval = { ...plan.approval, destination: "pages", cost: "free" };
  const pages = { ...plan, destination: "pages", approval };
  expect(rehearsePromotion(pages)).toMatchObject({
    kind: "promoted",
    destination: "pages",
    active: current.sha256,
  });
  for (const tag of [
    "demo-v0.1.10+old",
    "demo-v0.1.11",
    "demo-v0.0.9",
    "demo-v0.1.8-rc.1",
    "demo-v0.1.8-rc-v0.1.7",
    "demo-v1.1.1",
    "demo-v0.1.99999999999999999999",
  ]) {
    const previous = candidate(tag);
    expect(
      rehearsePromotion({
        ...pages,
        previous: previous.bytes,
        approval: { ...approval, previousSha256: previous.sha256 },
      }),
    ).toEqual({ kind: "blocked", reason: "unsafe_rollback" });
  }
  const earlier = candidate("demo-v0.1.9-rc.1");
  expect(
    rehearsePromotion({
      ...pages,
      candidate: earlier.bytes,
      approval: { ...approval, sha256: earlier.sha256 },
    }),
  ).toEqual({ kind: "blocked", reason: "unsafe_rollback" });
  const filter = candidate("filter-v0.1.8");
  expect(
    rehearsePromotion({
      ...pages,
      previous: filter.bytes,
      approval: { ...approval, previousSha256: filter.sha256 },
    }),
  ).toEqual({ kind: "blocked", reason: "unsafe_rollback" });
}, 15000);

test("failed readiness or smoke restores and verifies the previous active bytes without concealing the failure", () => {
  const prior = candidate("demo-v0.2.0");
  const next = candidate("demo-v0.2.1");
  const plan = request(next, prior, "pages");
  for (const [scenario, attempts, smoke] of [
    ["timeout", 3, "skipped"],
    ["smoke-failure", 1, "failed"],
  ] as const)
    expect(rehearsePromotion({ ...plan, scenario })).toEqual({
      kind: "restored",
      destination: "pages",
      attempts,
      smoke,
      failed: next.sha256,
      active: prior.sha256,
      recovery: "passed",
      action: "restore-site",
    });
});

test("approval is independent of both envelopes, destination, safety review and cost", () => {
  const plan = request(
    candidate("demo-v0.3.2"),
    candidate("demo-v0.3.1"),
    "pages",
  );
  const { approval } = plan;
  const releases = {
    destination: "releases",
    sha256: approval.sha256,
    previousSha256: approval.previousSha256,
    security: "clear",
    compatibility: "verified",
  };
  expect(rehearsePromotion({ ...plan, approval: releases })).toEqual({
    kind: "blocked",
    reason: "wrong_destination",
  });
  for (const patch of [
    { approval: undefined },
    { approval: { ...approval, sha256: undefined } },
    { approval: { ...approval, compatibility: "unknown" } },
    { approval: { ...approval, security: "compromised" } },
    { approval: { ...approval, cost: "paid" } },
    { approval: { ...approval, cost: undefined } },
    { approval: { ...approval, previousSha256: "b".repeat(64) } },
    { approval: { ...approval, sha256: "c".repeat(64) } },
    { candidate: plan.previous },
    { previous: plan.candidate },
    { destination: "SENTINEL" },
    { scenario: "publish" },
    { approval: { ...approval, publish: true } },
  ])
    expect(rehearsePromotion({ ...plan, ...patch })).toMatchObject({
      kind: "blocked",
    });
  const policy = join(cwd, "tools/ci/doctor.json");
  const originalPolicy = readFileSync(policy);
  try {
    writeFileSync(
      policy,
      JSON.stringify({
        version: 1,
        thresholds,
        reviews: { sbom: { decision: "open", opened: "2020-01-01" } },
      }),
    );
    expect(rehearsePromotion(plan)).toEqual({
      kind: "blocked",
      reason: "overdue_review",
    });
  } finally {
    writeFileSync(policy, originalPolicy);
  }
  git("commit", "--allow-empty", "-qm", "stale");
  expect(rehearsePromotion(plan)).toEqual({
    kind: "blocked",
    reason: "stale_evidence",
  });
});

test("the public CLI reports recovery as a failed promotion and rejects absent or ambiguous approvals without leaking inputs", () => {
  const prior = candidate("demo-v0.4.0");
  const next = candidate("demo-v0.4.1");
  const plan = request(next, prior, "pages");
  const clock = join(root, "clock.ts");
  writeFileSync(clock, "Date.now=()=>" + Date.parse(today));
  const run = (approval: string, scenario = "healthy", ...args: string[]) => {
    const env = {
      PATH: "/usr/bin:/bin",
      HOME: root,
      TMPDIR: root,
      MELIAN_DESTINATION: "pages",
      MELIAN_APPROVAL: approval,
      MELIAN_CANDIDATE: next.bytes,
      MELIAN_PREVIOUS: prior.bytes,
      MELIAN_SCENARIO: scenario,
    };
    const child = Bun.spawnSync(
      [
        process.execPath,
        "--no-install",
        "--no-env-file",
        "--preload",
        clock,
        join(import.meta.dir, "promotion.ts"),
        ...args,
      ],
      {
        cwd,
        env,
      },
    );
    expect(child.stderr.toString()).toBe("");
    const output: unknown = JSON.parse(child.stdout.toString());
    expect(output).toEqual(promotionCommand(env, args));
    return { code: child.exitCode, output };
  };
  const clean = git("status", "--porcelain");
  const approved = JSON.stringify(plan.approval);
  expect(run(approved)).toMatchObject({
    code: 0,
    output: { kind: "promoted", active: next.sha256 },
  });
  expect(run(approved, "smoke-failure")).toMatchObject({
    code: 1,
    output: { kind: "restored", active: prior.sha256 },
  });
  const rejected = {
    code: 1,
    output: { kind: "blocked", reason: "invalid_request" },
  };
  for (const invalid of [
    "",
    "SENTINEL",
    '{"security":"compromised",' + approved.slice(1),
  ])
    expect(run(invalid)).toEqual(rejected);
  expect(run(approved, "healthy", "--publish")).toEqual(rejected);
  expect(git("status", "--porcelain")).toBe(clean);
  expect(git("tag")).toBe("");
});

test("the reusable rehearsal is restricted to trusted callers and serializes each destination without publication rights", () => {
  const raw = readFileSync(
    join(original, ".github/workflows/promotion.yml"),
    "utf8",
  );
  const actual: unknown = Bun.YAML.parse(raw);
  const required = { type: "string", required: true };
  const checkout: unknown = expect.stringMatching(
    /^actions\/checkout@[a-f0-9]{40}$/,
  );
  const steps = z
    .object({
      jobs: z.object({ rehearse: z.object({ steps: z.array(z.unknown()) }) }),
    })
    .parse(actual).jobs.rehearse.steps;
  const guard = z.strictObject({ run: z.string() }).parse(steps[0]).run;
  expect(guard).not.toContain("${{");
  expect(actual).toEqual({
    name: "Rehearse promotion",
    on: {
      workflow_call: {
        inputs: {
          destination: required,
          approval: required,
          candidate: required,
          previous: required,
          scenario: { type: "string", default: "healthy" },
        },
      },
    },
    permissions: { contents: "read" },
    jobs: {
      rehearse: {
        if: "github.repository == 'Antazx/melian' && github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'",
        concurrency: {
          group:
            "melian-rehearsal-${{ inputs.destination == 'pages' && 'pages' || inputs.destination == 'releases' && 'releases' || 'invalid' }}",
          "cancel-in-progress": false,
        },
        "runs-on": "macos-15",
        "timeout-minutes": 15,
        steps: [
          { run: guard },
          {
            uses: checkout,
            with: { ref: "${{ github.sha }}", "persist-credentials": false },
          },
          {
            run: '/usr/bin/env -i HOME="$RUNNER_TEMP" PATH=/usr/bin:/bin /bin/sh ./bootstrap.sh',
          },
          {
            env: {
              MELIAN_DESTINATION: "${{ inputs.destination }}",
              MELIAN_APPROVAL: "${{ inputs.approval }}",
              MELIAN_CANDIDATE: "${{ inputs.candidate }}",
              MELIAN_PREVIOUS: "${{ inputs.previous }}",
              MELIAN_SCENARIO: "${{ inputs.scenario }}",
            },
            run: "/bin/sh ./tools/ci/rehearse-promotion.sh",
          },
        ],
      },
    },
  });
  for (const [ref, event, allowed] of [
    ["refs/heads/main", "workflow_dispatch", true],
    ["refs/heads/Main", "workflow_dispatch", false],
    ["refs/heads/main", "pull_request", false],
  ] as const) {
    const run = Bun.spawnSync(["/bin/bash", "-e", "-c", guard], {
      env: { PATH: "/usr/bin:/bin", GITHUB_REF: ref, GITHUB_EVENT_NAME: event },
    });
    expect(run.success).toBe(allowed);
  }
  expect(raw).not.toContain("secrets.");

  const script = readFileSync(
    join(original, "tools/ci/rehearse-promotion.sh"),
    "utf8",
  );
  expect(Bun.spawnSync(["/bin/sh", "-n", "-c", script]).success).toBe(true);
  expect(script).toContain(
    '(deny network*)(deny file-write*)(allow file-write* (subpath (param "ROOT")) (literal "/dev/null"))',
  );
  expect(script).toContain("/usr/bin/env -i");
  expect(script).toContain("/usr/bin/sandbox-exec");
  expect(script).toContain(
    "exec ./node_modules/@oven/bun-darwin-aarch64/bin/bun --no-install --no-env-file ./tools/ci/promotion.ts",
  );
});
