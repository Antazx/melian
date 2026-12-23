import { z } from "zod";
import { project } from "./authority";
import { api, githubFields } from "./github";
import { git } from "./worktree";

const id = z.int().positive();
const outcome = z
  .strictObject({
    id,
    status: z.enum([
      "waiting",
      "pending",
      "requested",
      "queued",
      "in_progress",
      "completed",
    ]),
    conclusion: z
      .enum([
        "success",
        "failure",
        "cancelled",
        "skipped",
        "neutral",
        "action_required",
        "timed_out",
        "stale",
        "startup_failure",
      ])
      .nullable(),
  })
  .refine((row) => (row.status === "completed") === (row.conclusion !== null));
const status = z.strictObject({
  id,
  state: z.enum(["pending", "success", "error", "failure"]),
});
export const hosted = z.strictObject({
  result: z.enum([
    "unverified",
    "unavailable",
    "missing",
    "pending",
    "failed",
    "passed",
  ]),
  runs: z.array(outcome),
  checks: z.array(outcome),
  statuses: z.array(status),
  seen: z.array(z.string().regex(/^(run|check)-[1-9][0-9]*$/)),
  expected: z.array(z.string().regex(/^[a-f0-9]{64}$/)),
});
const repo = "repos/" + project.repository;
const count = z.int().nonnegative();
const required = githubFields({
  context: z.string().min(1),
  integration_id: z
    .union([id, z.literal(-1)])
    .nullable()
    .optional(),
});

function requirements() {
  const rules = z
    .array(
      z.array(
        githubFields({
          type: z.string().min(1),
          parameters: z.unknown().optional(),
        }),
      ),
    )
    .min(1)
    .parse(api(repo + "/rules/branches/" + project.base, true))
    .flat();
  const checks = rules.flatMap((rule) => {
    if (rule.type !== "required_status_checks") return [];
    return githubFields({
      required_status_checks: z.array(required).min(1),
    }).parse(rule.parameters).required_status_checks;
  });
  return { checks, workflows: rules.some((rule) => rule.type === "workflows") };
}

export const classicRule = z
  .strictObject({
    requiresStatusChecks: z.boolean(),
    requiredStatusChecks: z
      .array(
        z.strictObject({
          context: z.string().min(1),
          app: z.strictObject({ databaseId: id }).nullable(),
        }),
      )
      .nullable(),
  })
  .nullable();

export function obligations(classic: z.infer<typeof classicRule>) {
  const rules = requirements();
  if (classic?.requiresStatusChecks) {
    if (!classic.requiredStatusChecks?.length) throw Error();
    for (const check of classic.requiredStatusChecks)
      rules.checks.push({
        context: check.context,
        integration_id: check.app?.databaseId,
      });
  }
  const keys = rules.checks.map((check) =>
    fingerprint(["required", check.context, check.integration_id]),
  );
  if (rules.workflows) keys.push(fingerprint(["required-workflows"]));
  return { ...rules, keys: keys.sort() };
}

function fingerprint(fields: unknown[]) {
  return new Bun.CryptoHasher("sha256")
    .update(JSON.stringify(fields))
    .digest("hex");
}

function report({ id, status, conclusion }: z.infer<typeof outcome>) {
  return { id, status, conclusion };
}

export function observeCI(
  path: string,
  branch: string,
  candidate: string,
  number: number,
  rules: ReturnType<typeof obligations>,
  prior: string[],
  seen: string[],
  checkpoint: (evidence: z.infer<typeof hosted>) => void,
): z.infer<typeof hosted> {
  const expected = [...rules.keys];
  const observed: string[] = [];
  const inventory: z.infer<typeof hosted> = {
    result: "unverified",
    expected: prior,
    seen,
    runs: [],
    checks: [],
    statuses: [],
  };
  // Each inventory can introduce an obligation even if the next request fails.
  function remember() {
    inventory.expected = [...new Set([...prior, ...expected])];
    inventory.seen = [...new Set([...seen, ...observed])];
    checkpoint(inventory);
  }
  remember();
  const workflows = githubFields({
    total_count: count,
    workflows: z.array(
      githubFields({
        id,
        state: z.enum([
          "active",
          "deleted",
          "disabled_fork",
          "disabled_inactivity",
          "disabled_manually",
        ]),
      }),
    ),
  }).parse(api(repo + "/actions/workflows?per_page=100"));
  const active = workflows.workflows.filter((w) => w.state === "active");
  expected.push(...active.map((w) => fingerprint(["workflow", w.id])));
  remember();
  const atHead = { ...outcome.shape, head_sha: z.literal(candidate) };
  const runs = githubFields({
    total_count: count,
    workflow_runs: z.array(
      githubFields({
        ...atHead,
        workflow_id: id,
        head_branch: z.string().nullable(),
        event: z.string(),
        pull_requests: z.array(githubFields({ number: id })),
      }),
    ),
  }).parse(api(repo + "/actions/runs?head_sha=" + candidate + "&per_page=100"));
  const relevant = runs.workflow_runs.filter(
    (run) =>
      run.head_branch === branch &&
      (run.event === "push" ||
        (run.event === "pull_request" &&
          run.pull_requests.some((pr) => pr.number === number))),
  );
  expected.push(
    ...relevant.map((r) => fingerprint(["run", r.workflow_id, r.event])),
  );
  observed.push(...runs.workflow_runs.map((r) => "run-" + r.id));
  inventory.runs = relevant.map(report);
  remember();
  const commit = repo + "/commits/" + candidate;
  const checks = githubFields({
    total_count: count,
    check_runs: z.array(
      githubFields({
        ...atHead,
        name: z.string().min(1),
        app: githubFields({ id }).nullable(),
      }),
    ),
  }).parse(api(commit + "/check-runs?per_page=100"));
  expected.push(
    ...checks.check_runs.map((c) => fingerprint(["check", c.name, c.app?.id])),
  );
  observed.push(...checks.check_runs.map((c) => "check-" + c.id));
  inventory.checks = checks.check_runs.map(report);
  remember();
  const statuses = githubFields({
    total_count: count,
    sha: z.literal(candidate),
    statuses: z.array(
      githubFields({ ...status.shape, context: z.string().min(1) }),
    ),
  }).parse(api(commit + "/status?per_page=100"));
  expected.push(
    ...statuses.statuses.map((s) => fingerprint(["status", s.context])),
  );
  inventory.statuses = statuses.statuses.map(({ id, state }) => ({
    id,
    state,
  }));
  remember();
  // The pilot cannot verify truncated inventories or required organization workflows.
  if (
    workflows.total_count !== workflows.workflows.length ||
    runs.total_count !== runs.workflow_runs.length ||
    checks.total_count !== checks.check_runs.length ||
    statuses.total_count !== statuses.statuses.length
  )
    throw Error();
  const requiredMissing = rules.checks.some((rule) => {
    const app = rule.integration_id;
    return (
      !checks.check_runs.some(
        (check) =>
          check.name === rule.context &&
          (!app || app === -1 || check.app?.id === app),
      ) &&
      !(
        (!app || app === -1) &&
        statuses.statuses.some((row) => row.context === rule.context)
      )
    );
  });
  const records = [...relevant, ...checks.check_runs];
  const missing =
    relevant.length !== runs.workflow_runs.length ||
    seen.some((id) => !observed.includes(id)) ||
    rules.workflows ||
    requiredMissing ||
    prior.some((key) => !expected.includes(key)) ||
    active.some((w) => !relevant.some((r) => r.workflow_id === w.id)) ||
    (relevant.length === 0 &&
      Boolean(
        git(
          path,
          "ls-tree",
          "-r",
          "--name-only",
          candidate,
          "--",
          ".github/workflows",
        ),
      ));
  function result(): z.infer<typeof hosted>["result"] {
    if (
      records.some(
        (r) => r.conclusion !== null && r.conclusion !== "success",
      ) ||
      statuses.statuses.some(
        (s) => s.state === "failure" || s.state === "error",
      )
    )
      return "failed";
    if (missing) return "missing";
    if (
      records.some((r) => r.status !== "completed") ||
      statuses.statuses.some((s) => s.state === "pending")
    )
      return "pending";
    if (!records.length && !statuses.statuses.length) return "unavailable";
    return "passed";
  }
  return hosted.parse({ ...inventory, result: result() });
}
