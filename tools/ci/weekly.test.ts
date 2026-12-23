import { afterEach, expect, test } from "bun:test";
import config from "./doctor.json";
import {
  copyFileSync,
  existsSync,
  readFileSync,
  renameSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { combine, readHolds } from "./weekly-history";

const previewSchema = z.object({
  impact: z.object({ reason: z.string() }),
  obligations: z.array(z.object({ job: z.string(), required: z.boolean() })),
});

const scheduled = {
  id: 123,
  run_number: 7,
  run_attempt: 1,
  event: "schedule",
  head_branch: "main",
  path: ".github/workflows/weekly.yml",
  status: "completed",
  conclusion: "failure",
  created_at: new Date().toISOString(),
};
const artifact = {
  name: "weekly-123-1-documentation",
  expired: false,
  workflow_run: { id: 123 },
};

function recordHistory(root: string, previous: unknown, source: unknown) {
  writeFileSync(join(root, "run.json"), JSON.stringify(previous));
  writeFileSync(
    join(root, "artifacts.json"),
    JSON.stringify({ total_count: 1, artifacts: [source] }),
  );
}

const fixtures: string[] = [];
afterEach(() => {
  for (const root of fixtures.splice(0)) rmSync(root, { recursive: true });
});

function project() {
  const root = mkdtempSync(join(tmpdir(), "melian-weekly-"));
  fixtures.push(root);
  const cwd = join(root, "candidate");
  mkdirSync(cwd);
  const run = (...args: string[]) =>
    Bun.spawnSync(args, {
      cwd,
      env: { HOME: root, TMPDIR: root, PATH: "/usr/bin:/bin" },
    });
  function git(...args: string[]) {
    const result = run(
      "git",
      "-c",
      "user.name=CI",
      "-c",
      "user.email=ci@melian.example",
      ...args,
    );
    expect(result.exitCode).toBe(0);
    return result.stdout.toString().trim();
  }
  const check = (name: string, base: string) =>
    run(
      process.execPath,
      "--no-install",
      "--no-env-file",
      "run",
      name,
      "--base",
      base,
    );
  git("init", "-q");
  symlinkSync(resolve("node_modules"), join(cwd, "node_modules"));
  mkdirSync(join(cwd, "tools"));
  mkdirSync(join(cwd, "tools/ci"));
  mkdirSync(join(cwd, "tools/loop"));
  for (const name of [
    "tools/loop/imports.ts",
    "tools/loop/delivery.ts",
    ...new Bun.Glob("tools/ci/*.ts").scanSync("."),
  ]) {
    if (!name.endsWith(".test.ts")) copyFileSync(name, join(cwd, name));
  }
  writeFileSync(
    join(cwd, "tools/ci/doctor.json"),
    JSON.stringify({ version: 1, thresholds: config.thresholds, reviews: {} }),
  );
  writeFileSync(
    join(cwd, "tools/ci/commands.ts"),
    `
      export const fullCommands=[["docs","./tools/ci/docs.ts"],["lint","./tools/ci/lint.ts"]];
      export const execution={};
      export function commandDirectory(){return ".";}
    `,
  );
  writeFileSync(
    join(cwd, "tools/ci/lint.ts"),
    'if ((await Bun.file("README.md").text()).includes("PRIVATE-SENTINEL")) process.exitCode=1;',
  );
  writeFileSync(
    join(cwd, "tools/ci/docs.ts"),
    `
      const manifest=await Bun.file(process.env.MELIAN_MANIFEST).json();
      if(manifest.impact && (await Bun.file("README.md").text()).includes("Flaky")) process.exitCode=1;
    `,
  );
  copyFileSync("package-lock.json", join(cwd, "package-lock.json"));
  mkdirSync(join(cwd, ".melian-tools"));
  const scanner = join(cwd, ".melian-tools/gitleaks");
  writeFileSync(scanner, '#!/bin/sh\ntest "$1" = git || exit 1\n', {
    mode: 0o700,
  });
  copyFileSync("package.json", join(cwd, "package.json"));
  writeFileSync(
    join(cwd, ".gitignore"),
    "node_modules\n.melian-tools/\ntools/loop/\n",
  );
  writeFileSync(join(cwd, "README.md"), "# Base\n");
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  writeFileSync(join(cwd, "README.md"), "# Working\n");
  git("commit", "-qam", "working");
  const hostedAudit = (checked: string, prior = "none") =>
    Bun.spawnSync(
      [
        process.execPath,
        "--no-install",
        "--no-env-file",
        "run",
        "ci:weekly",
        "--base",
        base,
      ],
      {
        cwd,
        env: {
          HOME: root,
          TMPDIR: root,
          PATH: "/usr/bin:/bin",
          GITHUB_ACTIONS: "true",
          MELIAN_INTEGRITY_SHA: checked,
          MELIAN_PREVIOUS_HOLDS: prior,
        },
      },
    );
  function setDoctor(script?: string) {
    const file = join(cwd, "package.json");
    const manifest = z
      .object({ scripts: z.record(z.string(), z.string()) })
      .parse(JSON.parse(readFileSync(file, "utf8")));
    if (script === undefined) delete manifest.scripts["ci:doctor"];
    else manifest.scripts["ci:doctor"] = script;
    writeFileSync(file, JSON.stringify(manifest));
    git("add", "package.json", "tools/ci");
    git("commit", "-qm", "change diagnosis");
  }
  return { root, cwd, base, git, scanner, check, hostedAudit, setDoctor };
}

test("hosted integrity applies only to the audited revision", () => {
  const { hostedAudit, git, base } = project();
  const passed = hostedAudit(git("rev-parse", "HEAD"));
  expect(passed.exitCode).toBe(0);
  expect(JSON.parse(passed.stdout.toString())).toMatchObject({
    doctor: "below",
    affected: "passed",
    full: "passed",
    selectorMiss: false,
    security: {
      source: "provider",
      inventory: "passed",
      secrets: "passed",
      advisories: "unavailable",
    },
    hold: "none",
  });
  const stale = hostedAudit(base);
  expect(stale.exitCode).toBe(1);
  expect(JSON.parse(stale.stdout.toString())).toMatchObject({
    security: {
      source: "provider",
      secrets: "unavailable",
      inventory: "unavailable",
    },
    hold: "none",
  });
}, 30000);

test("recovery publishes a hold that current and older readers both enforce", () => {
  const { root, base, git, hostedAudit } = project();
  const recovery = readHolds(root, 7, 6);
  for (const [checked, conclusion, expected] of [
    [base, "failure", "all"],
    [git("rev-parse", "HEAD"), "success", "none"],
  ] as const) {
    const result = hostedAudit(checked, recovery);
    expect(result.exitCode).toBe(conclusion === "success" ? 0 : 1);
    const { hold } = z
      .object({ hold: z.string(), selectorMiss: z.literal(false) })
      .parse(JSON.parse(result.stdout.toString()));
    recordHistory(
      root,
      { ...scheduled, conclusion },
      {
        ...artifact,
        name: "weekly-123-1-" + hold,
      },
    );
    for (const reviewedThrough of [0, 6]) {
      expect(readHolds(root, 0, reviewedThrough)).toBe(expected);
      expect(readHolds(root, 8, reviewedThrough)).toBe(expected);
    }
    expect(hold).toBe(expected);
  }
}, 30000);

test("local audit reports a flaky check and rejects a substituted scanner before execution", () => {
  const { scanner, cwd, git, check, base } = project();
  writeFileSync(
    scanner,
    "#!/bin/sh\ntouch .melian-tools/executed\necho PRIVATE-SENTINEL >&2\nexit 1\n",
  );
  writeFileSync(join(cwd, "README.md"), "# Flaky\n");
  git("commit", "-qam", "flaky");
  const blocked = check("ci:weekly", base);
  expect(existsSync(join(cwd, ".melian-tools/executed"))).toBe(false);
  expect(blocked.exitCode).toBe(1);
  expect(JSON.parse(blocked.stdout.toString())).toMatchObject({
    security: {
      source: "local",
      secrets: "unavailable",
      inventory: "passed",
    },
    flaky: ["docs"],
    unstable: ["docs"],
    selectorMiss: false,
    hold: "none",
  });
  expect(blocked.stdout.toString() + blocked.stderr.toString()).not.toContain(
    "PRIVATE-SENTINEL",
  );
}, 15000);

test("a docs-only selection misses a broken required check and stays suspended across processes", () => {
  const { cwd, git, scanner, check, base } = project();
  writeFileSync(join(cwd, "README.md"), "# PRIVATE-SENTINEL\n");
  git("commit", "-qam", "docs");
  const preview = () =>
    previewSchema.parse(
      JSON.parse(check("check:impact", base).stdout.toString()),
    );
  expect(
    preview()
      .obligations.filter((row) => row.required)
      .map((row) => row.job),
  ).toEqual(["docs"]);
  renameSync(scanner, scanner + ".offline");
  const audit = check("ci:weekly", base);
  expect(audit.exitCode).toBe(1);
  const report: unknown = JSON.parse(audit.stdout.toString());
  expect(report).toMatchObject({
    doctor: "triggered",
    openings: ["selectorMiss"],
    reviews: { selectorMiss: "warning" },
    security: { secrets: "unavailable" },
    selectorMiss: true,
    hold: "documentation",
    scope: "documentation",
    affected: "passed",
    full: "failed",
    missed: ["lint"],
  });
  expect(audit.stdout.toString() + audit.stderr.toString()).not.toContain(
    "PRIVATE-SENTINEL",
  );
  expect(
    preview().obligations.find((row) => row.job === "lint")?.required,
  ).toBe(true);
  expect(check("check:affected", base).stdout.toString()).toContain(
    "ci-gate failed",
  );
  writeFileSync(join(cwd, "README.md"), "# Updated\n");
  expect(preview().impact.reason).toBe("audit-hold");
  expect(check("ci:weekly", base).exitCode).toBe(2);
  git("commit", "-qam", "clean");
  const repeated = check("ci:weekly", base);
  expect(repeated.exitCode).toBe(1);
  expect(JSON.parse(repeated.stdout.toString())).toMatchObject({
    hold: "documentation",
    scope: "audit-hold",
    full: "passed",
  });
  expect(preview().impact.reason).toBe("audit-hold");
}, 45000);

test.each(["missing", "empty"])(
  "the audit rejects a passing comparison when ci:doctor is %s",
  (state) => {
    const { setDoctor, git, hostedAudit } = project();
    setDoctor(state === "missing" ? undefined : "");
    const result = hostedAudit(git("rev-parse", "HEAD"));
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.stdout.toString())).toMatchObject({
      affected: "passed",
      full: "passed",
      doctor: "failed",
      hold: "none",
    });
  },
  15000,
);

test("an overdue review blocks release while an audit with a new opening still passes", () => {
  const { cwd, git, hostedAudit } = project();
  const file = join(cwd, "tools/ci/doctor.json");
  const policy = JSON.stringify({
    version: 1,
    thresholds: config.thresholds,
    reviews: { sharding: { opened: "2020-01-01", decision: "open" } },
  });
  writeFileSync(file, policy);
  mkdirSync(join(cwd, ".github/workflows"), { recursive: true });
  writeFileSync(join(cwd, ".github/workflows/pr.yml"), "on: pull_request\n");
  git("add", "tools/ci/doctor.json", ".github/workflows/pr.yml");
  git("commit", "-qm", "new review");
  const result = hostedAudit(git("rev-parse", "HEAD"));
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout.toString())).toMatchObject({
    doctor: "below",
    openings: ["mergeQueue"],
    reviews: { sharding: "overdue", mergeQueue: "warning" },
    releaseBlocked: true,
    selectorMiss: false,
    hold: "none",
  });
  expect(readFileSync(file, "utf8")).toBe(policy);
}, 15000);

test("malformed doctor output fails without exposing its contents", () => {
  const { cwd, git, hostedAudit, setDoctor } = project();
  writeFileSync(
    join(cwd, "tools/ci/invalid-doctor.ts"),
    'console.log(JSON.stringify({evidence:{selectorMiss:"below"},extra:"PRIVATE-SENTINEL"}))',
  );
  setDoctor(
    "./node_modules/@oven/bun-darwin-aarch64/bin/bun --no-install --no-env-file ./tools/ci/invalid-doctor.ts",
  );
  const invalid = hostedAudit(git("rev-parse", "HEAD"));
  expect(invalid.exitCode).toBe(1);
  expect(JSON.parse(invalid.stdout.toString())).toMatchObject({
    doctor: "failed",
  });
  expect(invalid.stdout.toString() + invalid.stderr.toString()).not.toContain(
    "PRIVATE-SENTINEL",
  );
}, 15000);

test("weekly reports reject unregistered doctor topics without printing them", () => {
  const { cwd, git, hostedAudit, setDoctor } = project();
  writeFileSync(
    join(cwd, "tools/ci/untrusted-doctor.ts"),
    `
      const command = [process.execPath, "--no-install", "--no-env-file", "tools/ci/doctor.ts", ...process.argv.slice(2)];
      const report = JSON.parse(Bun.spawnSync(command).stdout.toString());
      report.openings.push("privateSentinel");
      report.reviews.privateSentinel = { status: "warning", since: "2020-01-01" };
      console.log(JSON.stringify(report));
    `,
  );
  setDoctor(
    "./node_modules/@oven/bun-darwin-aarch64/bin/bun --no-install --no-env-file ./tools/ci/untrusted-doctor.ts",
  );
  const invalid = hostedAudit(git("rev-parse", "HEAD"));
  expect(invalid.exitCode).toBe(1);
  expect(JSON.parse(invalid.stdout.toString())).toMatchObject({
    doctor: "failed",
  });
  expect(invalid.stdout.toString() + invalid.stderr.toString()).not.toContain(
    "privateSentinel",
  );
}, 15000);

test("independent misses accumulate without releasing prior scopes", () => {
  const prior = combine("none", "loop");
  expect(combine(prior)).toBe("loop");
  const mixed = combine(prior, "documentation");
  expect(mixed).toBe("documentation-loop");
  expect(combine(mixed, "loop")).toBe(mixed);
  expect(combine(mixed, "functional")).toBe("all");
  expect(combine("all", "loop")).toBe("all");
  expect(() => combine("unknown")).toThrow();
});

test("hosted selection requires recent, consecutive schedule evidence and retains a failed scope", () => {
  const root = mkdtempSync(join(tmpdir(), "melian-weekly-history-"));
  try {
    const run = scheduled;
    let reviewedThrough = 0;
    const history = (
      number: number,
      previous: unknown = run,
      source: unknown = artifact,
    ) => {
      recordHistory(root, previous, source);
      return readHolds(root, number, reviewedThrough);
    };
    expect(history(1, null, null)).toBe("none");
    const child = Bun.spawnSync([
      process.execPath,
      "--no-install",
      "--no-env-file",
      "tools/ci/weekly-history.ts",
      root,
      "0",
    ]);
    expect(child.exitCode).toBe(0);
    expect(child.stdout.toString().trim()).toBe("all");
    expect(history(8)).toBe("documentation");
    expect(history(0)).toBe("documentation");
    for (const number of [0, 8]) {
      expect(
        history(number, run, { ...artifact, name: "weekly-123-1-none" }),
      ).toBe("none");
      expect(history(number, null, null)).toBe("all");
    }
    expect(history(8, { ...run, conclusion: "success" }, artifact)).toBe("all");
    expect(
      history(
        8,
        { ...run, conclusion: "success" },
        { ...artifact, name: "weekly-123-1-none" },
      ),
    ).toBe("none");
    for (const bad of [
      null,
      { ...run, extra: "unexpected" },
      { ...run, event: "pull_request" },
      { ...run, head_branch: "develop" },
      { ...run, run_number: 5 },
      { ...run, run_attempt: 2 },
      { ...run, created_at: "2001-01-01T00:00:00Z" },
    ])
      expect(history(8, bad)).toBe("all");
    for (const bad of [
      null,
      { ...artifact, expired: true },
      { ...artifact, extra: "unexpected" },
      { ...artifact, workflow_run: { id: 123, unexpected: true } },
      { ...artifact, name: "weekly-234-1-documentation" },
      { ...artifact, name: "weekly-123-1-../outside" },
    ])
      expect(history(8, run, bad)).toBe("all");
    reviewedThrough = 6;
    expect(history(7, { ...run, run_number: 6 }, artifact)).toBe("recovery");
    const clear = { ...artifact, name: "weekly-123-1-none" };
    for (const consumer of [0, 8]) {
      expect(history(consumer, run, clear)).toBe("all");
      expect(history(consumer, run, artifact)).toBe("all");
      expect(history(consumer, { ...run, conclusion: "success" }, clear)).toBe(
        "none",
      );
    }
    expect(history(9, { ...run, run_number: 8 }, clear)).toBe("none");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 15000);

test("weekly runs only on schedule with a credential-free checkout and retains failing comparisons", () => {
  const raw = readFileSync(".github/workflows/weekly.yml", "utf8");
  const workflow = z
    .object({
      on: z.strictObject({
        schedule: z.tuple([z.strictObject({ cron: z.literal("17 4 * * 1") })]),
      }),
      permissions: z.strictObject({}),
      jobs: z.strictObject({
        integrity: z.object({
          permissions: z.strictObject({ contents: z.literal("read") }),
          steps: z.array(
            z.object({
              uses: z.string().optional(),
              run: z.string().optional(),
              with: z.unknown().optional(),
            }),
          ),
        }),
        audit: z.object({
          needs: z.literal("integrity"),
          permissions: z.strictObject({
            actions: z.literal("read"),
            contents: z.literal("read"),
          }),
          "runs-on": z.literal("macos-15"),
          steps: z.array(
            z.object({
              uses: z.string().optional(),
              run: z.string().optional(),
              if: z.string().optional(),
              with: z.unknown().optional(),
            }),
          ),
        }),
      }),
    })
    .parse(Bun.YAML.parse(raw));
  const { steps } = workflow.jobs.audit;
  const integrity = workflow.jobs.integrity.steps;
  const script = integrity.map((row) => row.run).join("\n");
  expect(integrity[0]?.with).toMatchObject({
    "persist-credentials": false,
    "fetch-depth": 0,
  });
  expect(script).toContain(
    "git archive e67c8723afcde4cc8118f07ee9379ac22658f562",
  );
  expect(script).toContain('cd "$objects"');
  expect(script).toContain(
    '"$APPROVED/tools/ci/supply-chain.ts" inventory "$GITHUB_SHA"',
  );
  expect(script).toContain('--log-opts="$GITHUB_SHA"');
  expect(script).not.toContain("--all");
  const scan = script.slice(
    script.indexOf("errors=$("),
    script.indexOf("\nCHECK"),
  );
  expect(scan).toContain("--log-level=error");
  const approved = mkdtempSync(join(tmpdir(), "melian-scanner-"));
  try {
    mkdirSync(join(approved, ".melian-tools"));
    const scanner = join(approved, ".melian-tools/gitleaks");
    writeFileSync(
      scanner,
      '#!/bin/sh\ntest "$3" = --ignore-gitleaks-allow || exit 2\nif test "$BAD" = yes; then echo PRIVATE-SENTINEL >&2; fi\nexit 0\n',
      { mode: 0o700 },
    );
    for (const bad of ["no", "yes"]) {
      const result = Bun.spawnSync(["/bin/bash", "-euc", scan], {
        env: { APPROVED: approved, GITHUB_SHA: "a".repeat(40), BAD: bad },
      });
      expect(result.success).toBe(bad === "no");
      expect(result.stdout.toString() + result.stderr.toString()).not.toContain(
        "PRIVATE-SENTINEL",
      );
    }
  } finally {
    rmSync(approved, { recursive: true, force: true });
  }

  expect(raw).toContain("needs.integrity.outputs.checked");
  expect(raw).toContain("doctor, openings, reviews, releaseBlocked}");
  expect(raw).toContain("path: ${{ runner.temp }}/weekly.json");
  expect(raw).not.toContain("secrets.");
  expect(raw).toContain("ci:weekly --base");
  expect(raw).toContain("weekly-history.ts");
  expect(raw).toContain('MELIAN_PREVIOUS_HOLDS="$prior"');
  expect(raw).toContain(`hold=$(jq -er '.hold' "$report")`);
  expect(raw).toContain('echo "hold=$hold" >> "$GITHUB_OUTPUT"');
  expect(raw).toContain("git rev-parse HEAD");
  expect(
    steps.find((step) => step.uses?.startsWith("actions/checkout@"))?.with,
  ).toMatchObject({ "persist-credentials": false, "fetch-depth": 0 });
  expect(
    steps.find((step) => step.uses?.startsWith("actions/upload-artifact@")),
  ).toMatchObject({
    if: "always() && steps.audit.outputs.hold != ''",
    with: {
      name: "weekly-${{ github.run_id }}-${{ github.run_attempt }}-${{ steps.audit.outputs.hold }}",
      "retention-days": 30,
      "if-no-files-found": "error",
    },
  });
  for (const step of [...steps, ...integrity]) {
    if (step.uses)
      expect(step.uses).toMatch(
        /^actions\/(checkout|upload-artifact)@[a-f0-9]{40}$/,
      );
    if (step.run)
      expect(Bun.spawnSync(["/bin/bash", "-n", "-c", step.run]).success).toBe(
        true,
      );
  }
  const pr = readFileSync(".github/workflows/pr.yml", "utf8");
  expect(pr).toContain("weekly-history.ts");
  expect(pr).toContain("melian-audit-");
});
