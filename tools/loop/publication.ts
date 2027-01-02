import { hosted, observeCI } from "./hosted";
import { z } from "zod";
import { project, guard } from "./authority";
import { destination, git, writeGit, verifyTree, runCommand } from "./worktree";
import { verifyContents } from "./review";
import { api, githubFields, graphql } from "./github";
import type { Checkpoint } from "./implementation";

const repo = "repos/" + project.repository;
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const number = z.int().positive();
const node = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const revision = { candidate: sha, body: hash };
const previous = z.strictObject({
  body: hash,
  expected: hosted.shape.expected,
});
const pending = z
  .strictObject({
    ...revision,
    stage: z.enum(["pushing", "pushed", "creating", "updating"]),
    ci: z.never().optional(),
    number: number.optional(),
    node: node.optional(),
    previous: previous.optional(),
  })
  .refine((state) => {
    const updating = state.previous !== undefined;
    return (
      updating === (state.number !== undefined) &&
      updating === (state.node !== undefined) &&
      (state.stage !== "creating" || !updating) &&
      (state.stage !== "updating" || updating)
    );
  });
export const publication = z.discriminatedUnion("stage", [
  pending,
  z.strictObject({
    ...revision,
    stage: z.literal("draft"),
    number,
    node,
    ci: hosted.optional(),
    previous: previous.optional(),
  }),
  z.strictObject({
    ...revision,
    stage: z.enum(["marking", "ready"]),
    number,
    node,
    ci: hosted,
    previous: z.never().optional(),
  }),
]);
export type Publication = z.infer<typeof publication>;
type Context = {
  target: string;
  record: { issue: number; id: string; account: string; revision: string };
  current: Checkpoint;
  authorize: () => void;
  save: (state: Publication) => Checkpoint;
};

export function checkBranchAccess(branch: string) {
  const [owner, name] = project.repository.split("/");
  const result = z
    .strictObject({
      data: z.strictObject({
        repository: z.strictObject({
          nameWithOwner: z.literal(project.repository),
          viewerPermission: z.enum(["ADMIN", "MAINTAIN", "WRITE"]),
          defaultBranchRef: z.strictObject({ name: z.string().min(1) }),
          branchProtectionRules: z.strictObject({
            pageInfo: z.strictObject({ hasNextPage: z.literal(false) }),
            nodes: z.array(z.strictObject({ pattern: z.string().min(1) })),
          }),
        }),
      }),
    })
    .parse(
      graphql(`query { repository(owner:"${owner}",name:"${name}") {
    nameWithOwner viewerPermission defaultBranchRef { name }
    branchProtectionRules(first:100) { pageInfo { hasNextPage } nodes { pattern } }
  } }`),
    ).data.repository;
  // Do not guess whether a classic fnmatch pattern protects a future ref.
  if (
    result.defaultBranchRef.name === branch ||
    result.branchProtectionRules.nodes.some(
      ({ pattern }) => pattern === branch || /[*?\\[\]]/.test(pattern),
    )
  )
    throw Error();
  z.array(z.array(z.never()))
    .min(1)
    .parse(api(repo + "/rules/branches/" + encodeURIComponent(branch), true));
}

const credentials = [
  "-c",
  "credential.helper=",
  "-c",
  "credential.helper=!gh auth git-credential",
];

function remote(target: string, branch: string) {
  const ref = "refs/heads/" + branch;
  const line = git(
    target,
    ...credentials,
    "ls-remote",
    "--refs",
    "origin",
    ref,
  );
  if (!line) return;
  const [revision, name, ...other] = line.split("\t");
  if (name !== ref || other.length) throw Error();
  return sha.parse(revision);
}

const title = (issue: number) => "Supervised implementation of #" + issue;
function summary(current: Checkpoint, base: string) {
  const { candidate, review, evidence } = current;
  if (
    !evidence ||
    evidence.gaps.length ||
    review?.result !== "passed" ||
    current.feedback
  )
    throw Error();
  return [
    "## Summary",
    "Reviewed " + base + " → " + candidate,
    "## Evidence",
    "Acceptance by criterion in issue order",
    ...evidence.acceptance.map(
      (result, index) => "- " + (index + 1) + ". " + result,
    ),
    "Local validation in approved policy order",
    ...review.checks.map(
      (check, index) =>
        "- " +
        (index + 1) +
        ". " +
        check.result +
        " (criteria " +
        check.criteria.join(", ") +
        ")",
    ),
    "Independent standards and specification reviews passed.",
    "Reproduce in the isolated checkout at the candidate SHA. Run each available approved local check with /bin/sh, its policy path, the base SHA and the candidate SHA, in that order. Compare the reported criterion numbers and revisions.",
    "## Merge Danger",
    "Only local evidence is summarized here. Checks marked unavailable were omitted. Hosted results and required GitHub approvals must be verified separately. Human merge approval is required.",
  ].join("\n");
}

function pulls(branch: string) {
  const owner = project.repository.split("/")[0];
  return z
    .array(z.array(z.unknown()))
    .min(1)
    .parse(
      api(
        repo +
          "/pulls?state=all&head=" +
          owner +
          "%3A" +
          encodeURIComponent(branch),
        true,
      ),
    )
    .flat();
}

export function verifyUnpublished(
  target: string,
  branch: string,
  candidate: string,
  base: string,
): void {
  const refs = git(target, ...credentials, "ls-remote", "origin").split("\n");
  if (!refs.includes(base + "\trefs/heads/" + project.base)) throw Error();
  for (const line of refs) {
    const [oid, name] = z
      .tuple([sha, z.string().min(1)])
      .parse(line.split("\t"));
    if (oid === candidate || name === "refs/heads/" + branch) throw Error();
  }
  if (pulls(branch).length) throw Error();
}

function digest(body: string) {
  return new Bun.CryptoHasher("sha256").update(body).digest("hex");
}

export function identify(
  value: unknown,
  record: Context["record"],
  state: Publication,
  merged = false,
) {
  const repository = githubFields({ full_name: z.literal(project.repository) });
  const advancing = state.stage === "pushing" || state.stage === "pushed";
  const ready = state.stage === "marking" || state.stage === "ready";
  const pr = githubFields({
    number,
    node_id: node,
    state: z.literal(merged ? "closed" : "open"),
    draft: z.literal(!ready),
    title: z.literal(title(record.issue)),
    body: z.string(),
    user: githubFields({ login: z.literal(record.account) }),
    head: githubFields({
      repo: repository,
      ref: z.literal(destination(record.id).branch),
      sha: z.literal(state.candidate),
    }),
    base: githubFields({
      repo: repository,
      ref: z.literal(project.base),
      sha: merged ? sha : z.literal(record.revision),
    }),
  }).parse(value);
  if (
    state.stage !== "creating" &&
    (state.number !== pr.number || state.node !== pr.node_id)
  )
    throw Error();
  if (digest(pr.body) !== (advancing ? state.previous?.body : state.body))
    throw Error();
  if (advancing) return { ...state, stage: "pushed" as const };
  return publication.parse({
    ...state,
    stage: pr.draft ? "draft" : "ready",
    number: pr.number,
    node: pr.node_id,
  });
}

export function reconcilePublication(
  target: string,
  record: Context["record"],
  state: Publication,
): Publication {
  const { branch } = destination(record.id);
  if (remote(target, branch) !== state.candidate) throw Error();
  const matches = pulls(branch);
  if (
    (state.stage === "pushing" || state.stage === "pushed") &&
    !state.number
  ) {
    if (matches.length) throw Error();
    return { ...state, stage: "pushed" };
  }
  if (matches.length !== 1) throw Error();
  return identify(matches[0], record, state);
}

export function verifyCandidate(
  target: string,
  id: string,
  current: Checkpoint,
) {
  const { path, branch } = destination(id);
  if (git(target, "for-each-ref", "--format=%(refname)", "refs/replace"))
    throw Error();
  verifyTree(target, path, "refs/heads/" + branch, current.candidate);
  verifyContents(path, current.candidate);
  if (git(path, "rev-parse", "HEAD^{tree}") !== current.tree) throw Error();
}

export function publish(ctx: Context): Checkpoint {
  const { record, current, target, authorize, save } = ctx;
  const { branch, path } = destination(record.id);
  const { candidate } = current;
  const body = summary(current, record.revision);
  function verify() {
    checkBranchAccess(branch);
    authorize();
    verifyCandidate(target, record.id, current);
    guard();
  }
  let state = current.publication;
  if (!state || state.candidate !== candidate) {
    const intent: Publication = {
      stage: "pushing",
      candidate,
      body: digest(body),
    };
    if (state) {
      if (state.ci?.result !== "failed" || !state.number || !state.node)
        throw Error();
      // A late failure needs a maintainer to restore the draft before a correction.
      reconcilePublication(target, record, {
        ...state,
        stage: "draft",
        number: state.number,
        node: state.node,
      });
      git(path, "merge-base", "--is-ancestor", state.candidate, candidate);
      intent.number = state.number;
      intent.node = state.node;
      intent.previous = {
        body: state.body,
        expected: state.ci.expected,
      };
    } else if (remote(target, branch) || pulls(branch).length) throw Error();
    verify();
    state = intent;
    save(state);
    writeGit(
      target,
      ...credentials,
      "push",
      "--no-follow-tags",
      "--recurse-submodules=no",
      "origin",
      candidate + ":refs/heads/" + branch,
    );
  }
  if (state.body !== digest(body)) throw Error();
  state = reconcilePublication(target, record, state);
  if (state.stage === "pushed") {
    save(state);
    verify();
    reconcilePublication(target, record, state);
    state = { ...state, stage: state.number ? "updating" : "creating" };
    save(state);
    guard();
    const request = state.number
      ? ["PATCH", repo + "/pulls/" + state.number]
      : [
          "POST",
          repo + "/pulls",
          "-f",
          "head=" + branch,
          "-f",
          "base=" + project.base,
          "-F",
          "draft=true",
          "-f",
          "title=" + title(record.issue),
        ];
    const result = runCommand([
      "gh",
      "api",
      "--hostname",
      "github.com",
      "--method",
      ...request,
      "-f",
      "body=" + body,
    ]);
    state = identify(JSON.parse(result), record, state);
    save(state);
    state = reconcilePublication(target, record, state);
  }
  if (state.stage !== "draft" && state.stage !== "ready") throw Error();
  // A prior successful poll is historical until every hosted read succeeds again.
  if (state.ci) save({ ...state, ci: { ...state.ci, result: "unverified" } });
  checkBranchAccess(branch);
  const pull = state;
  const ci = observeCI(
    path,
    branch,
    candidate,
    state.number,
    verify,
    state.ci?.expected ?? state.previous?.expected ?? [],
    state.ci?.seen ?? [],
    (evidence) => save({ ...pull, previous: undefined, ci: evidence }),
  );
  state = { ...state, previous: undefined, ci };
  if (ci.result === "failed") return save(state);
  state = reconcilePublication(target, record, state);
  if (
    state.stage === "draft" &&
    (ci.result === "unavailable" || ci.result === "passed")
  ) {
    const marking = publication.parse({ ...state, stage: "marking" });
    save(marking);
    guard();
    runCommand([
      "gh",
      "api",
      "--hostname",
      "github.com",
      "graphql",
      "-f",
      `query=mutation { markPullRequestReadyForReview(input:{pullRequestId:"${state.node}"}) { pullRequest { id isDraft } } }`,
    ]);
    state = reconcilePublication(target, record, marking);
  }
  return save(state);
}
