import { lstatSync, realpathSync } from "node:fs";
import { guard } from "./authority";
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
