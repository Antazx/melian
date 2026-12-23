import { afterEach, expect, test, setSystemTime } from "bun:test";
import {
  readFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { checkRelease, verifyCandidate } from "./release";
import { thresholds } from "./doctor.json";
import { deferred } from "../loop/delivery";

const policy = { version: 1, thresholds, reviews: {} };
const today = Date.parse(
  deferred
    .map(({ reviewedOn }) => reviewedOn)
    .sort()
    .at(-1) ?? "",
);
const overdue = new Date(today - 14 * 86400000).toISOString().slice(0, 10);

const receiptSchema = z.strictObject({
  kind: z.literal("synthetic"),
  product: z.string(),
  tag: z.string(),
  path: z.string(),
  sha256: z.hash("sha256"),
});
const filter = ["local-filter", "filter-v0.1.0"] as const;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

function project(execution = "native") {
  const root = mkdtempSync(join(tmpdir(), "melian-release-"));
  roots.push(root);
  const cwd = join(root, "repo");
  mkdirSync(join(cwd, "tools/ci"), { recursive: true });
  const file = (name: string) => join(cwd, name);
  for (const name of [
    "LICENSE",
    "NOTICE",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
  ])
    copyFileSync(name, file(name));
  writeFileSync(file("tools/ci/doctor.json"), JSON.stringify(policy));
  const run = (...args: string[]) =>
    Bun.spawnSync(args, {
      cwd,
      env: {
        HOME: root,
        TMPDIR: root,
        PATH: "/usr/bin:/bin",
        MELIAN_EXECUTION: execution,
      },
    });
  function git(...args: string[]) {
    const result = run(
      "/usr/bin/git",
      "-c",
      "user.name=CI",
      "-c",
      "user.email=ci@melian.example",
      ...args,
    );
    expect(result.success).toBe(true);
    return result.stdout.toString().trim();
  }
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "fixture");
  const clock = join(root, "clock.ts");
  writeFileSync(clock, "Date.now=()=>" + today);
  function release(...args: string[]) {
    const result = run(
      process.execPath,
      "--no-install",
      "--no-env-file",
      "--preload",
      clock,
      resolve(import.meta.dir, "release.ts"),
      ...args,
    );
    return {
      code: result.exitCode,
      output: result.stdout.toString(),
      error: result.stderr.toString(),
    };
  }
  return { release, file, git };
}

test("unintroduced products cannot be released by supplying a claim of success", () => {
  const { release, file } = project();
  writeFileSync(file("release.json"), JSON.stringify({ passed: true }));
  for (const [product, tag] of [
    ["local-filter", "filter-v0.1.0"],
    ["static-demo", "demo-v0.3.2"],
  ] as const) {
    expect(release(product, tag)).toEqual({
      code: 1,
      output: "",
      error: "check:release product_unavailable\n",
    });
  }
});

test("one product per request, each with its own semantic tag", () => {
  const { release } = project();
  for (const args of [
    [],
    ["other", "filter-v0.1.0"],
    ["local-filter", "demo-v0.1.0"],
    ["static-demo", "filter-v0.1.0"],
    ["local-filter", "filter-v00.3.0"],
    ["local-filter", "filter-v0.1.0-01"],
    ["static-demo", "demo-v0.1"],
    ["local-filter", "filter-v0.1.0", "static-demo", "demo-v0.1.0"],
    ["local-filter", "filter-v0.1.0", "--publish"],
    [...filter, "--rehearse", "linux-arm64"],
  ])
    expect(release(...args)).toEqual({
      code: 2,
      output: "",
      error: "check:release invalid_request\n",
    });
});

test("two releases retain different immutable bytes and independent versions", () => {
  const { release, git } = project();
  const first = release(
    "local-filter",
    "filter-v0.1.0",
    "--rehearse",
    "darwin-arm64",
  );
  expect(first.code).toBe(0);
  const second = release(
    "static-demo",
    "demo-v0.3.2-rc.1+build.2",
    "--rehearse",
    "darwin-arm64",
  );
  expect(second.code).toBe(0);
  for (const [result, product, tag, target] of [
    [first, "local-filter", "filter-v0.1.0", "darwin-arm64"],
    [second, "static-demo", "demo-v0.3.2-rc.1+build.2", "darwin-arm64"],
  ] as const) {
    const receipt = receiptSchema.parse(JSON.parse(result.output));
    expect(receipt).toMatchObject({ kind: "synthetic", product, tag });
    const body = readFileSync(receipt.path);
    expect(Bun.SHA256.hash(body, "hex")).toBe(receipt.sha256);
    const candidate = verifyCandidate(receipt.path, receipt.sha256);
    expect(candidate).toMatchObject({
      kind: "synthetic",
      product,
      tag,
      provenance: {
        revision: git("rev-parse", "HEAD"),
        bun: "1.3.14",
        host: process.platform + "-" + process.arch,
      },
      evidence: { target, execution: "native" },
      license: readFileSync("LICENSE", "utf8"),
      notice: readFileSync("NOTICE", "utf8"),
      sbom: { components: [{ name: product, license: "Apache-2.0" }] },
    });
    if (candidate.product === "local-filter") {
      const batch: typeof candidate.evidence.offlineInference.source = [
        ["invoice", "quiet"],
        ["changed-domain", "alert"],
        ["promotion", "quiet"],
        ["payment", "alert"],
        ["instruction", "quiet"],
        ["truncated", "review"],
      ];
      expect(candidate.evidence.offlineInference).toEqual({
        source: batch,
        "packaged-jit": batch,
      });
      expect(candidate.evidence.executable).toMatch(/^[a-f0-9]{64}$/);
    } else {
      expect(candidate.evidence.offline).toEqual({
        individual: ["alert"],
        bulk: ["quiet", "alert", "quiet", "alert", "quiet", "review"],
        reset: 0,
      });
    }
    expect(candidate.artifact.sha256).toBe(
      Bun.SHA256.hash(candidate.artifact.content, "hex"),
    );
    expect(
      release(product, tag, "--verify", receipt.path, receipt.sha256).code,
    ).toBe(0);
  }
});

test("an overdue decision blocks rehearsals even with no local history", () => {
  const { release, file } = project();
  writeFileSync(
    file("tools/ci/doctor.json"),
    JSON.stringify({
      ...policy,
      reviews: { sbom: { opened: overdue, decision: "open" } },
    }),
  );
  expect(release(...filter, "--rehearse", "darwin-arm64")).toEqual({
    code: 1,
    output: "",
    error: "check:release overdue_review\n",
  });
});

test("old receipts remain inspectable for rollback but cannot validate changed inputs or HEAD", () => {
  const { release, file, git } = project();
  const { path, sha256 } = receiptSchema.parse(
    JSON.parse(release(...filter, "--rehearse", "darwin-arm64").output),
  );
  const verify = () => release(...filter, "--verify", path, sha256);
  expect(verify().code).toBe(0);
  git("commit", "--allow-empty", "-qm", "new revision");
  expect(verify().code).toBe(1);
  expect(verifyCandidate(path, sha256).product).toBe("local-filter");
  const fresh = receiptSchema.parse(
    JSON.parse(release(...filter, "--rehearse", "darwin-arm64").output),
  );
  writeFileSync(file("tsconfig.json"), "{}");
  expect(release(...filter, "--verify", fresh.path, fresh.sha256).code).toBe(1);
});

test("rollback reads an approved earlier source without executing it or accepting it as current", () => {
  const { release, file } = project();
  const demo = ["static-demo", "demo-v0.1.0"] as const;
  const receipt = receiptSchema.parse(
    JSON.parse(release(...demo, "--rehearse", "darwin-arm64").output),
  );
  const { evidence, ...subject } = verifyCandidate(
    receipt.path,
    receipt.sha256,
  );
  const marker = file("SENTINEL");
  const path = join(dirname(receipt.path), "earlier.json");
  const { binding, ...observed } = evidence;
  for (const content of [
    "await Bun.write(" +
      JSON.stringify(marker) +
      ',"executed");\n' +
      subject.artifact.content,
    'import "./tools/loop/delivery.ts";',
  ]) {
    const artifact = { content, sha256: Bun.SHA256.hash(content, "hex") };
    const prior = { ...subject, artifact };
    const priorBinding = Bun.SHA256.hash(
      JSON.stringify([prior, observed]),
      "hex",
    );
    expect(priorBinding).not.toBe(binding);
    const bytes = JSON.stringify({
      ...prior,
      evidence: { binding: priorBinding, ...observed },
    });
    const approved = Bun.SHA256.hash(bytes, "hex");
    writeFileSync(path, bytes);
    expect(() => verifyCandidate(path, receipt.sha256)).toThrow(
      /^invalid_evidence$/,
    );
    expect(verifyCandidate(path, approved).artifact.content).toBe(content);
    expect(release(...demo, "--verify", path, approved)).toEqual({
      code: 1,
      output: "",
      error: "check:release stale_evidence\n",
    });
    expect(existsSync(marker)).toBe(false);
  }
});

test("the approved digest and the product-specific evidence are checked independently", () => {
  const { file } = project();
  const original = process.cwd();
  const home = process.env["HOME"];
  const execution = process.env["MELIAN_EXECUTION"];
  delete process.env["MELIAN_EXECUTION"];
  process.env["HOME"] = dirname(file("."));
  process.chdir(file("."));
  setSystemTime(new Date(today));
  try {
    expect(checkRelease(filter)).toEqual({
      kind: "blocked",
      reason: "product_unavailable",
    });
    for (const [product, tag] of [
      filter,
      ["static-demo", "demo-v0.1.0"],
    ] as const) {
      const receipt = checkRelease([
        product,
        tag,
        "--rehearse",
        "darwin-arm64",
      ]);
      if (receipt.kind !== "synthetic") throw Error("rehearsal blocked");
      const { path, sha256 } = receipt;
      const folder = dirname(path);
      roots.push(folder);
      const candidate = verifyCandidate(path, sha256);
      expect(checkRelease([product, tag, "--verify", path, sha256])).toEqual(
        receipt,
      );
      expect(
        checkRelease([product, tag + "-rc", "--verify", path, sha256]),
      ).toEqual({ kind: "blocked", reason: "stale_evidence" });
      const { evidence } = candidate;
      const changed = join(folder, "changed.json");
      writeFileSync(changed, readFileSync(path, "utf8").trimEnd());
      expect(() => verifyCandidate(changed, sha256)).toThrow();
      const altered =
        candidate.product === "local-filter"
          ? {
              offlineInference: {
                ...candidate.evidence.offlineInference,
                "packaged-jit":
                  candidate.evidence.offlineInference.source.toReversed(),
              },
            }
          : { offline: { ...candidate.evidence.offline, reset: 1 } };
      const { evidence: originalEvidence, ...subject } = candidate;
      const { binding, ...observations } = originalEvidence;
      const forged = { ...observations, ...altered };
      const forgedBinding = Bun.SHA256.hash(
        JSON.stringify([subject, forged]),
        "hex",
      );
      expect(binding).not.toBe(forgedBinding);
      for (const patch of [
        { evidence: { binding: forgedBinding, ...forged } },
        { evidence: { ...evidence, executable: "c".repeat(64) } },
        { kind: "production" },
        { evidence: undefined },
        { sbom: undefined },
        { notice: "" },
        { license: "" },
        {
          artifact: {
            content: "tools/loop",
            sha256: Bun.SHA256.hash("tools/loop", "hex"),
          },
        },
        { weights: "SENTINEL" },
        { target: "linux-x64" },
        { provenance: { ...candidate.provenance, rules: "a".repeat(64) } },
        { evidence: { ...evidence, execution: "emulated" } },
        { evidence: { ...evidence, execution: "simulated-native" } },
        { evidence: { ...evidence, outboundRequests: 1 } },
        { evidence: { ...evidence, target: "linux-x64" } },
        { evidence: { ...evidence, offlineInference: { aot: true } } },
        {
          evidence: {
            ...evidence,
            offlineInference: {
              source: {
                messages: 6,
                alerts: 2,
                reviews: 1,
                unauthorizedActions: 0,
              },
            },
          },
        },
        { evidence: { ...evidence, offline: { individual: 1, bulk: 6 } } },
      ]) {
        const bytes = JSON.stringify({ ...candidate, ...patch });
        writeFileSync(changed, bytes);
        expect(
          checkRelease([
            product,
            tag,
            "--verify",
            changed,
            Bun.SHA256.hash(bytes, "hex"),
          ]),
        ).toEqual({ kind: "blocked", reason: "invalid_evidence" });
      }
    }
  } finally {
    if (execution !== undefined) process.env["MELIAN_EXECUTION"] = execution;
    if (home === undefined) delete process.env["HOME"];
    else process.env["HOME"] = home;
    setSystemTime();
    process.chdir(original);
  }
});

test("the pinned macOS toolchain cannot supply native Linux results for either product", () => {
  const { release } = project();
  for (const [product, tag] of [
    filter,
    ["static-demo", "demo-v0.1.0"],
  ] as const) {
    expect(release(product, tag, "--rehearse", "linux-x64")).toEqual({
      code: 1,
      output: "",
      error: "check:release unverified_target\n",
    });
  }
});
test("an explicitly emulated run cannot supply native evidence", () => {
  const { release } = project("emulated");
  expect(release(...filter, "--rehearse", "darwin-arm64")).toEqual({
    code: 1,
    output: "",
    error: "check:release unverified_target\n",
  });
});

test("blank distribution terms block rehearsal without trimming preserved files", () => {
  for (const name of ["LICENSE", "NOTICE"]) {
    const { release, file } = project();
    writeFileSync(file(name), " \n\t");
    expect(release(...filter, "--rehearse", "darwin-arm64")).toEqual({
      code: 1,
      output: "",
      error: "check:release invalid_evidence\n",
    });
  }
});

test("public validation never discloses a private path or malformed request", () => {
  const { file } = project();
  expect(() => verifyCandidate(file("SENTINEL"), "a".repeat(64))).toThrow(
    /^invalid_evidence$/,
  );
  expect(() => verifyCandidate(file("SENTINEL"), "SENTINEL")).toThrow(
    /^invalid_evidence$/,
  );
  expect(checkRelease(["SENTINEL"])).toEqual({
    kind: "blocked",
    reason: "invalid_request",
  });
});
