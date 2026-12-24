// Process boundary for the publication tests. Never call the real gh.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { z } from "zod";

const home = homedir();
const file = (name: string) => join(home, name);
const read = (name: string): unknown =>
  JSON.parse(readFileSync(file(name), "utf8"));
const [method, route, ...fields] = process.argv.slice(2);
const repo = "repos/Antazx/melian";
const repository = { full_name: "Antazx/melian" };
function value(key: string) {
  return z
    .string()
    .parse(
      fields.find((item) => item.startsWith(key + "="))?.slice(key.length + 1),
    );
}
function respond(data: unknown): never {
  console.log(JSON.stringify(data));
  process.exit(0);
}
function revision(branch: string) {
  const result = Bun.spawnSync([
    "/usr/bin/git",
    "-C",
    file("remote"),
    "rev-parse",
    branch,
  ]);
  if (result.exitCode) throw Error();
  return result.stdout.toString().trim();
}
function pull() {
  const pr = z
    .looseObject({
      merged: z.boolean().optional(),
      head: z.looseObject({ ref: z.string() }),
    })
    .parse(read("pr"));
  return { ...pr, head: { ...pr.head, sha: revision(pr.head.ref) } };
}
function write(pr: unknown) {
  writeFileSync(file("pr"), JSON.stringify(pr));
  if (existsSync(file("interrupt-pr"))) process.kill(process.ppid, "SIGKILL");
  respond(pr);
}
if (method === "GET" && route?.startsWith(repo + "/pulls?state=all&head=")) {
  respond([existsSync(file("pr")) ? [pull()] : []]);
}
if (
  method === "POST" &&
  route === repo + "/pulls" &&
  value("draft") === "true"
) {
  const branch = value("head");
  write({
    number: 42,
    node_id: "PR_42",
    state: "open",
    draft: true,
    user: { login: "operator" },
    title: value("title"),
    body: value("body"),
    head: { ref: branch, sha: revision(branch), repo: repository },
    base: { ref: value("base"), sha: revision("develop"), repo: repository },
  });
}
if (method === "PATCH" && route === repo + "/pulls/42") {
  write({ ...pull(), body: value("body") });
}
const marked = (name: string) => existsSync(file(name));
if (
  method === "mutation" &&
  fields.join(" ").includes("markPullRequestReadyForReview") &&
  fields.join(" ").includes("PR_42")
) {
  writeFileSync(file("pr"), JSON.stringify({ ...pull(), draft: false }));
  if (marked("interrupt-ready")) process.kill(process.ppid, "SIGKILL");
  respond({
    data: {
      markPullRequestReadyForReview: {
        pullRequest: { id: "PR_42", isDraft: false },
      },
    },
  });
}
if (method === "POST" && route === repo + "/issues/3/comments") {
  const comments = z.array(z.array(z.unknown())).parse(read("reply-4"));
  const comment = { body: value("body"), id: 71, user: { login: "operator" } };
  comments.push([comment]);
  writeFileSync(file("reply-4"), JSON.stringify(comments));
  if (marked("interrupt-comment")) process.kill(process.ppid, "SIGKILL");
  respond(comment);
}
if (method === "PATCH" && route === repo + "/issues/3") {
  const ticket = {
    ...z.looseObject({}).parse(read("ticket")),
    state: value("state"),
    state_reason: value("state_reason"),
    closed_by:
      value("state") === "closed"
        ? { login: marked("foreign-close") ? "other" : "operator" }
        : null,
    closed_at: value("state") === "closed" ? new Date().toISOString() : null,
  };
  writeFileSync(file("ticket"), JSON.stringify(ticket));
  if (
    marked(ticket.state === "closed" ? "interrupt-close" : "interrupt-reopen")
  )
    process.kill(process.ppid, "SIGKILL");
  respond(ticket);
}
if (method === "gate") {
  const retarget = marked("retarget") && marked("first-gate");
  writeFileSync(file("first-gate"), "");
  const { head } = pull();
  respond({
    data: {
      repository: {
        nameWithOwner: "Antazx/melian",
        mergeCommitAllowed: true,
        viewerPermission: "WRITE",
        pullRequest: {
          id: "PR_42",
          baseRefName: retarget ? "other" : "develop",
          headRefName: head.ref,
          baseRefOid: revision("develop"),
          headRefOid: head.sha,
          mergeable: "MERGEABLE",
          mergeStateStatus: "CLEAN",
          isMergeQueueEnabled: false,
          reviewDecision:
            marked("review-required") && !marked("approved")
              ? "REVIEW_REQUIRED"
              : null,
          latestOpinionatedReviews: {
            pageInfo: { hasNextPage: false },
            nodes: [],
          },
        },
      },
    },
  });
}
if (method === "GET" && route === repo + "/pulls/42") {
  respond({ merged: false, merge_commit_sha: null, ...pull() });
}
if (
  method === "PUT" &&
  route === repo + "/pulls/42/merge" &&
  value("sha") === pull().head.sha &&
  value("merge_method") === "merge"
) {
  const merged = Bun.spawnSync([
    "/usr/bin/git",
    "-C",
    file("remote"),
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@ci.example",
    "merge",
    "--no-ff",
    "--no-edit",
    pull().head.ref,
  ]);
  if (merged.exitCode !== 0) throw Error();
  const sha = revision("develop");
  writeFileSync(
    file("branch"),
    JSON.stringify({ name: "develop", commit: { sha } }),
  );
  writeFileSync(
    file("pr"),
    JSON.stringify({
      ...pull(),
      state: "closed",
      merged: true,
      merge_commit_sha: sha,
    }),
  );
  if (marked("interrupt-merge")) process.kill(process.ppid, "SIGKILL");
  respond({ sha, merged: true });
}
const required = marked("required") && !marked("disappeared");
if (
  route === repo + "/rules/branches/develop" &&
  marked("workflow-rule") &&
  !marked("remove-obligation")
)
  respond([[{ type: "workflows" }]]);
if (
  route === repo + "/rules/branches/develop" &&
  marked("new-rule") &&
  marked("rules-outage") &&
  !marked("remove-obligation")
)
  process.exit(1);
if (route === repo + "/rules/branches/develop")
  respond([
    required
      ? [
          {
            type: "required_status_checks",
            parameters: {
              required_status_checks: [
                { context: "PRIVATE", integration_id: 7 },
              ],
            },
          },
        ]
      : [],
  ]);
if (marked("actions-offline") && route?.includes("/actions/")) {
  console.error("network is unreachable");
  process.exit(1);
}
if (route === repo + "/actions/workflows?per_page=100")
  respond({
    total_count: Number(required && !marked("wrong-pr")),
    workflows:
      required && !marked("wrong-pr") ? [{ id: 70, state: "active" }] : [],
  });
const visible =
  required && (marked("running") || marked("failed") || marked("passed"));
const { ref: branch, sha } = pull().head;
let conclusion: string | null = null;
if (marked("failed")) conclusion = "failure";
if (marked("passed")) conclusion = "success";
if (marked("running") && !marked("passed")) conclusion = null;
const outcome = {
  head_sha: marked("stale") ? "a".repeat(40) : sha,
  status: conclusion ? "completed" : "in_progress",
  conclusion,
};
if (
  route?.includes("/actions/runs?") &&
  marked("wrong-pr") &&
  marked("remove-obligation")
)
  respond({ total_count: 0, workflow_runs: [] });
if (route === repo + "/actions/runs?head_sha=" + sha + "&per_page=100")
  respond({
    total_count: Number(visible),
    workflow_runs: visible
      ? [
          {
            id: marked("other-run") ? 180 : 80,
            workflow_id: 70,
            head_branch: branch,
            event: "pull_request",
            pull_requests:
              marked("detached-run") ||
              (marked("detach-after-merge") && pull().merged === true)
                ? []
                : [{ number: marked("wrong-pr") ? 43 : 42 }],
            ...outcome,
          },
        ]
      : [],
  });
if (
  route === repo + "/commits/" + sha + "/check-runs?per_page=100" &&
  (marked("duplicate-check") || marked("lost-response")) &&
  !marked("remove-obligation")
) {
  if (marked("lost-response")) writeFileSync(file("final-read-error"), "");
  const check = { name: "PRIVATE", app: { id: 7 }, ...outcome };
  respond({
    total_count: 2,
    check_runs: [
      { ...check, id: 81 },
      { ...check, id: 82, status: "in_progress", conclusion: null },
    ],
  });
}
if (marked("classic-drift") || marked("rules-outage"))
  writeFileSync(file("new-rule"), "");
if (route === repo + "/commits/" + sha + "/check-runs?per_page=100")
  respond({
    total_count: Number(visible),
    check_runs: visible
      ? [
          {
            id: 81,
            name: "PRIVATE",
            app: { id: marked("wrong-app") ? 8 : 7 },
            ...outcome,
          },
        ]
      : [],
  });
if (route === repo + "/commits/" + sha + "/status?per_page=100")
  respond({ total_count: 0, sha, statuses: [] });
process.exit(1);
