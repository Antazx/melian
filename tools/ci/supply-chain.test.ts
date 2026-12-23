import { z } from "zod";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const now = "2026-01-02T12:00:00.000Z";
const cli = join(import.meta.dir, "supply-chain.ts");
const npm = { ecosystem: "npm", name: "@example/a", version: "1.2.3" };
let cwd: string;
let revision: string;

function git(...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], {
    cwd,
    env: { HOME: cwd, PATH: process.env["PATH"] },
  });
  if (!result.success) throw new Error("fixture git failed");
  return result.stdout.toString().trim();
}

function file(path: string, value: string): void {
  mkdirSync(join(cwd, dirname(path)), { recursive: true });
  writeFileSync(join(cwd, path), value);
}

function commit(): string {
  git("add", ".");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.example",
    "commit",
    "-qm",
    "Synthetic",
  );
  return git("rev-parse", "HEAD");
}

function run(args: string[], input = "", directory = cwd) {
  const result = Bun.spawnSync(
    [
      process.execPath,
      "--no-install",
      "--preload",
      join(cwd, ".git/test-clock.ts"),
      cli,
      ...args,
    ],
    {
      cwd: directory,
      env: { HOME: cwd, PATH: process.env["PATH"], BUN_JSC_useJIT: "0" },
      stdin: Buffer.from(input),
    },
  );
  return {
    code: result.exitCode,
    output: result.stdout.toString().trim(),
    errors: result.stderr.toString(),
  };
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "melian-advisories-"));
  git("init", "-q");
  file(".git/test-clock.ts", `Date.now = () => Date.parse("${now}");`);
  file(
    "package-lock.json",
    JSON.stringify({
      lockfileVersion: 3,
      packages: { "": {}, "node_modules/@example/a": { version: npm.version } },
    }),
  );
  revision = commit();
});
afterEach(() => rmSync(cwd, { recursive: true }));

test("inventories the requested Git revision, never a later change in the checkout", () => {
  file("package-lock.json", "SENTINEL");
  const actual = run(["inventory", revision]);
  expect(actual.code).toBe(0);
  const { inventorySha256, ...summary } = z
    .looseObject({ inventorySha256: z.string() })
    .parse(JSON.parse(actual.output));
  expect(inventorySha256).toMatch(/^[a-f0-9]{64}$/);
  expect(summary).toEqual({ revision, subjects: [npm] });
});

const action = {
  ecosystem: "github-actions",
  name: "example/demo",
  version: "a".repeat(40),
};
test("includes scoped transitive packages, aliases and pinned workflow actions once", () => {
  file(
    "tools/loop/package-lock.json",
    JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": {},
        "node_modules/b/node_modules/@example/a": { version: npm.version },
        "node_modules/renamed": { name: "other", version: "2.0.0" },
      },
    }),
  );
  file(
    ".github/workflows/test.yml",
    "jobs: {test: {steps: [{uses: 'example/demo@" + action.version + "'}]}}",
  );
  const actual = run(["inventory", commit()]);
  expect(actual.code).toBe(0);
  expect(JSON.parse(actual.output)).toMatchObject({
    subjects: [
      action,
      npm,
      { ecosystem: "npm", name: "other", version: "2.0.0" },
    ],
  });
});

test.each([
  [
    ".github/workflows/test.yml",
    "jobs: {bad: {uses: 'example/demo/.github/workflows/a.yml@main'}}",
  ],
  [
    "local/action.yaml",
    "runs:\n  using: composite\n  steps:\n    - 'uses': example/demo@1234567",
  ],
  [
    ".github/workflows/other.yaml",
    "jobs: {job: {steps: [{USES: 'example/demo@v1'}]}}",
  ],
])(
  "rejects mutable references before looking for external evidence in %s",
  (path, yaml) => {
    file(path, yaml);
    const result = run(["check", commit()]);
    expect(result).toEqual({
      code: 1,
      output: "blocked:action-reference",
      errors: "",
    });
  },
);

function evidence(severity?: string) {
  const inventory = z
    .object({ inventorySha256: z.string() })
    .parse(JSON.parse(run(["inventory", revision]).output));
  const timestamp = now;
  const advisories = severity ? [{ id: "GHSA-2345-6789-cfgh", severity }] : [];
  return {
    version: 1,
    revision,
    inventorySha256: inventory.inventorySha256,
    checkedAt: timestamp,
    databaseUpdatedAt: timestamp,
    results: [{ ...npm, advisories }],
  };
}

function check(report: unknown, exceptions: unknown[] = [], digest?: string) {
  file("policy.json", JSON.stringify({ version: 1, exceptions }));
  const input = JSON.stringify(report);
  return run(
    [
      "check",
      revision,
      digest ?? Bun.SHA256.hash(input, "hex"),
      join(cwd, "policy.json"),
    ],
    input,
  );
}

test("permits current complete low-severity evidence and reports the finding", () => {
  expect(check(evidence("low"))).toEqual({
    code: 0,
    output: "pass findings=1 waived=0",
    errors: "",
  });
});

test.each(["high", "critical"])("blocks applicable %s findings", (severity) => {
  expect(check(evidence(severity))).toEqual({
    code: 1,
    output: "blocked:advisory findings=1 waived=0",
    errors: "",
  });
});

function waiver() {
  return {
    ...npm,
    id: "GHSA-2345-6789-cfgh",
    reason: "The affected optional parser is disabled.",
    expiresAt: "2026-01-02T13:00:00.000Z",
  };
}

test("permits only the justified exact advisory and version while its waiver is current", () => {
  const report = evidence("high");
  expect(check(report, [waiver()])).toEqual({
    code: 0,
    output: "pass findings=1 waived=1",
    errors: "",
  });
  expect(check(report, [{ ...waiver(), version: "1.2.4" }]).code).toBe(1);
  expect(check(report, [{ ...waiver(), id: "GHSA-9999-9999-9999" }]).code).toBe(
    1,
  );
});

test("expired, malformed or unjustified waivers cannot clear the gate", () => {
  const report = evidence("critical");
  for (const changes of [
    { expiresAt: "2001-02-03T00:00:00Z" },
    { expiresAt: "2033-02-30T00:00:00Z" },
    { reason: "  " },
    { extra: "SENTINEL" },
  ]) {
    expect(check(report, [{ ...waiver(), ...changes }])).toEqual({
      code: 2,
      output: "unavailable:invalid-input",
      errors: "",
    });
  }
});

test("missing, stale, future, incomplete or untrusted evidence is unavailable even offline", () => {
  const current = evidence();
  const unavailable = {
    code: 2,
    output: "unavailable:invalid-input",
    errors: "",
  };
  expect(run(["check", revision])).toEqual(unavailable);
  expect(check(current, [], "0".repeat(64))).toEqual(unavailable);
  for (const changes of [
    { checkedAt: "2001-02-03T00:00:00Z" },
    { databaseUpdatedAt: "2026-01-01T11:00:00.000Z" },
    { checkedAt: "2026-01-02T13:00:00.000Z" },
    { revision: "0".repeat(40) },
    { inventorySha256: "0".repeat(64) },
    { results: [] },
    { results: [...current.results, ...current.results] },
    { results: [{ ...npm, version: "2.0.0", advisories: [] }] },
    { version: 2 },
    { untrusted: "SENTINEL" },
    {
      results: [
        {
          ...npm,
          advisories: [{ id: "GHSA-2345-6789-cfgh", severity: "unknown" }],
        },
      ],
    },
  ])
    expect(check({ ...current, ...changes })).toEqual(unavailable);
});

test("rejects new npm manifests without lockfiles and invalid package coordinates", () => {
  file("tools/other/package.json", "{}");
  expect(run(["inventory", commit()]).code).toBe(2);
  file(
    "tools/other/package-lock.json",
    JSON.stringify({
      lockfileVersion: 3,
      packages: { "": {}, "node_modules/a": { version: "*" } },
    }),
  );
  expect(run(["inventory", commit()]).code).toBe(2);
});

test("weekly Dependabot groups cover both npm roots and workflows without delaying security", async () => {
  const config: unknown = Bun.YAML.parse(
    await Bun.file(
      join(import.meta.dir, "../../.github/dependabot.yml"),
    ).text(),
  );
  const common = {
    schedule: { interval: "weekly" },
    groups: { routine: { "applies-to": "version-updates", patterns: ["*"] } },
  };
  expect(config).toEqual({
    version: 2,
    updates: [
      {
        "package-ecosystem": "npm",
        directories: ["/", "/tools/loop"],
        ...common,
      },
      { "package-ecosystem": "github-actions", directory: "/", ...common },
    ],
  });
});

test("a nested working directory cannot narrow a scan to one lockfile", () => {
  file(
    "tools/loop/package-lock.json",
    JSON.stringify({
      lockfileVersion: 3,
      packages: { "": {}, "node_modules/other": { version: "1.2.3" } },
    }),
  );
  revision = commit();
  const root = run(["inventory", revision]);
  expect(root.code).toBe(0);
  expect(run(["inventory", revision], "", join(cwd, "tools/loop"))).toEqual(
    root,
  );
});

test("npm shrinkwrap cannot override the scanned lockfile", () => {
  file(
    "tools/loop/package-lock.json",
    '{"lockfileVersion":3,"packages":{"":{}}}',
  );
  file(
    "tools/loop/npm-shrinkwrap.json",
    '{"lockfileVersion":3,"packages":{"":{}}}',
  );
  expect(run(["inventory", commit()]).code).toBe(2);
});

test("a subject cannot have duplicate or contradictory GHSA results", () => {
  const report = evidence("low");
  for (const severity of ["low", "critical"]) {
    const id = "GHSA-2345-6789-cfgh";
    const results = [
      {
        ...npm,
        advisories: [
          { id, severity: "low" },
          { id, severity },
        ],
      },
    ];
    expect(check({ ...report, results }).code).toBe(2);
  }
});

test("the 24-hour evidence limit and the waiver deadline are exclusive", () => {
  const report = evidence("critical");
  const valid = { ...waiver(), expiresAt: "2026-01-02T12:00:00.001Z" };
  expect(
    check({ ...report, databaseUpdatedAt: "2026-01-01T12:00:00.001Z" }, [valid])
      .code,
  ).toBe(0);
  expect(
    check({ ...report, databaseUpdatedAt: "2026-01-01T12:00:00.000Z" }, [valid])
      .code,
  ).toBe(2);
  expect(check(report, [{ ...valid, expiresAt: now }]).code).toBe(2);
});

test("rejects Docker action metadata even when the image is outside a uses field", () => {
  file(
    "tools/local/action.yml",
    "runs: {using: docker, image: 'docker://alpine:latest'}",
  );
  expect(run(["inventory", commit()])).toEqual({
    code: 1,
    output: "blocked:action-reference",
    errors: "",
  });
});

test("uses in user data is inert, while mixed-case workflow and composite references are scanned", () => {
  file(
    ".github/workflows/job.yml",
    `env: {USES: '2'}
Jobs:
  uses:
    Steps:
      - run: echo ok
        env: {uses: '1'}
      - UsEs: ./local
        with: {Uses: '3'}
  deploy:
    Uses: EXAMPLE/DEMO/.github/workflows/publish.yml@${action.version.toUpperCase()}`,
  );
  file(
    "local/action.yml",
    `inputs: {uses: {description: inert}}
Runs:
  Using: composite
  Steps:
    - Uses: EXAMPLE/OTHER@${action.version}`,
  );
  file("js/action.yaml", "runs: {using: node20, main: main.js}");
  const result = run(["inventory", commit()]);
  expect(result.code).toBe(0);
  expect(JSON.parse(result.output)).toMatchObject({
    subjects: [action, { ...action, name: "example/other" }, npm],
  });
});

test.each([
  "jobs: false",
  "jobs: {}",
  "jobs: {job: {steps: []}}",
  "jobs: {job: {steps: [{}]}}",
  "jobs: {job: {steps: [{run: echo, uses: ./local}]}}",
  "jobs: {job: {steps: [{uses: ./local, USES: ./other}]}}",
  "jobs: {job: {uses: ./local, steps: [{run: echo}]}}",
])("rejects ambiguous or incomplete workflows including %s", (source) => {
  file(".github/workflows/test.yml", source);
  expect(run(["inventory", commit()]).code).toBe(2);
});

test.each([
  "runs: false",
  "runs: {using: composite}",
  "runs: {using: unknown}",
  "runs: {using: node20}",
  "runs: {using: node20, main: main.js, steps: [{uses: ./local}]}",
])(
  "rejects malformed or unsupported action metadata including %s",
  (source) => {
    file("local/action.yml", source);
    expect(run(["inventory", commit()]).code).toBe(2);
  },
);

for (const name of [
  "NPM-SHRINKWRAP.JSON",
  "Package.json",
  "Package-Lock.json",
]) {
  test(
    "rejects ambiguous npm filenames on case-insensitive volumes: " + name,
    () => {
      file("tools/loop/" + name, '{"lockfileVersion":3,"packages":{"":{}}}');
      expect(run(["inventory", commit()]).code).toBe(2);
    },
  );
}
