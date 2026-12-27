import { afterEach, expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { affectedSchema, affectedPlan } from "./impact";
import { runValidation } from "./validation";
import { measurement } from "./metrics";
import { registry, evidenceFor, hasFilter } from "./manifest";
const { obligations: requiredJobs, localPlan } = registry(false);
const evidence = evidenceFor(localPlan);
const affectedManifest = affectedSchema(requiredJobs);
import { checkedShardCoverage } from "./shards-fixture";

const fixtures: string[] = [];
afterEach(() => {
  for (const dir of fixtures.splice(0)) rmSync(dir, { recursive: true });
});

function project(baseRef = "", fullCoverageBase?: string) {
  const cwd = mkdtempSync(join(tmpdir(), "melian-impact-"));
  fixtures.push(cwd);
  const file = (name: string) => join(cwd, name);
  function put(path: string, value: string) {
    mkdirSync(dirname(file(path)), { recursive: true });
    writeFileSync(file(path), value);
  }
  const options = {
    cwd,
    env: {
      GITHUB_BASE_REF: baseRef,
      MELIAN_COVERAGE_BASE: fullCoverageBase,
      HOME: file("tmp"),
      PATH: "/usr/bin:/bin",
      TMPDIR: file("tmp"),
    },
  };
  function run(...cmd: string[]) {
    return Bun.spawnSync(cmd, options);
  }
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
  function commit() {
    git("add", ".");
    git("commit", "-qm", "change");
    return git("rev-parse", "HEAD");
  }
  mkdirSync(file("tmp"));
  mkdirSync(file("tools/ci"), { recursive: true });
  mkdirSync(file("tools/loop"));
  for (const name of [
    "package.json",
    "tools/loop/imports.ts",
    "tools/loop/delivery.ts",
    ...new Bun.Glob("tools/ci/*.ts").scanSync("."),
  ]) {
    if (!name.endsWith(".test.ts")) copyFileSync(name, file(name));
  }
  mkdirSync(file("node_modules"));
  // The graph resolves TypeScript inside the fixture. Only the parser runs here.
  mkdirSync(file("node_modules/typescript/lib"), { recursive: true });
  for (const name of ["package.json", "lib/typescript.js"]) {
    const path = "node_modules/typescript/" + name;
    copyFileSync(path, file(path));
  }
  for (const name of ["@oven", "zod"])
    symlinkSync(resolve("node_modules", name), file("node_modules/" + name));
  put(".gitignore", "tmp/\nnode_modules\n");
  put("README.md", "# Synthetic\n");
  git("init", "-q");
  const base = commit();
  git("update-ref", "refs/remotes/origin/develop", base);
  function command(name: string, ...args: string[]) {
    return [process.execPath, "--no-install", "run", "check:" + name, ...args];
  }
  function check(name: string, ...args: string[]) {
    return run(...command(name, ...args));
  }
  async function previewRef(ref: string) {
    const proc = Bun.spawn(command("impact", "--base", ref), {
      ...options,
      stdout: "pipe",
      stderr: "ignore",
    });
    const [code, output] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
    ]);
    expect(code).toBe(0);
    return affectedManifest.parse(JSON.parse(output)).impact;
  }
  function preview(...args: string[]) {
    const result = check("impact", ...args);
    expect(result.exitCode).toBe(0);
    return affectedManifest.parse(JSON.parse(result.stdout.toString()));
  }
  return { file, put, git, commit, base, check, preview, previewRef, run };
}

function evidencePaths(output: string) {
  const dir = output.match(/^Evidence: (.+)$/m)?.[1];
  const receipt = output.match(/^Receipt: (.+)$/m)?.[1];
  if (!dir || !receipt) throw Error("missing affected evidence");
  return { dir, receipt };
}

test("documentation edits run only the announced docs job and record excluded jobs", () => {
  const { base, put, check, preview, run } = project();
  put("docs/usage.md", "# Usage\n");
  const { impact, obligations } = preview();
  expect(impact).toMatchObject({
    base: "origin/develop",
    mergeBase: base,
    files: ["docs/usage.md"],
    components: ["docs"],
  });
  expect(
    obligations.filter((item) => item.required).map((item) => item.job),
  ).toEqual(["docs"]);
  const result = check("affected");
  expect(result.stdout.toString()).toContain("ci-gate passed 0 tests");
  expect(result.exitCode).toBe(0);
  const { dir } = evidencePaths(result.stdout.toString());
  const raw = (job: string) => readFileSync(join(dir, job + ".json"), "utf8");
  expect(JSON.parse(raw("manifest"))).toMatchObject({ impact, obligations });
  const excluded = obligations.find((item) => item.job === "tests");
  expect(excluded).toMatchObject({
    safety: ["ci-forced-false-negative"],
    required: false,
    reason: "outside-scope",
  });
  const skipped = evidenceFor(obligations).parse(JSON.parse(raw("tests")));
  expect(skipped.safety).toBeUndefined();
  expect(skipped.coverage).toBeUndefined();
  expect(
    evidenceFor(obligations).safeParse({ ...skipped, safety: excluded?.safety })
      .success,
  ).toBe(false);
  for (const [job, outcome] of [
    ["docs", "passed"],
    ["tests", "not_affected"],
    ["local-filter", "intentionally_skipped"],
  ] as const)
    expect(evidenceFor(obligations).parse(JSON.parse(raw(job))).outcome).toBe(
      outcome,
    );
  const metrics = result.stdout.toString().match(/^Metrics: (.+)$/m)?.[1];
  if (!metrics) throw Error("missing affected metrics");
  const sample = measurement.parse(JSON.parse(readFileSync(metrics, "utf8")));
  expect(sample).toMatchObject({ mode: "affected", gate: "passed" });
  for (const job of sample.jobs) {
    if (job.job === "docs") expect(job.outcome).toBe("passed");
    else
      expect(job).toMatchObject({ queueMs: 0, cpuUs: null, peakBytes: null });
  }
  expect(sample.jobs.find((job) => job.job === "tests")).toMatchObject({
    outcome: "not_affected",
    reason: "outside-scope",
  });
  const report = run(
    process.execPath,
    "--no-install",
    "run",
    "ci:report",
    metrics,
    "json",
  );
  expect(report.exitCode).toBe(0);
  expect(report.stdout.toString()).not.toContain("docs/usage.md");
  expect(JSON.parse(report.stdout.toString())).toMatchObject({
    summary: {
      status: "passed",
      target: "affected",
      targetMs: 30000,
      executed: null,
    },
  });
  put("docs/usage.md", "# Usage\n[broken](missing.md)\n");
  const failure = check("affected");
  expect(failure.exitCode).toBe(1);
  expect(failure.stdout.toString()).toContain("ci-gate failed");
}, 15000);

test("affected validation only partitions selected suites and reports each running shard", () => {
  const { file, put, git, commit, check } = project();
  const commands = "tools/ci/commands.ts";
  put(
    commands,
    readFileSync(file(commands), "utf8") +
      "\nexecution.tests = { shards: 2 };\n",
  );
  git("update-ref", "refs/remotes/origin/develop", commit());
  put("docs/layer.md", "# Layer\n");
  const docs = check("affected");
  expect(docs.exitCode).toBe(0);
  const metrics = (output: string) =>
    measurement.parse(
      JSON.parse(
        readFileSync(evidencePaths(output).dir + ".metrics.json", "utf8"),
      ),
    );
  const excluded = metrics(docs.stdout.toString()).jobs.filter(
    (row) => row.job === "tests",
  );
  expect(excluded).toHaveLength(1);
  expect(excluded[0]).toMatchObject({
    outcome: "not_affected",
    durationMs: 0,
    queueMs: 0,
  });
  expect(excluded[0]?.shard).toBeUndefined();
  put("package-lock.json", "{}\n");
  const all = check("affected");
  expect(all.stdout.toString()).toContain("ci-gate infrastructure_failure");
  const selected = metrics(all.stdout.toString()).jobs.filter(
    (row) => row.job === "tests",
  );
  expect(selected.map((row) => row.shard).sort()).toEqual([1, 2]);
}, 15000);

test("the selected parent excludes earlier layers and follows a moving base", () => {
  const { put, git, commit, base, preview } = project();
  put("package-lock.json", "{}\n");
  const first = commit();
  git("branch", "stack", first);
  put("docs/second.md", "# Second\n");
  const second = commit();
  put("docs/third.md", "# Third\n");
  expect(preview().impact).toMatchObject({
    mergeBase: base,
    reason: "global-input",
  });
  const stacked = preview("--base", "stack");
  expect(stacked.candidate.coverageBase).toBe(first);
  expect(stacked.impact).toMatchObject({
    mergeBase: first,
    files: ["docs/second.md", "docs/third.md"],
    reason: "documentation",
  });
  git("update-ref", "refs/heads/stack", second, first);
  expect(preview("--base", "stack").impact).toMatchObject({
    mergeBase: second,
    files: ["docs/third.md"],
  });
}, 15000);

test("both ends of a rename, deletion, staged addition and untracked file survive Git quoting", () => {
  const { put, file, git, commit, preview } = project();
  put("docs/old.md", "# Old\n");
  put("docs/deleted.md", "# Remove\n");
  const parent = commit();
  git("mv", "docs/old.md", "docs/new name.md");
  rmSync(file("docs/deleted.md"));
  put("docs/staged.md", "# Staged\n");
  git("add", "docs/staged.md");
  put("docs/row\nbreak.md", "# Path\n");
  expect(preview("--base", parent).impact.files).toEqual([
    "docs/deleted.md",
    "docs/new name.md",
    "docs/old.md",
    "docs/row\nbreak.md",
    "docs/staged.md",
  ]);
});

test("unknown scope, missing or shallow history and global inputs always require every job", () => {
  const { put, base, preview } = project();
  function full(
    reason: "global-input" | "ambiguous" | "incomplete-history",
    ...args: string[]
  ) {
    const plan = preview(...args);
    expect(plan.impact.reason).toBe(reason);
    expect(
      plan.obligations.filter((item) => item.required).map((item) => item.job),
    ).toEqual([
      "format",
      "lint",
      "types",
      "knip",
      "docs",
      "architecture",
      "tests",
      "hooks-tests",
      "loop-format",
      "loop-types",
      "loop-tests",
    ]);
    return plan;
  }
  put("docs/a.md", "# A\n");
  const missing = full("incomplete-history", "--base", "missing");
  expect(missing.impact.files).toEqual(["docs/a.md"]);
  expect(missing.candidate.coverageBase).toBeNull();
  put("mystery.xyz", "synthetic");
  full("ambiguous");
  put("tools/ci/config.json", "{}");
  full("global-input");
  put(".git/shallow", base + "\n");
  full("incomplete-history");
}, 15000);

test("an isolated loop source runs its own suite and the architecture boundary", () => {
  const { put, preview } = project();
  put("tools/loop/status.ts", "export const status = 1;\n");
  const plan = preview();
  expect(plan.impact.components).toEqual(["tools/loop"]);
  expect(
    plan.obligations.filter((item) => item.required).map((item) => item.job),
  ).toEqual([
    "docs",
    "architecture",
    "loop-format",
    "loop-types",
    "loop-tests",
  ]);
});

test("functional changes follow cyclic imports, fixture and contract owners and require the safety suite", () => {
  const { put, commit, preview } = project();
  put("fixtures/mail/case.json", "{}\n");
  put("contracts/payment/schema.json", "{}\n");
  put(
    "src/rules/a.ts",
    'import "../policy/b"; import "../../contracts/payment/schema.json";\n',
  );
  put("src/policy/b.ts", 'export * from "../rules/a";\n');
  put("tests/policy/check.ts", 'import "../../fixtures/mail/case.json";\n');
  put(
    "src/billing/read.ts",
    'import type { Charge } from "../payment/types";\n',
  );
  put("src/payment/types.ts", "export type Charge = number;\n");
  put("src/other/main.ts", "export const isolated = true;\n");
  const parent = commit();
  put("fixtures/mail/case.json", '{"example":true}\n');
  const plan = preview("--base", parent);
  expect(plan.impact.components).toEqual([
    "billing",
    "mail",
    "payment",
    "policy",
    "rules",
  ]);
  expect(
    plan.obligations.filter((item) => item.required).map((item) => item.job),
  ).toEqual([
    "format",
    "lint",
    "types",
    "knip",
    "docs",
    "architecture",
    "tests",
    "hooks-tests",
  ]);
  expect(plan.obligations.find((item) => item.job === "tests")).toMatchObject({
    job: "tests",
    reason: "functional-safety",
    required: true,
  });
  put("src/policy/b.ts", "import(variable);\n");
  expect(preview("--base", parent).impact.reason).toBe("ambiguous");
});

test("deleting an obligation or touching a shared event cannot narrow validation", () => {
  const { file, put, commit, preview } = project();
  put("tests/adapter/retry.test.ts", "export {};\n");
  const parent = commit();
  rmSync(file("tests/adapter/retry.test.ts"));
  expect(preview("--base", parent).impact.reason).toBe("ambiguous");
  put("src/shared/events.ts", "export {};\n");
  expect(preview("--base", parent).impact.reason).toBe("global-input");
});

test("a local staged reversal cannot hide a committed global change from push checks", () => {
  const { put, git, commit, file, preview } = project();
  put("package-lock.json", "{}\n");
  commit();
  rmSync(file("package-lock.json"));
  git("add", "package-lock.json");
  put("docs/new.md", "# New\n");
  expect(preview().impact.reason).toBe("global-input");
});

test("functional selection executes a failing transversal safety test through the real runner", () => {
  const { put, check, commit } = project();
  for (const item of requiredJobs)
    if (item.suite === "root")
      for (const path of item.files)
        put(path, 'import {test} from "bun:test";test("fixture",()=>{});\n');
  put(
    "tests/safety/isolation.test.ts",
    'import {test} from "bun:test";test("isolation",()=>{throw Error("PRIVATE")});\n',
  );
  const base = commit();
  put("src/adapter/delivery.ts", "export const channel = 1;\n");
  const result = check("affected", "--base", base);
  expect(result.exitCode).toBe(1);
  const dir = result.stdout.toString().match(/^Evidence: (.+)$/m)?.[1];
  if (!dir) throw Error("missing evidence");
  const raw = readFileSync(join(dir, "tests.json"), "utf8");
  expect(evidence.parse(JSON.parse(raw))).toMatchObject({
    outcome: "failed",
    counts: { additional: { failed: 1 } },
  });
  expect(result.stdout.toString() + raw).not.toContain("PRIVATE");
}, 15000);

test("renaming a script to a document still selects its original global scope", () => {
  const { put, git, commit, preview } = project();
  put("tools/ci/task.ts", "export {};\n");
  const parent = commit();
  put("docs/more.md", "# More\n");
  git("mv", "tools/ci/task.ts", "docs/renamed.md");
  expect(preview("--base", parent).impact).toMatchObject({
    files: ["docs/more.md", "docs/renamed.md", "tools/ci/task.ts"],
    reason: "global-input",
  });
});

test("a diverged PR compares with the common ancestor and excludes base-only changes", () => {
  const { put, git, commit, base, preview } = project();
  put("docs/head.md", "# Head\n");
  commit();
  git("switch", "-qc", "parent", base);
  put("package-lock.json", "{}\n");
  const parent = commit();
  git("switch", "-q", "-");
  expect(preview("--base", "parent").impact).toMatchObject({
    baseHead: parent,
    mergeBase: base,
    files: ["docs/head.md"],
    reason: "documentation",
  });
});

test("the PR target is a remote-tracking ref and explicit base wins", () => {
  const { put, git, commit, base, preview } = project("feature/parent");
  put("package-lock.json", "{}\n");
  const parent = commit();
  git("update-ref", "refs/remotes/origin/feature/parent", parent);
  put("docs/layer.md", "# Layer\n");
  expect(preview().impact).toMatchObject({
    baseHead: parent,
    reason: "documentation",
  });
  expect(preview("--base", "origin/develop").impact).toMatchObject({
    baseHead: base,
    reason: "global-input",
  });
});

test("the architecture checker changes CI itself and requires all jobs", () => {
  const { put, preview } = project();
  put("tools/loop/boundaries.ts", "export {};\n");
  const plan = preview();
  expect(plan.impact.reason).toBe("global-input");
  expect(plan.obligations.find((job) => job.job === "tests")?.required).toBe(
    true,
  );
});

test("a full fallback still names all owners after an early deletion", () => {
  const { put, file, commit, preview } = project();
  put("src/adapter/a.ts", "export {};\n");
  put("src/rules/b.ts", "export {};\n");
  const parent = commit();
  rmSync(file("src/adapter/a.ts"));
  put("src/rules/b.ts", "export const x = 1;\n");
  expect(preview("--base", parent).impact).toMatchObject({
    components: ["adapter", "rules"],
    reason: "ambiguous",
  });
});

test("documentation imported as text is also a functional input", () => {
  const { put, commit, preview } = project();
  put(
    "src/adapter/message.ts",
    'import message from "../../README.md" with {type:"text"};\n',
  );
  const parent = commit();
  put("README.md", "# Changed\n");
  const plan = preview("--base", parent);
  expect(plan.impact).toMatchObject({
    components: ["adapter", "docs"],
    reason: "functional",
  });
  expect(plan.obligations.find((job) => job.job === "tests")?.required).toBe(
    true,
  );
});

test("computed require calls follow literal imports and fall back for dynamic paths", () => {
  const { put, commit, preview } = project();
  put("src/rules/a.ts", "export const x = 1;\n");
  put("src/adapter/b.ts", '(import.meta["require"])("../rules/a");\n');
  const parent = commit();
  put("src/rules/a.ts", "export const x = 2;\n");
  expect(preview("--base", parent).impact).toMatchObject({
    components: ["adapter", "rules"],
    reason: "functional",
  });
  put("src/adapter/b.ts", 'import.meta["require"](path);\n');
  expect(preview("--base", parent).impact.reason).toBe("ambiguous");
});

test("tags and abbreviated hashes cannot replace the requested branch or commit", async () => {
  const { put, git, commit, base, previewRef } = project();
  git("branch", "stack", base);
  put("package-lock.json", "{}\n");
  const head = commit();
  git("tag", "stack", head);
  git("tag", "refs/heads/stack", head);
  git("tag", "refs/remotes/origin/develop", head);
  put("docs/example.md", "# Example\n");
  // Pair read-only CLI calls to bound process load and startup latency.
  const valid = { baseHead: base, reason: "global-input" };
  const invalid = { baseHead: null, reason: "incomplete-history" };
  for (const [refs, expected] of [
    [["stack", "refs/heads/stack"], valid],
    [["origin/develop", "refs/remotes/origin/develop"], valid],
    [[base], valid],
    [[head.slice(0, 12), "refs/tags/stack"], invalid],
  ] as const) {
    const impacts = await Promise.all(refs.map(previewRef));
    for (const impact of impacts) expect(impact).toMatchObject(expected);
  }
}, 15000);

test("the manifest refuses contradictory history, files, components or obligations", () => {
  const { put, preview } = project();
  put("docs/read.md", "# Read\n");
  const plan = preview();
  for (const patch of [
    {
      baseHead: null,
      mergeBase: null,
      files: ["package-lock.json"],
      components: ["global"],
    },
    { baseHead: null },
    { mergeBase: null },
    { files: ["package-lock.json"] },
    { files: ["src/adapter/a.ts"] },
    { files: [] },
    { components: ["global"] },
    { components: ["adapter", "docs"] },
    { reason: "functional" },
  ])
    expect(
      affectedManifest.safeParse({
        ...plan,
        impact: { ...plan.impact, ...patch },
      }).success,
    ).toBe(false);
  expect(
    affectedManifest.safeParse({
      ...plan,
      candidate: { ...plan.candidate, coverageBase: null },
    }).success,
  ).toBe(false);
  expect(affectedManifest.safeParse({ ...plan, obligations: [] }).success).toBe(
    false,
  );
  const excluded = plan.obligations.find((job) => job.job === "tests");
  if (!excluded || excluded.required) throw Error();
  const shards = [excluded.files.slice(0, 1), excluded.files.slice(1)].map(
    (files, index) => ({
      ...excluded,
      files,
      shard: index + 1,
      artifact: "tests-" + (index + 1) + ".json",
    }),
  );
  plan.obligations.splice(plan.obligations.indexOf(excluded), 1, ...shards);
  expect(affectedManifest.safeParse(plan).success).toBe(false);
});

test("a base moved after the gate prevents publishing stale affected metrics", () => {
  const { put, git, commit, check, file } = project();
  // Move the branch after the real gate checks the original base.
  put(
    "tools/ci/gate.ts",
    readFileSync(file("tools/ci/gate.ts"), "utf8") +
      `
    if (!process.exitCode) {
      const moved = Bun.spawnSync(["/usr/bin/git", "update-ref", "refs/heads/stack", "HEAD"]);
      if (!moved.success) throw Error();
    }
  `,
  );
  git("branch", "stack", commit());
  put("docs/layer.md", "# Layer\n");
  const head = commit();
  const result = check("affected", "--base", "stack");
  const output = result.stdout.toString();
  expect(output).toContain("ci-gate passed");
  expect(git("rev-parse", "stack")).toBe(head);
  expect(result.exitCode).toBe(2);
  expect(output).not.toContain("Metrics:");
  expect(existsSync(evidencePaths(output).dir + ".metrics.json")).toBe(false);
}, 15000);

test("ci:gate rejects a base moved while waiting for readiness with unchanged HEAD and working files", () => {
  const { put, git, commit, check, run, base, file } = project();
  put("docs/layer.md", "# Layer\n");
  const head = commit();
  git("branch", "stack", base);
  const result = check("affected", "--base", "stack");
  const { dir, receipt } = evidencePaths(result.stdout.toString());
  const gate = () =>
    run(process.execPath, "--no-install", "run", "ci:gate", dir, receipt);
  expect(gate().exitCode).toBe(0);
  const control: unknown = JSON.parse(readFileSync(receipt, "utf8"));
  if (!control || typeof control !== "object") throw Error();
  writeFileSync(
    receipt,
    JSON.stringify({ ...control, startup: { timeoutMs: 1000 } }),
  );
  const plan = affectedManifest.parse(
    JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")),
  );
  // Move the ref on the very first wait, before publishing the run marker.
  put(
    "tmp/ready.ts",
    `
    import { writeFileSync } from "node:fs";
    Bun.sleep = async () => {
      const moved = Bun.spawnSync(["/usr/bin/git", "update-ref", "refs/heads/stack", "${head}", "${base}"]);
      if (!moved.success) throw Error();
      writeFileSync(${JSON.stringify(receipt + ".ready")}, JSON.stringify("${plan.run}"));
    };
  `,
  );
  const resultAfterWait = run(
    process.execPath,
    "--no-install",
    "--preload",
    file("tmp/ready.ts"),
    "./tools/ci/gate.ts",
    dir,
    receipt,
  );
  expect(git("rev-parse", "stack")).toBe(head);
  expect(resultAfterWait.exitCode).toBe(4);
  expect(gate().exitCode).toBe(4);
}, 15000);

test("ci:gate checks the actual diff and exclusion outcomes even with matching digests", () => {
  const { put, check, run } = project();
  put("docs/layer.md", "# Layer\n");
  const result = check("affected");
  const { dir, receipt } = evidencePaths(result.stdout.toString());
  const gate = () =>
    run(process.execPath, "--no-install", "run", "ci:gate", dir, receipt)
      .exitCode;
  const read = (name: string): unknown =>
    JSON.parse(readFileSync(join(dir, name), "utf8"));
  function save(path: string, value: unknown) {
    const bytes = JSON.stringify(value);
    writeFileSync(path, bytes);
    return Bun.SHA256.hash(bytes, "hex");
  }
  const plan = affectedManifest.parse(read("manifest.json"));
  const reports = evidenceFor(plan.obligations);
  const original = plan.obligations.map(({ artifact }) => ({
    artifact,
    record: reports.parse(read(artifact)),
  }));
  function rewrite(files: string[], replace?: string) {
    const digest = save(join(dir, "manifest.json"), {
      ...plan,
      impact: { ...plan.impact, files },
    });
    const jobs = original.map(({ artifact, record }) => {
      const value = { ...record, plan: digest };
      if (artifact === replace)
        Object.assign(
          value,
          record.outcome === "not_affected"
            ? { outcome: "intentionally_skipped", reason: "never-introduced" }
            : { outcome: "not_affected", reason: "outside-scope" },
        );
      return {
        artifact,
        outcome: value.outcome,
        sha256: save(join(dir, artifact), value),
      };
    });
    save(receipt, { version: 1, plan: digest, jobs });
    return gate();
  }
  expect(rewrite(plan.impact.files)).toBe(0);
  expect(rewrite(["docs/forged.md"])).toBe(4);
  for (const name of ["docs.json", "tests.json", "local-filter.json"])
    expect(rewrite(plan.impact.files, name)).toBe(4);
}, 15000);

test("affected checks and their gate replay reject the full runner's local cache", () => {
  const { put, check, run } = project();
  const cache = mkdtempSync(join(tmpdir(), "melian-affected-cache-"));
  fixtures.push(cache);
  put("docs/layer.md", "# Layer\n");
  expect(check("affected", "--local-cache", cache).exitCode).toBe(2);
  const result = check("affected");
  expect(result.exitCode).toBe(0);
  const { dir, receipt } = evidencePaths(result.stdout.toString());
  const replay = run(
    process.execPath,
    "--no-install",
    "run",
    "ci:gate",
    dir,
    receipt,
    "--local-cache",
    cache,
  );
  expect(replay.exitCode).toBe(4);
}, 15000);

test("holds cover every affected component even when another change takes precedence", () => {
  const first = project();
  const other = project();
  const root = process.cwd();
  try {
    process.chdir(first.file("."));
    first.put(".git/melian-audit-documentation", "");
    first.put("tools/loop/mission.ts", "export const work = 1;\n");
    expect(affectedPlan(first.base).impact.reason).toBe("loop");
    first.put("README.md", "# Edited\n");
    const plan = affectedPlan(first.base);
    expect(plan.impact.reason).toBe("audit-hold");
    expect(plan.obligations.find((row) => row.job === "lint")?.required).toBe(
      true,
    );
    first.put("src/alpha/index.ts", "export const x = 1;\n");
    expect(affectedPlan(first.base).impact.reason).toBe("audit-hold");
    process.chdir(other.file("."));
    other.put(".git/melian-audit-loop", "");
    other.put("src/alpha/index.ts", "export const x = 1;\n");
    expect(affectedPlan(other.base).impact.reason).toBe("functional");
    other.put("tools/loop/mission.ts", "export const work = 1;\n");
    expect(affectedPlan(other.base).impact.reason).toBe("audit-hold");
  } finally {
    process.chdir(root);
  }
}, 15000);

test("shared validation reconciles affected reports and rejects a substituted evidence directory", async () => {
  const { file, put, commit, base: initial } = project();
  if (hasFilter) put("src/filter/index.ts", "export {};");
  const base = hasFilter ? commit() : initial;
  const root = process.cwd();
  try {
    process.chdir(file("."));
    const validate = () =>
      runValidation({
        command: "check:affected",
        base,
        root: realpathSync(file("tmp")),
        hosted: true,
        verifyPlan(plan) {
          expect(plan.candidate.coverageBase).toBe(base);
        },
      });
    put("README.md", "# Edited\n");
    const result = await validate();
    expect(result.decision).toBe("passed");
    expect(result.plan.candidate.coverageBase).toBe(base);
    expect(result.jobs.find(({ item }) => item.job === "docs")).toMatchObject({
      sample: { outcome: "passed" },
      row: { outcome: "passed" },
    });
    put("README.md", "# Edited\n[broken](missing.md)\n");
    expect((await validate()).decision).toBe("failed");
    put(
      "package.json",
      JSON.stringify({
        scripts: { "check:affected": "echo Evidence: . && true" },
      }),
    );
    await rejects(validate());
  } finally {
    process.chdir(root);
  }
}, 15000);

test("affected coverage and gate replay use only the selected stack layer", () => {
  const { file, put, git, commit, check, run } = project(
    "",
    "invalid-full-override",
  );
  put(
    "tools/ci/commands.ts",
    'export const execution = { tests: {shards: 2} }; export const fullCommands = [["tests", "test"]]; export function commandDirectory() {return ".";}',
  );
  for (const item of requiredJobs)
    if (item.suite === "root")
      for (const file of item.files)
        put(file, 'import {test} from "bun:test";test("fixture",()=>{});');
  put(
    "tools/ci/gate.test.ts",
    'import {test,expect} from "bun:test"; import {probe} from "./coverage-probe";test("ci-forced-false-negative",()=>expect(probe(true)).toBe(1));',
  );
  put(
    "src/rules/value.ts",
    "export function value(flag:boolean) {\n if (flag) return 1;\n return 0;\n}\n",
  );
  put(
    "tests/rules/value.test.ts",
    'import {test,expect} from "bun:test";import {value} from "../../src/rules/value";test("value",()=>expect(value(true)).toBe(1));',
  );
  const parent = commit();
  git("branch", "stack", parent);
  put(
    "src/rules/value.ts",
    "export function value(flag:boolean) {\n if (flag) return 1 + 0; // PRIVATE-SENTINEL\n return 0;\n}\n",
  );
  const head = commit();
  const result = check("affected", "--base", "stack");
  expect(result.exitCode).toBe(0);
  const { dir, receipt } = evidencePaths(result.stdout.toString());
  const plan: unknown = JSON.parse(
    readFileSync(join(dir, "manifest.json"), "utf8"),
  );
  expect(plan).toMatchObject({
    candidate: { coverageBase: parent },
    impact: { mergeBase: parent },
  });
  const coverage = checkedShardCoverage((artifact) =>
    readFileSync(join(dir, artifact), "utf8"),
  );
  expect(coverage?.changedLines).toEqual({
    hit: 1,
    total: 1,
    unmeasuredFiles: 0,
  });
  expect(
    run(process.execPath, "--no-install", "run", "ci:gate", dir, receipt)
      .exitCode,
  ).toBe(0);

  const hosted = run(
    process.execPath,
    "--no-install",
    "--no-env-file",
    "tools/ci/hosted.ts",
    "check:affected",
    head,
    parent,
    file("tmp"),
  );
  expect(hosted.exitCode).toBe(0);
  const report = readFileSync(file("tmp/melian-evidence.json"), "utf8");
  const summary = readFileSync(file("tmp/melian-summary.md"), "utf8");
  expect(JSON.parse(report)).toMatchObject({
    accepted: true,
    coverage: {
      changedLines: { hit: 1, total: 1, unmeasuredFiles: 0 },
      changedBranches: "unavailable",
      criticalLines: "never-introduced",
    },
    safety: ["ci-forced-false-negative"],
  });
  expect(summary).toContain("Changed lines 1/1 · unmeasured files 0");
  expect(summary).toContain(
    "changed branches unavailable · critical lines never-introduced",
  );
  expect(summary).toContain("Safety cases passed · ci-forced-false-negative");
  expect(report + summary).not.toContain("PRIVATE-SENTINEL");
  expect(report + summary).not.toContain("src/rules/value.ts");
  expect(report + summary).not.toContain("tools/ci/gate.test.ts");

  put(
    "tools/ci/commands.ts",
    'export const execution = { tests: {shards: 2} }; export const fullCommands = [["tests", "test"], ["lint", "missing-tool.ts"]]; export function commandDirectory() {return ".";}',
  );
  const unavailable = file("tmp/unavailable");
  mkdirSync(unavailable);
  const failed = run(
    process.execPath,
    "--no-install",
    "--no-env-file",
    "tools/ci/hosted.ts",
    "check:affected",
    commit(),
    parent,
    unavailable,
  );
  expect(failed.exitCode).toBe(1);
  const read = (name: string) => readFileSync(join(unavailable, name), "utf8");
  const denied: unknown = JSON.parse(read("melian-evidence.json"));
  expect(denied).toMatchObject({ accepted: false });
  expect(denied).not.toHaveProperty("safety");
  expect(denied).not.toHaveProperty("coverage");
  expect(read("melian-summary.md")).not.toMatch(/Changed lines|Safety cases/);
  const metrics = measurement.parse(JSON.parse(read("melian-metrics.json")));
  expect(metrics.gate).toBe("infrastructure_failure");
  expect(metrics.jobs.find(({ job }) => job === "lint")?.outcome).toBe(
    "infrastructure_failure",
  );
  expect(
    metrics.jobs
      .filter(({ job }) => job === "tests")
      .map(({ outcome }) => outcome),
  ).toEqual(["passed", "passed"]);
}, 25000);

test("the PR integrity recipe selects its hosted regression while other guides stay focused", () => {
  const { put, preview, commit } = project();
  put("docs/other.md", "# Contributor guide\n");
  expect(preview().impact.reason).toBe("documentation");
  const base = commit();
  put("docs/pull-requests.md", "# PR integrity recipe\n");
  const plan = preview("--base", base);
  expect(plan.impact.reason).toBe("global-input");
  const suite = plan.obligations.find((item) => item.job === "tests");
  expect(suite?.required).toBe(true);
  expect(suite?.files).toContain("tools/ci/hosted.test.ts");
});
