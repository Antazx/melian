import type { Handoff } from "./handoff";
import { z } from "zod";
import { lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import { guard, project } from "./authority";
import { api, githubFields, graphql } from "./github";
import { observeCI, hosted } from "./hosted";
import type { Checkpoint, integration } from "./implementation";
import {
  checkBranchAccess,
  identify,
  reconcilePublication,
  verifyCandidate,
  type Publication,
} from "./publication";
import { reviewPolicy, verifyContents, validate } from "./review";
import {
  destination,
  recordOwnership,
  git,
  runCommand,
  verifyTree,
  fetchBase,
  writeGit,
} from "./worktree";

export class IntegrationBudgetExceeded extends Error {}

type Context = {
  record: { issue: number; id: string; revision: string; account: string };
  current: Checkpoint;
  target: string;
  args: string[];
  policy: z.infer<typeof reviewPolicy>;
  handoff: Handoff | undefined;
  seconds: number;
  authorize: () => void;
  refresh: (state: Ready) => void;
  observe: (summary?: string) => {
    tip: string;
    closedAt: string | undefined;
    comment: number | undefined;
  };
  save: (state: State, startedAt?: number) => Checkpoint;
};
type Ready = Extract<Publication, { stage: "ready" | "marking" }>;
const repo = "repos/" + project.repository;
const sha = z.string().regex(/^[a-f0-9]{40}$/);

export function pull(ctx: Pick<Context, "record">, pr: Ready) {
  const raw = api(repo + "/pulls/" + pr.number);
  const observed = githubFields({
    merged: z.boolean(),
    merge_commit_sha: sha.nullable(),
  }).parse(raw);
  identify(raw, ctx.record, pr, observed.merged);
  return observed.merged ? sha.parse(observed.merge_commit_sha) : undefined;
}

// Include all opinionated reviews. A missing decision is valid only when
// GitHub reports a clean, mergeable PR without any requested changes.
function gate(ctx: Context, pr: Ready) {
  const [owner, name] = project.repository.split("/");
  return z
    .strictObject({
      data: z.strictObject({
        repository: z.strictObject({
          nameWithOwner: z.literal(project.repository),
          mergeCommitAllowed: z.literal(true),
          viewerPermission: z.enum(["ADMIN", "MAINTAIN", "WRITE"]),
          pullRequest: z.strictObject({
            id: z.literal(pr.node),
            baseRefName: z.literal(project.base),
            headRefName: z.literal(destination(ctx.record.id).branch),
            baseRefOid: z.literal(ctx.record.revision),
            headRefOid: z.literal(pr.candidate),
            mergeable: z.literal("MERGEABLE"),
            mergeStateStatus: z.literal("CLEAN"),
            isMergeQueueEnabled: z.literal(false),
            reviewDecision: z.literal("APPROVED").nullable(),
            latestOpinionatedReviews: z.strictObject({
              pageInfo: z.strictObject({ hasNextPage: z.literal(false) }),
              nodes: z.array(
                z.strictObject({
                  id: z.string(),
                  state: z.literal("APPROVED"),
                  commit: z.strictObject({ oid: z.literal(pr.candidate) }),
                }),
              ),
            }),
          }),
        }),
      }),
    })
    .parse(
      graphql(`query Integration { repository(owner:"${owner}",name:"${name}") {
    nameWithOwner viewerPermission mergeCommitAllowed
    pullRequest(number:${pr.number}) {
      id baseRefName headRefName baseRefOid headRefOid mergeable mergeStateStatus isMergeQueueEnabled reviewDecision
      latestOpinionatedReviews(first:100) { pageInfo { hasNextPage } nodes { id state commit { oid } } }
    }
  } }`),
    );
}

function merge(ctx: Context, pr: Ready) {
  const { record, current, target } = ctx;
  const { path, branch } = destination(record.id);
  if (current.integration || !ctx.args.length) throw Error();
  const before = gate(ctx, pr);
  function verify() {
    const issue = ctx.observe();
    if (issue.closedAt || issue.tip !== record.revision) throw Error();
    checkBranchAccess(branch);
    verifyCandidate(target, record.id, current);
    reconcilePublication(target, record, pr);
  }
  const fresh = observeCI(
    path,
    branch,
    pr.candidate,
    pr.number,
    verify,
    pr.ci.expected,
    pr.ci.seen,
    (ci) => ctx.refresh({ ...pr, ci }),
  );
  const observed = hosted.parse(fresh);
  ctx.refresh({ ...pr, ci: observed });
  if (JSON.stringify(observed) !== JSON.stringify(pr.ci)) throw Error();
  if (JSON.stringify(gate(ctx, pr)) !== JSON.stringify(before)) throw Error();
  ctx.authorize();
  ctx.save({ stage: "merging" });
  guard();
  const output = runCommand([
    "gh",
    "api",
    "--hostname",
    "github.com",
    "--method",
    "PUT",
    repo + "/pulls/" + pr.number + "/merge",
    "-f",
    "sha=" + pr.candidate,
    "-f",
    "merge_method=merge",
  ]);
  return githubFields({ merged: z.literal(true), sha }).parse(
    JSON.parse(output),
  ).sha;
}

export function ready(ctx: Pick<Context, "current">) {
  const { current } = ctx;
  const pr = current.publication;
  if (
    !pr ||
    pr.stage !== "ready" ||
    !["passed", "unavailable"].includes(pr.ci.result) ||
    current.review?.result !== "passed" ||
    current.candidate !== pr.candidate ||
    !(current.reason === "publication" || current.reason === "integration")
  )
    throw Error();
  return pr;
}

type State = z.infer<typeof integration>;
type Observation = Pick<Context, "current" | "record" | "observe" | "save">;
function summary(pr: Ready, state: State, ticket: number) {
  if (!("checks" in state)) throw Error();
  return [
    "Acceptance verified on " +
      project.base +
      " at " +
      state.revision +
      " after PR #" +
      pr.number +
      " (" +
      pr.candidate +
      ").",
    "Independent standards and specification reviews passed. Hosted CI on candidate: " +
      pr.ci.result +
      ".",
    ...state.checks.map(
      (check) =>
        "Criteria " + check.criteria.join(", ") + ": " + check.result + ".",
    ),
    "Closing #" +
      ticket +
      " as completed after reproducing the reviewed checks on the integrated revision.",
  ].join("\n");
}

// Reconcile only the effect named by the persisted intent. Absence of the
// effect is ambiguous, including after a timeout. Never send it again.
export function reconcileIntegration(
  ctx: Observation,
  state = ctx.current.integration,
  checkCI = true,
): State | undefined {
  const pr = ready(ctx);
  const revision = pull(ctx, pr);
  if (!state && !revision) return;
  if (!revision || (state?.revision && revision !== state.revision))
    throw Error();
  const prior: State = state ?? { stage: "merged", revision };
  const comment = "comment" in prior ? prior.comment : undefined;
  const posted = prior.stage === "commenting" || !!comment;
  function verify() {
    const issue = ctx.observe(
      posted ? summary(pr, prior, ctx.record.issue) : undefined,
    );
    if (
      issue.tip !== revision ||
      (posted && !issue.comment) ||
      (comment && comment !== issue.comment)
    )
      throw Error();
    if (prior.stage === "closing" || prior.stage === "done") {
      if (
        !issue.closedAt ||
        (prior.stage === "done" && prior.closedAt !== issue.closedAt)
      )
        throw Error();
      return { ...prior, stage: "done" as const, closedAt: issue.closedAt };
    }
    if (issue.closedAt) throw Error();
    if (prior.stage === "merging")
      return { ...prior, stage: "merged" as const, revision };
    if (prior.stage === "commenting")
      return {
        ...prior,
        stage: "commented" as const,
        comment: z.int().positive().parse(issue.comment),
      };
    if (prior.stage === "reopening")
      return { ...prior, stage: "regression" as const };
    return prior;
  }
  // Reopening follows a confirmed local regression. Late hosted failures
  // must not prevent observing that corrective action.
  if (checkCI && prior.stage !== "reopening" && prior.stage !== "regression") {
    const inventory = prior.ci ?? pr.ci;
    if (prior.stage === "done")
      ctx.save({ ...prior, ci: { ...inventory, result: "unverified" } });
    const { path, branch } = destination(ctx.record.id);
    // Keep new obligations even when a subsequent read fails. Never replace
    // the approved inventory or forget a pending write while reconciling.
    const fresh = hosted.parse(
      observeCI(
        path,
        branch,
        pr.candidate,
        pr.number,
        () => {
          if (pull(ctx, pr) !== revision) throw Error();
        },
        inventory.expected,
        inventory.seen,
        (ci) => ctx.save({ ...prior, ci }),
        pr.ci.runs.map((run) => run.id),
      ),
    );
    if (JSON.stringify(fresh) !== JSON.stringify(pr.ci)) {
      ctx.save({ ...prior, ci: fresh });
      throw Error();
    }
    return { ...verify(), ci: fresh };
  }
  return verify();
}

async function verify(ctx: Context, previous: State) {
  const revision = sha.parse(previous.revision);
  const recheck = previous.stage === "done" || previous.stage === "failed";
  ctx.authorize();
  const start = Date.now();
  const running: State = recheck
    ? previous
    : { stage: "checking", revision, ci: previous.ci };
  const spent = ctx.save(running, start).elapsedMs;
  const remaining = () => ctx.seconds * 1000 - spent - (Date.now() - start);
  try {
    if (remaining() <= 0) throw new IntegrationBudgetExceeded();
    return await checkMerge(ctx, revision, recheck, remaining);
  } finally {
    ctx.save(previous);
  }
}

async function checkMerge(
  ctx: Context,
  revision: string,
  recheck: boolean,
  remaining: () => number,
) {
  const { target, record, current } = ctx;
  const path = join(
    dirname(destination(record.id).path),
    recheck ? "recheck" : "integrated",
  );
  if (git(target, "for-each-ref", "--format=%(refname)", "refs/replace"))
    throw Error();
  fetchBase(target, project.base, revision);
  if (
    git(target, "show", "-s", "--format=%P %T", revision) !==
    [record.revision, current.candidate, current.tree].join(" ")
  )
    throw Error();
  if (!lstatSync(path, { throwIfNoEntry: false })) {
    writeGit(target, "worktree", "add", "--detach", path, revision);
    recordOwnership(target, path);
  }
  function clean() {
    verifyTree(target, path, null, revision);
    verifyContents(path, revision);
  }
  clean();
  const checks = [];
  for (const check of ctx.policy.checks) {
    if (remaining() <= 0) throw new IntegrationBudgetExceeded();
    checks.push(
      await validate(
        {
          path,
          base: record.revision,
          candidate: revision,
          handoff: ctx.handoff,
        },
        check,
        remaining,
      ),
    );
  }
  clean();
  if (remaining() <= 0) throw new IntegrationBudgetExceeded();
  return checks;
}

function update(
  ctx: Context,
  state: State,
  method: "POST" | "PATCH",
  ...fields: string[]
) {
  ctx.authorize();
  ctx.save(state);
  guard();
  const issue = repo + "/issues/" + ctx.record.issue;
  runCommand([
    "gh",
    "api",
    "--hostname",
    "github.com",
    "--method",
    method,
    method === "POST" ? issue + "/comments" : issue,
    ...fields,
  ]);
  const result = reconcileIntegration(ctx, state, false);
  if (!result) throw Error();
  return result;
}

export async function integrate(ctx: Context) {
  const { current, record, args } = ctx;
  const pr = ready(ctx);
  const regression = args[0] === "--confirm-regression";
  if (regression) {
    if (
      args.length !== 2 ||
      !current.integration?.revision ||
      args[1] !== current.integration.revision ||
      !["done", "failed"].includes(current.integration.stage)
    )
      throw Error();
  } else if (
    args.length &&
    JSON.stringify(args) !==
      JSON.stringify([
        "--approve-merge",
        String(pr.number),
        record.revision,
        pr.candidate,
      ])
  )
    throw Error();
  let state = current.integration;
  if (!state) {
    const revision = pull(ctx, pr) ?? merge(ctx, pr);
    state = { stage: "merged", revision };
  }
  // Approval and recovery require current CI. Explicit regression diagnosis
  // still verifies the PR, closure, operator and exact revision.
  const observed = reconcileIntegration(ctx, state, !regression);
  if (!observed) throw Error();
  state = observed;
  if (regression) {
    if (state.stage !== "done" && state.stage !== "failed") throw Error();
    const checks = await verify(ctx, state);
    // A nonzero process exit, outage or malformed response never certifies a regression.
    if (
      !checks.some(
        (check, index) =>
          check.result === "regression" &&
          current.review?.checks[index]?.result === "passed",
      )
    )
      throw Error();
    reconcileIntegration(ctx, state, false);
    if (state.stage === "failed")
      return ctx.save({ ...state, stage: "regression", regression: checks });
    const reopened = update(
      ctx,
      { ...state, stage: "reopening", regression: checks },
      "PATCH",
      "-f",
      "state=open",
      "-f",
      "state_reason=reopened",
    );
    return ctx.save(reopened);
  }
  if (state.stage === "merged" || state.stage === "checking") {
    const revision = sha.parse(state.revision);
    ctx.save(state);
    const checks = await verify(ctx, state);
    if (JSON.stringify(checks) !== JSON.stringify(current.review?.checks))
      return ctx.save({ ...state, stage: "failed", revision, checks });
    const checked: State = { ...state, stage: "commenting", revision, checks };
    reconcileIntegration(ctx, state);
    state = update(
      ctx,
      checked,
      "POST",
      "-f",
      "body=" + summary(pr, checked, record.issue),
    );
  }
  if (state.stage === "commented") {
    ctx.save(state);
    reconcileIntegration(ctx, state);
    state = update(
      ctx,
      { ...state, stage: "closing" },
      "PATCH",
      "-f",
      "state=closed",
      "-f",
      "state_reason=completed",
    );
  }
  return ctx.save(state);
}
