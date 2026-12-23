import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { fullPlan, git, manifest, obligation, obligations } from "./manifest";
import { classify } from "./impact-graph";
import { runPlan } from "./full";

const scope = z.strictObject({
  base: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/),
  baseHead: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .nullable(),
  mergeBase: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .nullable(),
  files: z.array(z.string()),
  components: z.array(z.string()),
  reason: z.enum([
    "documentation",
    "ambiguous",
    "incomplete-history",
    "global-input",
    "functional",
    "loop",
  ]),
});

const selected = obligation.extend({
  reason: obligation.shape.reason.or(
    z.enum([
      "documentation",
      "outside-scope",
      "functional-safety",
      "functional",
      "loop",
    ]),
  ),
});

function select(
  impact: z.infer<typeof scope>,
  jobs: z.infer<typeof manifest>["obligations"],
): z.infer<typeof selected>[] {
  return jobs.map((item) => {
    if (!item.required) return item;
    const { reason, components } = impact;
    if (
      reason !== "documentation" &&
      reason !== "functional" &&
      reason !== "loop"
    )
      return item;
    if (item.job === "docs") return { ...item, reason: "documentation" };
    if (item.job === "architecture" && reason !== "documentation")
      return { ...item, reason };
    if (item.job.startsWith("loop-")) {
      if (components.includes("tools/loop")) return { ...item, reason: "loop" };
    } else if (reason === "functional") {
      return {
        ...item,
        reason: item.job === "tests" ? "functional-safety" : reason,
      };
    }
    return { ...item, required: false, reason: "outside-scope" };
  });
}

export const affectedManifest = manifest
  .extend({
    impact: scope,
    obligations: z.array(selected),
  })
  .refine((plan) =>
    isDeepStrictEqual(plan.obligations, select(plan.impact, obligations)),
  );

function changes(base: string): z.infer<typeof scope> {
  const local: Omit<z.infer<typeof scope>, "reason"> = {
    base,
    baseHead: null,
    mergeBase: null,
    files: [],
    components: [],
  };
  try {
    const diff = [
      "diff",
      "--name-only",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      "-z",
    ];
    const paths =
      git(...diff, "--cached", "HEAD", "--") +
      git(...diff, "--") +
      git("ls-files", "--others", "--exclude-standard", "-z");
    const files = new Set(paths.split("\0").filter(Boolean));
    local.files = [...files].sort();
    local.baseHead = git(
      "rev-parse",
      "--verify",
      "--end-of-options",
      (base.startsWith("origin/") ? "refs/remotes/" + base : base) +
        "^{commit}",
    ).trim();
    if (git("rev-parse", "--is-shallow-repository").trim() !== "false")
      throw Error();
    const common = git("merge-base", "--all", local.baseHead, "HEAD").trim();
    if (!/^[0-9a-f]{40}$/.test(common)) throw Error();
    local.mergeBase = common;
    for (const path of git(...diff, common, "HEAD", "--").split("\0"))
      if (path) files.add(path);
    local.files = [...files].sort();
    if (git("ls-files", "--unmerged", "-z"))
      return { ...local, reason: "ambiguous" };
  } catch {
    return { ...local, reason: "incomplete-history" };
  }
  return { ...local, ...classify(local.files) };
}

export function affectedPlan(base: string): z.infer<typeof affectedManifest> {
  scope.shape.base.parse(base);
  const plan = fullPlan();
  const impact = changes(base);
  return affectedManifest.parse({
    ...plan,
    impact,
    obligations: select(impact, plan.obligations),
  });
}

if (import.meta.main)
  try {
    const [mode, ...args] = process.argv.slice(2);
    if (mode !== "impact" && mode !== "affected") throw Error();
    if (args.length && (args.length !== 2 || args[0] !== "--base"))
      throw Error();
    const baseRef = process.env["GITHUB_BASE_REF"];
    const base = args[1] ?? (baseRef ? "origin/" + baseRef : "origin/develop");
    const plan = affectedPlan(base);
    console.log(JSON.stringify(plan, null, 2));
    if (mode === "affected") {
      runPlan(plan);
      if (!isDeepStrictEqual(changes(base), plan.impact)) throw Error();
    }
  } catch {
    console.error(
      "impact infrastructure_failure: invalid invocation, candidate, plan or evidence",
    );
    process.exitCode = 2;
  }
