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
  type Publication,
} from "./publication";
import { reviewPolicy, verifyContents, validate } from "./review";
import {
  destination,
  git,
  runCommand,
  verifyTree,
  fetchBase,
  writeGit,
} from "./worktree";

type Context = {
  record: { id: string; revision: string; account: string };
  current: Checkpoint;
  target: string;
  args: string[];
  policy: z.infer<typeof reviewPolicy>;
  seconds: number;
  authorize: () => void;
  refresh: (state: Ready) => void;
  observe: (summary?: string) => {
    tip: string;
    closed: boolean;
    comment: number | undefined;
  };
  save: (state: z.infer<typeof integration>) => Checkpoint;
};
type Ready = Extract<Publication, { stage: "ready" | "marking" }>;
const repo = "repos/" + project.repository;
const sha = z.string().regex(/^[a-f0-9]{40}$/);

function pull(ctx: Pick<Context, "record">, pr: Ready) {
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
      id baseRefOid headRefOid mergeable mergeStateStatus isMergeQueueEnabled reviewDecision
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
    if (issue.closed || issue.tip !== record.revision) throw Error();
    checkBranchAccess(branch);
    if (git(target, "for-each-ref", "--format=%(refname)", "refs/replace"))
      throw Error();
    verifyTree(target, path, "refs/heads/" + branch, pr.candidate);
    verifyContents(path, pr.candidate);
    if (git(path, "rev-parse", "HEAD^{tree}") !== current.tree) throw Error();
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

function ready(ctx: Pick<Context, "current">) {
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
type Observation = Pick<Context, "current" | "record" | "observe">;
function summary(pr: Ready, state: State) {
  if (!state.revision || !state.checks?.length) throw Error();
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
      project.issue +
      " as completed after reproducing the reviewed checks on the integrated revision.",
  ].join("\n");
}

// Reconcile only the effect named by the persisted intent. Absence of the
// effect is ambiguous, including after a timeout. Never send it again.
export function reconcileIntegration(ctx: Observation): State {
  const pr = ready(ctx);
  const state = ctx.current.integration;
  if (!state) throw Error();
  const revision = pull(ctx, pr);
  if (!revision || (state.revision && revision !== state.revision))
    throw Error();
  const posted = state.stage === "commenting" || !!state.comment;
  const issue = ctx.observe(posted ? summary(pr, state) : undefined);
  if (
    issue.tip !== revision ||
    (posted && !issue.comment) ||
    (state.comment && state.comment !== issue.comment)
  )
    throw Error();
  if (state.stage === "closing" || state.stage === "done") {
    if (!issue.closed) throw Error();
    return { ...state, stage: "done" };
  }
  if (issue.closed) throw Error();
  if (state.stage === "merging") return { stage: "merged", revision };
  if (state.stage === "commenting")
    return { ...state, stage: "commented", comment: issue.comment };
  if (state.stage === "reopening") return { ...state, stage: "regression" };
  return state;
}

async function verify(ctx: Context, revision: string, recheck = false) {
  const { target, record, current } = ctx;
  const path = join(
    dirname(destination(record.id).path),
    recheck ? "recheck" : "integrated",
  );
  ctx.authorize();
  if (!recheck) ctx.save({ stage: "checking", revision });
  if (git(target, "for-each-ref", "--format=%(refname)", "refs/replace"))
    throw Error();
  fetchBase(target, project.base, revision);
  if (
    git(target, "show", "-s", "--format=%P %T", revision) !==
    [record.revision, current.candidate, current.tree].join(" ")
  )
    throw Error();
  if (!lstatSync(path, { throwIfNoEntry: false }))
    writeGit(target, "worktree", "add", "--detach", path, revision);
  function clean() {
    verifyTree(target, path, null, revision);
    verifyContents(path, revision);
  }
  clean();
  const start = Date.now();
  const remaining = () =>
    ctx.seconds * 1000 - current.elapsedMs - (Date.now() - start);
  const checks = [];
  for (const check of ctx.policy.checks) {
    if (remaining() <= 0) throw Error();
    checks.push(
      await validate(
        { path, base: record.revision, candidate: revision },
        check,
        remaining,
      ),
    );
  }
  clean();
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
  const issue = repo + "/issues/" + project.issue;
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
  return reconcileIntegration({
    ...ctx,
    current: { ...ctx.current, integration: state },
  });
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
  const reconcile = (value: State) =>
    reconcileIntegration({
      ...ctx,
      current: { ...current, integration: value },
    });
  state = reconcile(state);
  if (regression) {
    const checks = await verify(ctx, sha.parse(state.revision), true);
    // A nonzero process exit, outage or malformed response never certifies a regression.
    if (
      !checks.some(
        (check, index) =>
          check.result === "regression" &&
          current.review?.checks[index]?.result === "passed",
      )
    )
      throw Error();
    reconcile(state);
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
    const checks = await verify(ctx, revision);
    if (JSON.stringify(checks) !== JSON.stringify(current.review?.checks))
      return ctx.save({ stage: "failed", revision, checks });
    const checked: State = { stage: "commenting", revision, checks };
    reconcile(state);
    state = update(ctx, checked, "POST", "-f", "body=" + summary(pr, checked));
  }
  if (state.stage === "commented") {
    ctx.save(state);
    reconcile(state);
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
