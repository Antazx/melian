import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  realpathSync,
  lstatSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { guard, project } from "./authority";
import { api, TrackerUnavailable } from "./github";
import { pull, ready } from "./integration";
import { checkBranchAccess } from "./publication";
import { verifyContents } from "./review";
import {
  hasOwner,
  verifyBranchOwner,
  destination,
  fetchBase,
  git,
  verifyOwnership,
  verifyTree,
  writeGit,
} from "./worktree";

type RecordData = Parameters<typeof pull>[0]["record"];
type Current = Parameters<typeof ready>[0]["current"];
type Done = Extract<NonNullable<Current["integration"]>, { stage: "done" }>;

const resourceNames = z.enum([
  "candidate",
  "integrated",
  "recheck",
  "branch",
]).options;
type ResourceName = (typeof resourceNames)[number];
type Decision =
  | { state: "removed"; reason: "complete" }
  | {
      state: "pending";
      reason:
        | "target-required"
        | "verify-control-and-archive"
        | "verify-authorization"
        | "verify-remote-integration";
    }
  | {
      state: "retained";
      reason:
        | "permission-required"
        | "previous-refusal"
        | "verify-ownership"
        | "verify-ownership-and-local-work"
        | "verify-branch-protection"
        | "git-refused";
    };
type Failure = Exclude<
  Decision["reason"],
  | "complete"
  | "target-required"
  | "verify-control-and-archive"
  | "permission-required"
  | "previous-refusal"
>;
type ResourceState = Decision["state"] | "absent";
export type RetirementReport = Decision & {
  resources: { name: ResourceName; state: ResourceState }[];
};

function failure(reason: Failure): Decision {
  if (
    reason === "verify-authorization" ||
    reason === "verify-remote-integration"
  )
    return { state: "pending", reason };
  return { state: "retained", reason };
}

function exists(name: string) {
  return Boolean(lstatSync(name, { throwIfNoEntry: false }));
}

function journal(folder: string, id: string) {
  function marked(name: string, state: string) {
    const file = join(folder, `${name}.${state}`);
    if (!exists(file)) return false;
    const info = lstatSync(file);
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.uid !== process.getuid?.() ||
      info.mode & 0o077 ||
      realpathSync(file) !== file ||
      readFileSync(file, "utf8") !== id
    )
      throw Error();
    return true;
  }
  function mark(name: string, state: string) {
    guard();
    writeFileSync(join(folder, `${name}.${state}`), id, {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    syncDirectory(folder);
  }
  return { marked, mark };
}

export function retirementReport(
  folder: string,
  id: string,
  decision: Decision,
): RetirementReport {
  const { marked } = journal(folder, id);
  try {
    const info = lstatSync(folder);
    if (
      !info.isDirectory() ||
      info.uid !== process.getuid?.() ||
      info.mode & 0o077 ||
      realpathSync(folder) !== folder
    )
      throw Error();
    const resources = resourceNames.map(
      (name): RetirementReport["resources"][number] => {
        const intent = marked(name, "removing");
        const removed = marked(name, "removed");
        const absent = marked(name, "absent");
        if ((removed && !intent) || (absent && (intent || name !== "recheck")))
          throw Error();
        if (removed) return { name, state: "removed" };
        if (absent) return { name, state: "absent" };
        if (decision.state === "removed") throw Error();
        return { name, state: decision.state };
      },
    );
    return { ...decision, resources };
  } catch {
    return {
      state: "pending",
      reason: "verify-control-and-archive",
      resources: resourceNames.map((name) => ({ name, state: "pending" })),
    };
  }
}

export function verifyFiles(path: string, revision: string): void {
  verifyContents(path, revision);
  verifyInventory(
    path,
    git(path, "ls-files", "-z"),
    git(path, "ls-files", "-v", "-z"),
  );
  verifyIdle(git(path, "rev-parse", "--absolute-git-dir"));
}

export function verifyInventory(path: string, files: string, flags: string) {
  const tracked = new Set(files.split("\0").filter(Boolean));
  const directories = new Set<string>();
  for (const file of tracked) {
    for (let parent = dirname(file); parent !== "."; parent = dirname(parent))
      directories.add(parent);
  }
  for (const entry of flags.split("\0"))
    if (entry && !entry.startsWith("H ")) throw Error();
  function inspect(relative: string) {
    for (const name of readdirSync(join(path, relative))) {
      const file = join(relative, name);
      if (file === ".git") continue;
      const stat = lstatSync(join(path, file));
      if (stat.isDirectory() && directories.has(file)) inspect(file);
      else if (!stat.isFile() || !tracked.has(file)) throw Error();
    }
  }
  inspect("");
}

function verifyIdle(admin: string) {
  for (const name of [
    "index.lock",
    "HEAD.lock",
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "BISECT_START",
    "rebase-apply",
    "rebase-merge",
    "sequencer",
    "AUTO_MERGE",
    "MERGE_AUTOSTASH",
    "packed-refs.lock",
    "config.lock",
    "shallow.lock",
    "gc.pid",
    "maintenance.lock",
    "locked",
    "BISECT_LOG",
    "REBASE_HEAD",
    "AM_HEAD",
    "MERGE_MSG.lock",
    "ORIG_HEAD.lock",
  ])
    if (lstatSync(join(admin, name), { throwIfNoEntry: false })) throw Error();
}

export function reconcileRemoval(
  intent: boolean,
  present: boolean,
  optional: boolean,
) {
  if (intent) {
    if (present) throw Error();
    return "removed";
  }
  if (present) return "pending";
  if (optional) return "absent";
  throw Error();
}

export function verifyClosure(
  value: unknown,
  ticket: number,
  account: string,
  closedAt: string,
) {
  z.object({
    number: z.literal(ticket),
    repository_url: z.literal(
      `https://api.github.com/repos/${project.repository}`,
    ),
    pull_request: z.never().optional(),
    state: z.literal("closed"),
    state_reason: z.literal("completed"),
    closed_at: z.literal(closedAt),
    closed_by: z.object({ login: z.literal(account) }),
  }).parse(value);
}

function syncDirectory(path: string) {
  const descriptor = openSync(path, "r");
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

export function retire(
  target: string,
  folder: string,
  record: RecordData,
  current: Current,
  done: Done,
  authorize: () => void,
): RetirementReport {
  const { path, branch } = destination(record.id);
  const ref = `refs/heads/${branch}`;
  const base = `refs/remotes/origin/${project.base}`;
  const repo = `repos/${project.repository}`;
  const merged = done.revision;
  const pr = ready({ current });
  const remote = z.object({
    name: z.literal(project.base),
    commit: z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/) }),
  });
  function evidence() {
    authorize();
    guard();
    if (pull({ record }, pr) !== merged) throw Error();
    verifyClosure(
      api(`${repo}/issues/${record.issue}`),
      record.issue,
      record.account,
      done.closedAt,
    );
    try {
      checkBranchAccess(branch);
    } catch (error) {
      if (!(error instanceof TrackerUnavailable))
        reason = "verify-branch-protection";
      throw error;
    }
    const tip = remote.parse(api(`${repo}/branches/${project.base}`)).commit
      .sha;
    fetchBase(target, project.base, tip);
    if (
      git(target, "replace", "-l") ||
      lstatSync(join(target, ".git", "info", "grafts"), {
        throwIfNoEntry: false,
      }) ||
      git(target, "show", "-s", "--format=%P %T", merged) !==
        [record.revision, current.candidate, current.tree].join(" ") ||
      git(target, "rev-parse", base) !== tip
    )
      throw Error();
    git(target, "merge-base", "--is-ancestor", merged, tip);
    return tip;
  }

  const resources = [
    { name: "candidate", root: path, ref, revision: current.candidate },
    {
      name: "integrated",
      root: join(dirname(path), "integrated"),
      ref: null,
      revision: merged,
    },
    {
      name: "recheck",
      root: join(dirname(path), "recheck"),
      ref: null,
      revision: merged,
    },
  ];
  const { marked, mark } = journal(folder, record.id);
  function report(decision: Decision): RetirementReport {
    return retirementReport(folder, record.id, decision);
  }
  function verifyCheckout(item: (typeof resources)[number]) {
    verifyOwnership(target, item.root);
    verifyTree(target, item.root, item.ref, item.revision);
    verifyFiles(item.root, item.revision);
  }
  function registered() {
    return git(target, "worktree", "list", "--porcelain", "-z").split("\0");
  }
  function branchPresent() {
    return git(target, "for-each-ref", "--format=%(refname)", ref) === ref;
  }
  function verifyLocal(tip: string) {
    const common = join(target, ".git");
    verifyIdle(common);
    if (
      exists(join(common, `${ref}.lock`)) ||
      exists(join(common, `${base}.lock`)) ||
      exists(join(common, "info", "grafts")) ||
      git(target, "replace", "-l") ||
      git(target, "rev-parse", "--absolute-git-dir") !== common ||
      git(target, "rev-parse", "--show-toplevel") !== target
    )
      throw Error();
    verifyBranchOwner(target, record.id);
    if (
      git(target, "rev-parse", ref) !== current.candidate ||
      git(target, "for-each-ref", "--format=%(symref)", ref) ||
      !branchPresent()
    )
      throw Error();
    const registrations = registered();
    const runner = realpathSync(import.meta.dir);
    const worktrees = registrations
      .filter((entry) => entry.startsWith("worktree "))
      .map((entry) => entry.slice("worktree ".length));
    let expectedCheckouts = 0;
    for (const item of resources) {
      const present = exists(item.root);
      const listed = registrations.includes(`worktree ${item.root}`);
      if (marked(item.name, "removed") || marked(item.name, "absent")) {
        if (present || listed) throw Error();
        continue;
      }
      if (
        !present ||
        !listed ||
        item.root === target ||
        runner === item.root ||
        runner.startsWith(item.root + "/") ||
        target.startsWith(item.root + "/") ||
        item.root.startsWith(target + "/") ||
        worktrees.some(
          (root) =>
            root !== item.root &&
            (root.startsWith(item.root + "/") ||
              item.root.startsWith(root + "/")),
        )
      )
        throw Error();
      verifyCheckout(item);
      if (item.ref === ref) expectedCheckouts++;
    }
    if (
      registrations.filter((line) => line === `branch ${ref}`).length !==
      expectedCheckouts
    )
      throw Error();
    // File inspection may take time. Recheck the refs used by branch -d.
    if (
      git(target, "rev-parse", base) !== tip ||
      git(target, "rev-parse", ref) !== current.candidate ||
      git(target, "replace", "-l") ||
      exists(join(common, "info", "grafts"))
    )
      throw Error();
    verifyIdle(common);
  }

  if (marked("retirement", "retained"))
    return report({ state: "retained", reason: "previous-refusal" });
  if (marked("branch", "removed"))
    return report({ state: "removed", reason: "complete" });

  let reason: Failure = "verify-authorization";
  try {
    authorize();
    syncDirectory(folder);
    syncDirectory(dirname(folder));
    reason = "verify-ownership";
    for (const item of resources) {
      const present =
        exists(item.root) || registered().includes(`worktree ${item.root}`);
      if (marked(item.name, "removed") || marked(item.name, "absent")) {
        if (present) throw Error();
        continue;
      }
      const state = reconcileRemoval(
        marked(item.name, "removing"),
        present,
        item.name === "recheck" && !hasOwner(item.root),
      );
      if (state !== "pending") mark(item.name, state);
    }
    if (
      reconcileRemoval(marked("branch", "removing"), branchPresent(), false) ===
      "removed"
    ) {
      mark("branch", "removed");
      return report({ state: "removed", reason: "complete" });
    }
    for (const name of resourceNames) {
      if (marked(name, "removed") || marked(name, "absent")) continue;
      reason = "verify-remote-integration";
      const tip = evidence();
      reason = "verify-authorization";
      authorize();
      reason = "verify-ownership-and-local-work";
      verifyLocal(tip);
      mark(name, "removing");
      if (name === "branch") {
        verifyLocal(tip);
        reason = "git-refused";
        writeGit(
          target,
          "-c",
          `branch.${branch}.remote=.`,
          "-c",
          `branch.${branch}.merge=${base}`,
          "branch",
          "-d",
          "--",
          branch,
        );
        if (branchPresent()) throw Error();
      } else {
        const item = resources.find((entry) => entry.name === name);
        if (!item) throw Error();
        // Another checkout may have changed while the remaining trees were inspected.
        verifyCheckout(item);
        reason = "git-refused";
        writeGit(target, "worktree", "remove", "--", item.root);
        if (exists(item.root) || registered().includes(`worktree ${item.root}`))
          throw Error();
      }
      mark(name, "removed");
    }
    return report({ state: "removed", reason: "complete" });
  } catch {
    const decision = failure(reason);
    if (decision.state === "retained") mark("retirement", "retained");
    return report(decision);
  }
}
