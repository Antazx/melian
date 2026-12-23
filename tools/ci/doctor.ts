import {
  existsSync,
  lstatSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { parseArgs } from "node:util";
import { z } from "zod";
import { analyze, metrics, thresholds } from "./doctor-history";
import { deferred } from "../loop/delivery";
import { historyDirectory, history, type Measurement } from "./metrics";

const policyFile = "tools/ci/doctor.json";
const prerequisites = z.enum([
  "workspaces",
  "e2e",
  "accessibility",
  "realInference",
  "jitAot",
  "platforms",
  "mutationTesting",
  "benchmarking",
  "sbom",
  "signing",
  "mergeQueue",
  "deployment",
]);
const topic = z.enum([...metrics.options, ...prerequisites.options]);
const evaluated = {
  opened: z.iso.date(),
  evaluated: z.iso.date(),
  reason: z.string().trim().min(1),
};
const review = z.discriminatedUnion("decision", [
  z.strictObject({ opened: z.iso.date(), decision: z.literal("open") }),
  z.strictObject({ ...evaluated, decision: z.literal("adopted") }),
  z.strictObject({
    ...evaluated,
    decision: z.enum(["deferred", "declined"]),
    nextReview: z.iso.date(),
  }),
]);
const deliveryTopic = z.enum(deferred.map((item) => item.capability));
export const diagnosisTopic = z.enum([
  ...topic.options,
  ...deliveryTopic.options,
]);
const policySchema = z.strictObject({
  version: z.literal(1),
  thresholds,
  reviews: z.partialRecord(topic, review),
  signals: z.partialRecord(deliveryTopic, z.iso.date()).optional(),
});

function live(): Record<z.infer<typeof prerequisites>, boolean> {
  const files = [...new Bun.Glob("src/**/*.{ts,tsx,cts,mts}").scanSync(".")];
  const demo = files.some((path) => /^src\/(?:demo|static-demo)\//.test(path));
  const filter = files.some(
    (path) => !/^src\/(?:demo|static-demo)\//.test(path),
  );
  const pkg = z.object({
    scripts: z.record(z.string(), z.string()).optional(),
  });
  const scripts = existsSync("package.json")
    ? pkg.parse(JSON.parse(readFileSync("package.json", "utf8"))).scripts
    : undefined;
  const builds = Object.keys(scripts ?? {}).filter((name) =>
    name.startsWith("build:"),
  );
  const product = demo || filter || builds.length > 0;
  return {
    workspaces: builds.length >= 2,
    e2e: demo,
    accessibility: demo,
    realInference: filter,
    jitAot: filter,
    platforms: filter,
    benchmarking: filter,
    mutationTesting: filter,
    sbom: product,
    signing: product,
    deployment: product,
    mergeQueue: [
      ...new Bun.Glob(".github/workflows/*.{yaml,yml}").scanSync({
        cwd: ".",
        dot: true,
      }),
    ].some((path) => /\bpull_request\b/.test(readFileSync(path, "utf8"))),
  };
}

type ReviewStatus = "scheduled" | "warning" | "escalated" | "overdue";
function diagnose(
  folder: string | undefined,
  record: boolean,
  signals: string[] = [],
) {
  if (!lstatSync(policyFile).isFile()) throw Error();
  const policy = policySchema.parse(
    JSON.parse(readFileSync(policyFile, "utf8")),
  );
  const today = new Date(Date.now()).toISOString().slice(0, 10);
  const { evidence, readings } = analyze(
    observations(folder),
    policy.thresholds,
  );
  for (const [name, ready] of Object.entries(live()))
    evidence[name] = ready ? "triggered" : "waiting";
  const openings = topic.options.filter(
    (name) => evidence[name] === "triggered" && !policy.reviews[name],
  );
  for (const name of openings)
    policy.reviews[name] = { opened: today, decision: "open" };
  const decisions: Record<string, z.infer<typeof review>> = {
    ...policy.reviews,
  };
  const triggered = [];
  for (const item of deferred) {
    const name = item.capability;
    let since = policy.signals?.[name];
    if (since && since > today) throw Error();
    if (since && since < item.reviewedOn) since = undefined;
    if (!since && signals.includes(item.signal) && today < item.nextReview) {
      since = today;
      triggered.push(name);
      policy.signals ??= {};
      policy.signals[name] = since;
    }
    const due = since ?? item.nextReview;
    evidence[name] = today >= due ? "triggered" : "waiting";
    decisions[name] = review.parse({
      opened: item.reviewedOn,
      evaluated: item.reviewedOn,
      decision: "deferred",
      reason: item.reason,
      nextReview: item.nextReview,
    });
    if (since && since < item.nextReview)
      decisions[name] = { opened: since, decision: "open" };
  }
  const reviews: Record<string, { status: ReviewStatus; since: string }> = {};
  let releaseBlocked = false;
  for (const [name, review] of Object.entries(decisions)) {
    if (review.opened > today) throw Error();
    let since = review.opened;
    if (review.decision !== "open") {
      if (review.evaluated < review.opened || review.evaluated > today)
        throw Error();
      if (review.decision === "adopted") continue;
      if (review.nextReview <= review.evaluated) throw Error();
      since = review.nextReview;
      if (since > today) {
        reviews[name] = { status: "scheduled", since };
        continue;
      }
    }
    const age = (Date.parse(today) - Date.parse(since)) / 86400000;
    let status: ReviewStatus = "warning";
    if (age >= 7) status = "escalated";
    if (age >= 14) {
      status = "overdue";
      releaseBlocked = true;
    }
    reviews[name] = { status, since };
  }
  if (record && (openings.length || triggered.length)) {
    const temp = policyFile + "." + crypto.randomUUID();
    writeFileSync(temp, JSON.stringify(policy, null, 2) + "\n", { flag: "wx" });
    renameSync(temp, policyFile);
  }
  return {
    reviews,
    releaseBlocked,
    evidence,
    readings,
    openings: [...openings, ...triggered],
  };
}

export function releaseBlocked(): boolean {
  return diagnose(undefined, false).releaseBlocked;
}

export function fullDiagnosis(): string {
  return JSON.stringify(diagnose(undefined, false));
}

function observations(folder: string | undefined): Measurement[] {
  if (folder !== undefined) {
    if (!lstatSync(folder).isDirectory()) throw Error();
    return history(folder, Date.now());
  }
  if (process.env["GITHUB_ACTIONS"] === "true") return [];
  try {
    return history(historyDirectory(), Date.now());
  } catch (error) {
    if (
      !(
        error instanceof Error &&
        "code" in error &&
        (error.code === "EACCES" || error.code === "EPERM")
      )
    )
      throw error;
    console.warn("Local metrics history unavailable");
    return [];
  }
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    const signals = deferred
      .map((item) => item.signal)
      .filter((signal) => args.includes(signal));
    const { values } = parseArgs({
      args: args.filter((arg) => !deferred.some((item) => item.signal === arg)),
      options: {
        history: { type: "string" },
        release: { type: "boolean" },
        record: { type: "boolean" },
      },
    });
    if (values.record && values.release) throw Error();
    const report = diagnose(values.history, values.record ?? false, signals);
    console.log(JSON.stringify(report));
    if (values.release && report.releaseBlocked) process.exitCode = 1;
  } catch {
    console.error("ci:doctor invalid input");
    process.exitCode = 2;
  }
}
