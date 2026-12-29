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

function verifyFiles(path: string, revision: string) {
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
) {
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
  const names = [...resources.map((item) => item.name), "branch"];
  const exists = (name: string) =>
    Boolean(lstatSync(name, { throwIfNoEntry: false }));
  function marker(name: string, state: string) {
    return join(folder, `${name}.${state}`);
  }
  function marked(name: string, state: string) {
    const file = marker(name, state);
    if (!exists(file)) return false;
    const info = lstatSync(file);
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.uid !== process.getuid?.() ||
      info.mode & 0o077 ||
      realpathSync(file) !== file ||
      readFileSync(file, "utf8") !== record.id
    )
      throw Error();
    return true;
  }
  function mark(name: string, state: string) {
    guard();
    writeFileSync(marker(name, state), record.id, {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    syncDirectory(folder);
  }
  function report(state: string, reason: string) {
    return {
      state,
      reason,
      resources: names.map((name) => {
        if (marked(name, "removed")) return { name, state: "removed" };
        if (marked(name, "absent")) return { name, state: "absent" };
        return { name, state };
      }),
    };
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
      verifyOwnership(target, item.root);
      verifyTree(target, item.root, item.ref, item.revision);
      verifyFiles(item.root, item.revision);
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
    return report("retained", "previous-refusal");
  if (marked("branch", "removed")) return report("removed", "complete");

  let reason = "verify-authorization";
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
      return report("removed", "complete");
    }
    for (const name of names) {
      if (marked(name, "removed") || marked(name, "absent")) continue;
      reason = "verify-remote-integration";
      const tip = evidence();
      reason = "verify-authorization";
      authorize();
      reason = "verify-ownership-and-local-work";
      verifyLocal(tip);
      mark(name, "removing");
      reason = "git-refused";
      if (name === "branch") {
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
        writeGit(target, "worktree", "remove", "--", item.root);
        if (exists(item.root) || registered().includes(`worktree ${item.root}`))
          throw Error();
      }
      mark(name, "removed");
    }
    return report("removed", "complete");
  } catch {
    if (
      reason === "verify-authorization" ||
      reason === "verify-remote-integration"
    )
      return report("pending", reason);
    mark("retirement", "retained");
    return report("retained", reason);
  }
}
