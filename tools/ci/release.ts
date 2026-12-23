import { z } from "zod";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
  artifact: z.strictObject({ content: z.string(), sha256: digest }),
  license: z.string().min(1),
  notice: z.string().min(1),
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

const payload = {
  "local-filter": "Synthetic Local filter rehearsal\n",
  "static-demo": "Synthetic Static demo rehearsal\n",
};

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

function observations(candidate: z.infer<typeof subject>) {
  const common = {
    subject: hash(JSON.stringify(candidate)),
    target: candidate.target,
    execution: "simulated-native",
    outboundRequests: 0,
  };
  if (candidate.product === "static-demo")
    return { ...common, offline: { individual: 1, bulk: 6, reset: 0 } };
  const offline = {
    messages: 6,
    alerts: 2,
    reviews: 1,
    unauthorizedActions: 0,
  };
  return {
    ...common,
    offlineInference: { source: offline, "packaged-jit": offline },
  };
}

const commonEvidence = {
  subject: digest,
  target,
  execution: z.literal("simulated-native"),
  outboundRequests: z.literal(0),
};
const offlineBatch = z.strictObject({
  messages: z.literal(6),
  alerts: z.literal(2),
  reviews: z.literal(1),
  unauthorizedActions: z.literal(0),
});
const bundle = subject.extend({
  evidence: z.union([
    z.strictObject({
      ...commonEvidence,
      offlineInference: z.strictObject({
        source: offlineBatch,
        "packaged-jit": offlineBatch,
      }),
    }),
    z.strictObject({
      ...commonEvidence,
      offline: z.strictObject({
        individual: z.literal(1),
        bulk: z.literal(6),
        reset: z.literal(0),
      }),
    }),
  ]),
});
type Candidate = z.infer<typeof bundle>;

// The caller retains the approved digest outside the candidate. A rollback
// can inspect those same bytes even after the checkout has moved on.
export function verifyCandidate(path: string, sha256: string): Candidate {
  const value = bundle.parse(readEvidence(path, digest.parse(sha256)));
  const { evidence, ...data } = value;
  const { product, tag, artifact, sbom } = data;
  const component = sbom.components[0];
  request.parse([product, tag]);
  if (
    artifact.content !== payload[product] ||
    artifact.sha256 !== hash(artifact.content) ||
    component.name !== product ||
    component.version !== tag ||
    evidence.target !== data.target ||
    evidence.subject !== hash(JSON.stringify(data)) ||
    "offlineInference" in evidence !== (product === "local-filter")
  )
    throw Error();
  return value;
}

function rehearse(product: Product, tag: string, platform: Target) {
  const data = prepare(product, tag, platform);
  const bytes =
    JSON.stringify({ ...data, evidence: observations(data) }) + "\n";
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

type Check =
  | {
      kind: "synthetic";
      product: Product;
      tag: string;
      path: string;
      sha256: string;
    }
  | {
      kind: "blocked";
      reason:
        | "product_unavailable"
        | "overdue_review"
        | "stale_evidence"
        | "invalid_evidence";
    };

export function checkRelease(args: readonly string[]): Check {
  const [product, tag] = request.parse(args.slice(0, 2));
  const action = command.parse(args.slice(2));
  if (!action.length) return { kind: "blocked", reason: "product_unavailable" };
  try {
    if (releaseBlocked()) return { kind: "blocked", reason: "overdue_review" };
    const receipt =
      action[0] === "--rehearse"
        ? rehearse(product, tag, action[1])
        : { path: action[1], sha256: action[2] };
    const candidate = verifyCandidate(receipt.path, receipt.sha256);
    if (
      product !== candidate.product ||
      tag !== candidate.tag ||
      !isDeepStrictEqual(candidate.provenance, inputs()) ||
      candidate.license !== readFileSync("LICENSE", "utf8") ||
      candidate.notice !== readFileSync("NOTICE", "utf8")
    )
      return { kind: "blocked", reason: "stale_evidence" };
    return { kind: candidate.kind, product, tag, ...receipt };
  } catch {
    return { kind: "blocked", reason: "invalid_evidence" };
  }
}

if (import.meta.main) {
  try {
    const result = checkRelease(process.argv.slice(2));
    if (result.kind === "blocked") {
      console.error("check:release", result.reason);
      process.exitCode = 1;
    } else console.log(JSON.stringify(result));
  } catch {
    console.error("check:release invalid_request");
    process.exitCode = 2;
  }
}
