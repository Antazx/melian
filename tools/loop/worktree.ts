import { lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { directory, guard } from "./authority";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export class GitUnavailable extends Error {}

export function runCommand(command: string[]): string {
  const result = Bun.spawnSync(command, {
    stdin: "ignore",
    stderr: "ignore",
    timeout: 15000,
  });
  if (result.exitCode !== 0) throw new GitUnavailable();
  const output = result.stdout.toString();
  return command.includes("-z") ? output : output.trim();
}

export function git(root: string, ...args: string[]): string {
  return runCommand(["git", "-C", root, ...args]);
}

export function writeGit(root: string, ...args: string[]): string {
  guard();
  return git(root, ...args);
}

export function fetchBase(
  target: string,
  base: string,
  revision: string,
): void {
  writeGit(
    target,
    "fetch",
    "--no-tags",
    "--no-recurse-submodules",
    "--no-prune",
    "--refmap=",
    "origin",
    "refs/heads/" + base + ":refs/remotes/origin/" + base,
  );
  if (
    git(target, "rev-parse", "--verify", "FETCH_HEAD^{commit}") !== revision ||
    git(target, "rev-parse", "--verify", "refs/remotes/origin/" + base) !==
      revision
  )
    throw Error();
}

export function destination(id: string): { path: string; branch: string } {
  const name = "mission-" + id;
  return {
    path: join(homedir(), ".codex/worktrees", name, "melian"),
    branch: "codex/" + name,
  };
}

export function prepareTree(
  target: string,
  id: string,
  revision: string,
  phase: "claimed" | "creating" | "prepared",
  intent: () => void,
): void {
  const { path, branch } = destination(id);
  for (
    let parent = dirname(path);
    parent !== dirname(parent);
    parent = dirname(parent)
  ) {
    if (lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink())
      throw Error();
  }
  if (path === target || path.startsWith(target + "/")) throw Error();
  const exists = lstatSync(path, { throwIfNoEntry: false });
  const ref = "refs/heads/" + branch;
  if (!exists && phase !== "prepared") {
    if (git(target, "for-each-ref", "--format=%(refname)", ref)) throw Error();
    if (phase === "claimed") intent();
    writeGit(target, "worktree", "add", "-b", branch, path, revision);
    recordOwnership(target, path, branch);
  } else if (phase === "claimed" || !exists?.isDirectory()) throw Error();

  verifyTree(target, path, ref, revision);
}

export function verifyTree(
  target: string,
  path: string,
  ref: string | null,
  revision: string,
): void {
  const registration = git(target, "worktree", "list", "--porcelain", "-z")
    .split("\0\0")
    .find((entry) => entry.startsWith("worktree " + path + "\0"));
  if (
    registration !==
    [
      "worktree " + path,
      "HEAD " + revision,
      ref ? "branch " + ref : "detached",
    ].join("\0")
  )
    throw Error();
  if (
    realpathSync(path) !== path ||
    git(path, "rev-parse", "--show-toplevel") !== path ||
    git(path, "rev-parse", "--path-format=absolute", "--git-common-dir") !==
      join(target, ".git") ||
    (ref !== null && git(path, "symbolic-ref", "HEAD") !== ref) ||
    git(path, "rev-parse", "HEAD") !== revision ||
    !lstatSync(
      git(path, "rev-parse", "--path-format=absolute", "--git-path", "index"),
    ).isFile()
  )
    throw Error();
  // A killed checkout can leave a regular file with an unreadable index.
  if (git(path, "ls-files", "--unmerged")) throw Error();
}

function identity(name: string) {
  const stat = lstatSync(name, { bigint: true });
  if (
    realpathSync(name) !== name ||
    stat.uid !== BigInt(process.getuid?.() ?? -1)
  )
    throw Error();
  return [stat.dev, stat.ino, stat.birthtimeNs].map(String);
}

function branchIdentity(target: string, branch: string) {
  const log = join(target, ".git", "logs", "refs", "heads", branch);
  const stat = lstatSync(log);
  if (!stat.isFile() || stat.nlink !== 1) throw Error();
  return JSON.stringify([branch, identity(log)]);
}

function readReceipt(receipt: string) {
  const info = lstatSync(receipt);
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    info.uid !== process.getuid?.() ||
    info.mode & 0o077 ||
    realpathSync(receipt) !== receipt
  )
    throw Error();
  return readFileSync(receipt, "utf8");
}

export function verifyBranchOwner(target: string, id: string) {
  const { path, branch } = destination(id);
  const receipt = ownershipFile(path) + ".branch";
  if (readReceipt(receipt) !== branchIdentity(target, branch)) throw Error();
  const log = git(
    target,
    "reflog",
    "show",
    "--format=%H",
    `refs/heads/${branch}`,
  );
  if (!log) throw Error();
}

export function hasOwner(path: string) {
  return (
    lstatSync(ownershipFile(path), { throwIfNoEntry: false }) !== undefined
  );
}

function ownership(target: string, path: string) {
  const admin = git(path, "rev-parse", "--absolute-git-dir");
  const common = join(target, ".git");
  if (dirname(admin) !== join(common, "worktrees")) throw Error();
  return JSON.stringify([
    target,
    path,
    admin,
    identity(target),
    identity(common),
    identity(dirname(path)),
    identity(path),
    identity(join(path, ".git")),
    identity(admin),
  ]);
}

function ownershipFile(path: string) {
  const [mission, name] = path.split("/").slice(-2);
  return join(directory, `${mission}-${name}.owner`);
}

export function recordOwnership(target: string, path: string, branch?: string) {
  // A checkout without creation evidence may still be reviewed and archived.
  // Retirement will retain it if either receipt is unavailable.
  try {
    const options = { flag: "wx", mode: 0o600, flush: true };
    const receipt = ownershipFile(path);
    writeFileSync(receipt, ownership(target, path), options);
    if (branch)
      writeFileSync(
        receipt + ".branch",
        branchIdentity(target, branch),
        options,
      );
  } catch {
    return;
  }
}

export function verifyOwnership(target: string, path: string) {
  if (readReceipt(ownershipFile(path)) !== ownership(target, path))
    throw Error();
}
