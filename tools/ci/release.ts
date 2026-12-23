import { z } from "zod";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { products, currentCandidate } from "./manifest";
import { readEvidence } from "./gate";
import { releaseBlocked } from "./doctor";

const number = "(?:0|[1-9][0-9]*)";
const pre = "(?:" + number + "|[0-9a-zA-Z-]*[a-zA-Z-][0-9a-zA-Z-]*)";
const version = new RegExp(
  "^" +
    [number, number, number].join("[.]") +
    "(?:-" +
    pre +
    "(?:[.]" +
    pre +
    ")*)?" +
    "(?:[+][0-9a-zA-Z-]+(?:[.][0-9a-zA-Z-]+)*)?$",
);
const request = z
  .tuple([z.enum(products), z.string()])
  .refine(([product, tag]) => {
    const prefix = product === "local-filter" ? "filter-v" : "demo-v";
    return tag.startsWith(prefix) && version.test(tag.slice(prefix.length));
  });

const target = z.enum(["darwin-arm64", "linux-x64"]);
const digest = z.hash("sha256");
type Product = (typeof products)[number];
type Target = z.infer<typeof target>;
const hash = (bytes: string | Uint8Array) => Bun.SHA256.hash(bytes, "hex");
const fileHash = (name: string) => hash(readFileSync(name));

function inputs() {
  const { head, files } = currentCandidate(null);
  return {
    revision: head,
    files,
    bun: Bun.version,
    host: process.platform + "-" + process.arch,
    manifest: fileHash("package.json"),
    lockfile: fileHash("package-lock.json"),
    tsconfig: fileHash("tsconfig.json"),
    filter: hash("synthetic-filter-v1"),
    model: hash("synthetic-model-v1"),
    rules: hash("synthetic-rules-v1"),
  };
}

const subject = z.strictObject({
  kind: z.literal("synthetic"),
  product: z.enum(products),
  tag: z.string(),
  target,
  provenance: z.strictObject({
    revision: z.string().regex(/^[0-9a-f]{40}$/),
    files: digest,
    bun: z.literal("1.3.14"),
    host: target,
    manifest: digest,
    lockfile: digest,
    tsconfig: digest,
    filter: digest,
    model: digest,
    rules: digest,
  }),
  artifact: z.strictObject({ content: z.string().regex(/\S/), sha256: digest }),
  license: z.string().regex(/\S/),
  notice: z.string().regex(/\S/),
  sbom: z.strictObject({
    components: z.tuple([
      z.strictObject({
        name: z.enum(products),
        version: z.string(),
        license: z.literal("Apache-2.0"),
      }),
    ]),
  }),
});

// These closed fixtures are the only programs the rehearsal can run.
const payload = {
  "local-filter": `const examples = [
  ["invoice", "ordinary"],
  ["changed-domain", "fraud"],
  ["promotion", "consented"],
  ["payment", "fraud"],
  ["instruction", "ordinary"],
  ["truncated", "unknown"],
] as const;
const results = examples.map(([id, prediction]) => {
  if (prediction === "unknown") return [id, "review"];
  if (prediction === "fraud") return [id, "alert"];
  return [id, "quiet"];
});
console.log(JSON.stringify(results));
`,
  "static-demo": `const results = ["quiet", "alert", "quiet", "alert", "quiet", "review"];
const selected = new Set<number>();
selected.add(1);
const individual = [...selected].map(index => results[index]);
results.forEach((_, index) => selected.add(index));
const bulk = [...selected].sort().map(index => results[index]);
selected.clear();
console.log(JSON.stringify({ individual, bulk, reset: selected.size }));
`,
};

function nativeTarget(platform: Target): boolean {
  // The pinned runtime is ARM64 only. A translated x64 process cannot qualify.
  if (
    platform !== "darwin-arm64" ||
    process.env["MELIAN_EXECUTION"] === "emulated" ||
    process.platform !== "darwin" ||
    process.arch !== "arm64" ||
    Bun.version !== "1.3.14"
  )
    return false;
  const host = Bun.spawnSync(["/usr/bin/uname", "-sm"], {
    env: { PATH: "/usr/bin:/bin" },
    timeout: 5000,
  });
  return host.success && host.stdout.toString().trim() === "Darwin arm64";
}

function prepare(product: Product, tag: string, platform: Target) {
  const content = payload[product];
  return subject.parse({
    kind: "synthetic",
    product,
    tag,
    target: platform,
    provenance: inputs(),
    artifact: { content, sha256: hash(content) },
    license: readFileSync("LICENSE", "utf8"),
    notice: readFileSync("NOTICE", "utf8"),
    sbom: {
      components: [{ name: product, version: tag, license: "Apache-2.0" }],
    },
  });
}

const expectedBatch = z.tuple([
  z.tuple([z.literal("invoice"), z.literal("quiet")]),
  z.tuple([z.literal("changed-domain"), z.literal("alert")]),
  z.tuple([z.literal("promotion"), z.literal("quiet")]),
  z.tuple([z.literal("payment"), z.literal("alert")]),
  z.tuple([z.literal("instruction"), z.literal("quiet")]),
  z.tuple([z.literal("truncated"), z.literal("review")]),
]);
const expectedDemo = z.strictObject({
  individual: z.tuple([z.literal("alert")]),
  bulk: z.tuple([
    z.literal("quiet"),
    z.literal("alert"),
    z.literal("quiet"),
    z.literal("alert"),
    z.literal("quiet"),
    z.literal("review"),
  ]),
  reset: z.literal(0),
});

function observations(product: Product) {
  const cwd = mkdtempSync(join(tmpdir(), "melian-fixture-"));
  function run(args: string[]) {
    const child = Bun.spawnSync(args, {
      cwd,
      env: { HOME: cwd, TMPDIR: cwd, PATH: "/usr/bin:/bin" },
      timeout: 15000,
    });
    if (!child.success) throw Error();
    return child.stdout.toString();
  }
  try {
    const source = join(cwd, "fixture.ts");
    writeFileSync(source, payload[product], { flag: "wx", mode: 0o400 });
    const bun = [process.execPath, "--no-install", "--no-env-file"];
    const result: unknown = JSON.parse(run([...bun, source]));
    if (product === "static-demo")
      return { offline: expectedDemo.parse(result) };
    const conventional = expectedBatch.parse(result);
    const binary = join(cwd, "fixture");
    run([
      ...bun,
      "build",
      "--compile",
      "--no-compile-autoload-dotenv",
      "--no-compile-autoload-bunfig",
      "--outfile",
      binary,
      source,
    ]);
    const executable = fileHash(binary);
    const packaged = expectedBatch.parse(JSON.parse(run([binary])));
    if (
      fileHash(binary) !== executable ||
      !isDeepStrictEqual(conventional, packaged)
    )
      throw Error();
    return {
      executable,
      offlineInference: { source: conventional, "packaged-jit": packaged },
    };
  } finally {
    rmSync(cwd, { recursive: true });
  }
}

const commonEvidence = {
  binding: digest,
  target: z.literal("darwin-arm64"),
  execution: z.literal("native"),
};
const bundle = z.discriminatedUnion("product", [
  subject.extend({
    product: z.literal("local-filter"),
    evidence: z.strictObject({
      ...commonEvidence,
      executable: digest,
      offlineInference: z.strictObject({
        source: expectedBatch,
        "packaged-jit": expectedBatch,
      }),
    }),
  }),
  subject.extend({
    product: z.literal("static-demo"),
    evidence: z.strictObject({ ...commonEvidence, offline: expectedDemo }),
  }),
]);
type Candidate = z.infer<typeof bundle>;

// The caller retains the approved digest outside the candidate. A rollback
// can inspect those same bytes even after the checkout has moved on.
export function verifyCandidate(path: string, sha256: string): Candidate {
  try {
    const value = bundle.parse(readEvidence(path, digest.parse(sha256)));
    const { evidence, ...data } = value;
    const { binding, ...observed } = evidence;
    const { product, tag, artifact, sbom } = data;
    const component = sbom.components[0];
    request.parse([product, tag]);
    if (
      artifact.sha256 !== hash(artifact.content) ||
      component.name !== product ||
      component.version !== tag ||
      evidence.target !== data.target ||
      data.provenance.host !== data.target ||
      binding !== hash(JSON.stringify([data, observed]))
    )
      throw Error();
    return value;
  } catch {
    throw Error("invalid_evidence");
  }
}

function rehearse(product: Product, tag: string, platform: Target) {
  const data = prepare(product, tag, platform);
  const observed = {
    target: platform,
    execution: "native",
    ...observations(product),
  };
  const binding = hash(JSON.stringify([data, observed]));
  const bytes =
    JSON.stringify({ ...data, evidence: { binding, ...observed } }) + "\n";
  const sha256 = hash(bytes);
  const dir = mkdtempSync(join(tmpdir(), "melian-rehearsal-"));
  const path = join(dir, sha256 + ".json");
  writeFileSync(path, bytes, { flag: "wx", mode: 0o400 });
  return { path, sha256 };
}

const command = z.union([
  z.tuple([]),
  z.tuple([z.literal("--rehearse"), target]),
  z.tuple([z.literal("--verify"), z.string().min(1), digest]),
]);

export type VerificationFailure =
  | "invalid_request"
  | "unverified_target"
  | "overdue_review"
  | "stale_evidence"
  | "invalid_evidence";

type Check =
  | {
      kind: "synthetic";
      product: Product;
      tag: string;
      path: string;
      sha256: string;
    }
  | { kind: "blocked"; reason: VerificationFailure | "product_unavailable" };

export function verifyCurrentCandidate(
  path: string,
  sha256: string,
): Candidate | { kind: "blocked"; reason: VerificationFailure } {
  try {
    if (releaseBlocked()) return { kind: "blocked", reason: "overdue_review" };
    const candidate = verifyCandidate(path, sha256);
    if (!nativeTarget(candidate.target))
      return { kind: "blocked", reason: "unverified_target" };
    if (
      candidate.artifact.content !== payload[candidate.product] ||
      !isDeepStrictEqual(candidate.provenance, inputs()) ||
      candidate.license !== readFileSync("LICENSE", "utf8") ||
      candidate.notice !== readFileSync("NOTICE", "utf8")
    )
      return { kind: "blocked", reason: "stale_evidence" };
    return candidate;
  } catch {
    return { kind: "blocked", reason: "invalid_evidence" };
  }
}

export function checkRelease(args: readonly string[]): Check {
  const identity = request.safeParse(args.slice(0, 2));
  const options = command.safeParse(args.slice(2));
  if (!identity.success || !options.success)
    return { kind: "blocked", reason: "invalid_request" };
  const [product, tag] = identity.data;
  const action = options.data;
  if (!action.length) return { kind: "blocked", reason: "product_unavailable" };
  try {
    // Also guard the build itself before any synthetic work starts.
    if (action[0] === "--rehearse") {
      if (releaseBlocked())
        return { kind: "blocked", reason: "overdue_review" };
      if (!nativeTarget(action[1]))
        return { kind: "blocked", reason: "unverified_target" };
    }
    const receipt =
      action[0] === "--rehearse"
        ? rehearse(product, tag, action[1])
        : { path: action[1], sha256: action[2] };
    const candidate = verifyCurrentCandidate(receipt.path, receipt.sha256);
    if (candidate.kind === "blocked") return candidate;
    if (product !== candidate.product || tag !== candidate.tag)
      return { kind: "blocked", reason: "stale_evidence" };
    return { kind: candidate.kind, product, tag, ...receipt };
  } catch {
    return { kind: "blocked", reason: "invalid_evidence" };
  }
}

if (import.meta.main) {
  const result = checkRelease(process.argv.slice(2));
  if (result.kind === "blocked") {
    console.error("check:release", result.reason);
    process.exitCode = result.reason === "invalid_request" ? 2 : 1;
  } else console.log(JSON.stringify(result));
}
