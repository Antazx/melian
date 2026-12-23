import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { checkRelease, verifyCandidate } from "./release";

const envelope = z.base64().min(1).max(32768);
const destination = z.enum(["releases", "pages"]);
const review = {
  sha256: z.hash("sha256"),
  previousSha256: z.hash("sha256"),
  security: z.literal("clear"),
  compatibility: z.literal("verified"),
};
const approval = z.discriminatedUnion("destination", [
  z.strictObject({ ...review, destination: z.literal("releases") }),
  z.strictObject({
    ...review,
    destination: z.literal("pages"),
    cost: z.literal("free"),
  }),
]);
const request = z.strictObject({
  destination,
  approval,
  candidate: envelope,
  previous: envelope,
  scenario: z.enum(["healthy", "timeout", "smoke-failure"]),
});

type Request = z.infer<typeof request>;
type Observation = {
  destination: Request["destination"];
  attempts: number;
  active: string;
};
type Result =
  | { kind: "blocked"; reason: string }
  | (Observation & { kind: "promoted"; smoke: "passed"; retained: string })
  | (Observation & {
      kind: "restored";
      smoke: "skipped" | "failed";
      failed: string;
      recovery: "passed";
      action: "restore-site" | "offer-previous";
    });

function simulate(
  { destination, approval, scenario }: Request,
  next: Buffer,
  previous: Buffer,
): Result {
  let active = next;
  const digest = () => Bun.SHA256.hash(active, "hex");
  let attempts = 0;
  let ready = false;
  while (!ready && attempts < 3) {
    attempts++;
    ready = scenario !== "timeout" && active.length > 0;
  }
  if (ready && scenario !== "smoke-failure" && digest() === approval.sha256)
    return {
      kind: "promoted",
      destination,
      attempts,
      smoke: "passed",
      active: digest(),
      retained: Bun.SHA256.hash(previous, "hex"),
    };

  const failed = digest();
  active = previous;
  if (digest() !== approval.previousSha256) throw Error();
  return {
    kind: "restored",
    destination,
    attempts,
    smoke: ready ? "failed" : "skipped",
    failed,
    active: digest(),
    recovery: "passed",
    action: destination === "pages" ? "restore-site" : "offer-previous",
  };
}

// Both tags have passed the release validator. Ignore build metadata and
// require stable patches in one compatibility series, even before 1.0.
function stable(tag: string) {
  const match = /^(?:demo|filter)-v(\d+\.\d+)\.(\d+)(?:\+.*)?$/.exec(tag);
  if (!match?.[2]) return null;
  return { series: match[1], patch: BigInt(match[2]) };
}

function verifyAndSimulate(plan: Request): Result {
  const { destination, approval, candidate, previous } = plan;
  const dir = mkdtempSync(join(tmpdir(), "melian-promotion-"));
  function read(name: string, encoded: string, sha256: string) {
    const path = join(dir, name);
    const bytes = Buffer.from(encoded, "base64");
    writeFileSync(path, bytes, { flag: "wx", mode: 0o400 });
    return { path, bytes, value: verifyCandidate(path, sha256) };
  }
  try {
    const next = read("candidate", candidate, approval.sha256);
    const prior = read("previous", previous, approval.previousSha256);
    const { product, tag } = next.value;
    const expected =
      destination === "releases" ? "local-filter" : "static-demo";
    if (approval.destination !== destination || product !== expected)
      return { kind: "blocked", reason: "wrong_destination" };
    const from = stable(prior.value.tag);
    const to = stable(tag);
    if (
      prior.value.product !== product ||
      prior.value.target !== next.value.target ||
      !from ||
      !to ||
      from.series !== to.series ||
      from.patch >= to.patch
    )
      return { kind: "blocked", reason: "unsafe_rollback" };
    const valid = checkRelease([
      product,
      tag,
      "--verify",
      next.path,
      approval.sha256,
    ]);
    if (valid.kind === "blocked") return valid;
    return simulate(plan, next.bytes, prior.bytes);
  } finally {
    rmSync(dir, { recursive: true });
  }
}

export function rehearsePromotion(input: unknown): Result {
  const parsed = request.safeParse(input);
  if (!parsed.success) return { kind: "blocked", reason: "invalid_request" };
  try {
    return verifyAndSimulate(parsed.data);
  } catch {
    return { kind: "blocked", reason: "invalid_evidence" };
  }
}

export function promotionCommand(
  env: Readonly<Record<string, string | undefined>>,
  args: readonly string[],
): Result {
  try {
    const raw = env["MELIAN_APPROVAL"] ?? "";
    const approval: unknown = JSON.parse(raw);
    if (JSON.stringify(approval) !== raw || args.length !== 0) throw Error();
    return rehearsePromotion({
      destination: env["MELIAN_DESTINATION"],
      candidate: env["MELIAN_CANDIDATE"],
      previous: env["MELIAN_PREVIOUS"],
      scenario: env["MELIAN_SCENARIO"] ?? "healthy",
      approval,
    });
  } catch {
    return { kind: "blocked", reason: "invalid_request" };
  }
}

if (import.meta.main) {
  const result = promotionCommand(process.env, process.argv.slice(2));
  console.log(JSON.stringify(result));
  if (result.kind !== "promoted") process.exitCode = 1;
}
