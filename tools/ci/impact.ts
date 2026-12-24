import { lstatSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  fullPlan,
  git,
  manifest,
  matchesObligations,
  obligation,
  obligations,
  partition,
} from "./manifest";
import { classify, componentScope, directScope } from "./impact-graph";

const commitId = z.string().regex(/^[0-9a-f]{40}$/);
const scope = z.strictObject({
  base: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/),
  baseHead: commitId.nullable(),
  mergeBase: commitId.nullable(),
  files: z.array(z.string().min(1)),
  components: z.array(z.string().regex(/^(?:tools\/loop|[a-z][a-z0-9-]*)$/)),
  reason: z.enum([
    "audit-hold",
    "documentation",
    "ambiguous",
    "incomplete-history",
    "global-input",
    "functional",
    "loop",
  ]),
});

// Parsing evidence must not depend on the checkout where it is being read.
function consistentScope(impact: z.infer<typeof scope>): boolean {
  const { baseHead, mergeBase, files, components, reason } = impact;
  for (const list of [files, components])
    if (!isDeepStrictEqual(list, [...new Set(list)].sort())) return false;
  const direct = directScope(files);
  if (!direct.components.every((name) => components.includes(name)))
    return false;
  if (reason === "incomplete-history") return mergeBase === null;
  if (!baseHead || !mergeBase) return false;
  if (reason === "audit-hold") return true;
  if (reason === "ambiguous") return true;
  if (direct.components.includes("global")) return reason === "global-input";
  if (direct.unknown || components.includes("global")) return false;
  return reason === componentScope(components);
}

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

export type SelectedJob = z.infer<typeof selected>;

function select(
  impact: z.infer<typeof scope>,
  jobs: z.infer<typeof manifest>["obligations"],
): SelectedJob[] {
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

export const affectedManifest = affectedSchema(obligations);
export function affectedSchema(jobs: typeof obligations) {
  return manifest
    .extend({
      impact: scope.refine(consistentScope),
      obligations: z.array(selected),
    })
    .refine((plan) => plan.candidate.coverageBase === plan.impact.mergeBase)
    .refine((plan) =>
      matchesObligations(plan.obligations, select(plan.impact, jobs)),
    );
}

function resolveBase(base: string): string {
  let oid = base.toLowerCase();
  if (!commitId.safeParse(oid).success) {
    // show-ref --verify looks up exactly one ref, without Git's tag-first guessing.
    let ref = base;
    if (base.startsWith("refs/")) {
      if (!/^refs\/(?:heads|remotes\/origin)\//.test(base)) throw Error();
    } else if (base.startsWith("origin/")) ref = "refs/remotes/" + base;
    else {
      if (/^[0-9a-f]{4,39}$/i.test(base)) throw Error();
      ref = "refs/heads/" + base;
    }
    oid = commitId.parse(git("show-ref", "--verify", "--hash", ref).trim());
  }
  if (git("cat-file", "-t", oid).trim() !== "commit") throw Error();
  return oid;
}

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
    local.baseHead = resolveBase(base);
    if (git("rev-parse", "--is-shallow-repository").trim() !== "false")
      throw Error();
    const common = git("merge-base", "--all", local.baseHead, "HEAD").trim();
    if (!/^[0-9a-f]{40}$/.test(common)) throw Error();
    local.mergeBase = common;
    for (const path of git(...diff, common, "HEAD", "--").split("\0"))
      if (path) files.add(path);
    local.files = [...files].sort();
    if (git("ls-files", "--unmerged", "-z"))
      return {
        ...local,
        components: directScope(local.files).components,
        reason: "ambiguous",
      };
  } catch {
    return {
      ...local,
      mergeBase: null,
      components: directScope(local.files).components,
      reason: "incomplete-history",
    };
  }
  const result = classify(local.files);
  if (
    (result.reason === "documentation" ||
      result.reason === "loop" ||
      result.reason === "functional") &&
    ["all" as const, ...auditScopes(result.components)].some((name) =>
      lstatSync(holdFile(name), { throwIfNoEntry: false }),
    )
  ) {
    return { ...local, components: result.components, reason: "audit-hold" };
  }
  return { ...local, ...result };
}

export function auditScopes(
  components: string[],
): Set<ReturnType<typeof componentScope>> {
  return new Set(components.map((name) => componentScope([name])));
}

export function holdFile(
  scope: "all" | "documentation" | "loop" | "functional",
): string {
  return join(
    git("rev-parse", "--git-common-dir").trim(),
    "melian-audit-" + scope,
  );
}

export function affectedPlan(
  base: string,
  run?: string,
): z.infer<typeof affectedManifest> {
  scope.shape.base.parse(base);
  const impact = changes(base);
  const plan = fullPlan(run, impact.mergeBase);
  return affectedManifest.parse({
    ...plan,
    impact,
    obligations: partition(select(impact, obligations)),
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
    const started = performance.now();
    const plan = affectedPlan(base);
    console.log(JSON.stringify(plan, null, 2));
    if (mode === "affected") {
      const { runPlan } = await import("./full");
      await runPlan(plan, started, () => {
        if (!isDeepStrictEqual(changes(base), plan.impact)) throw Error();
      });
    }
  } catch {
    console.error(
      "impact infrastructure_failure: invalid invocation, candidate, plan or evidence",
    );
    process.exitCode = 2;
  }
