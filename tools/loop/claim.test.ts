import { test, expect } from "bun:test";
import {
  readFileSync,
  writeFileSync,
  realpathSync,
  existsSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { fixture } from "./fixture";
import { z } from "zod";

function pilot() {
  const { run, home, target, start, env, ticket, branch, owned } = fixture();
  function git(root: string, ...args: string[]) {
    const r = Bun.spawnSync(["/usr/bin/git", "-C", root, ...args], {
      env: { HOME: home, PATH: "/usr/bin:/bin" },
    });
    if (r.exitCode !== 0) throw Error(r.stderr.toString());
    return r.stdout.toString().trim();
  }
  const remote = join(home, "remote");
  git(home, "init", "-b", "develop", remote);
  writeFileSync(join(remote, "base"), "integrated");
  git(remote, "add", "base");
  git(
    remote,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@ci.example",
    "commit",
    "-m",
    "base",
  );
  const sha = git(remote, "rev-parse", "HEAD");
  writeFileSync(branch, JSON.stringify({ name: "develop", commit: { sha } }));
  writeFileSync(
    join(home, "git"),
    `#!/bin/sh
set -eu
echo "$*" >> "$HOME/git-calls"
case " $* " in
*" fetch "*)
 test ! -f "$HOME/fail-fetch" || exit 1
 exec /usr/bin/git -c "url.file://$HOME/remote.insteadOf=https://github.com/Antazx/melian.git" "$@";;
*" worktree add "*)
 /usr/bin/git "$@"
 test ! -f "$HOME/interrupt-tree" || kill -KILL "$PPID"
 exit 0;;
esac
exec /usr/bin/git "$@"`,
    { mode: 0o700 },
  );
  const result = start();
  expect(result.code).toBe(0);
  const { id } = z.object({ id: z.uuid() }).parse(JSON.parse(result.out));
  const claim = () => run("claim", id, target, "--approve-assignment");
  const posts = () =>
    readFileSync(join(home, "calls"), "utf8").split("POST").length - 1;
  const tree = join(home, ".codex/worktrees", "mission-" + id, "melian");
  const resume = () => run("claim", id, target);
  const signal = (name: string) => writeFileSync(join(home, name), "");
  return {
    git,
    home,
    run,
    target,
    remote,
    sha,
    id,
    claim,
    posts,
    env,
    ticket,
    owned,
    tree,
    resume,
    signal,
  };
}
test("supervised assignment prepares the fetched develop in a separate worktree", () => {
  const { claim, posts, git, sha, target, home, id } = pilot();
  const result = claim();
  expect(result.code).toBe(0);
  expect(posts()).toBe(1);
  const tree = join(home, ".codex/worktrees", "mission-" + id, "melian");
  expect(realpathSync(tree)).toBe(tree);
  expect(git(tree, "rev-parse", "HEAD")).toBe(sha);
  expect(git(tree, "branch", "--show-current")).toBe("codex/mission-" + id);
  expect(git(target, "worktree", "list")).toContain(tree);
  expect(claim()).toEqual(result);
  expect(posts()).toBe(1);
});
test("approval is scoped to the current mission and unassigned ticket", () => {
  const { run, id, target, resume, claim, ticket, owned, posts, tree } =
    pilot();
  expect(resume().code).toBe(1);
  expect(
    run("claim", crypto.randomUUID(), target, "--approve-assignment").code,
  ).toBe(1);
  writeFileSync(ticket, readFileSync(owned));
  expect(claim().code).toBe(1);
  expect(posts()).toBe(0);
  expect(existsSync(tree)).toBeFalse();
});
test("a competing local process cannot consume the approval", async () => {
  const { home, id, target, env, claim, signal, posts } = pilot();
  signal("pause");
  const first = Bun.spawn(
    ["./loop", "claim", id, target, "--approve-assignment"],
    { env },
  );
  try {
    for (let i = 0; i < 100 && !existsSync(join(home, "entered")); i++)
      await Bun.sleep(20);
    expect(existsSync(join(home, "entered"))).toBeTrue();
    expect(claim().code).toBe(1);
  } finally {
    unlinkSync(join(home, "pause"));
  }
  expect(await first.exited).toBe(0);
  expect(posts()).toBe(1);
}, 10000);
test("a lost response without confirmed assignment never repeats the POST", () => {
  const { claim, posts, tree, signal } = pilot();
  signal("deny");
  expect(claim().code).toBe(1);
  expect(claim().code).toBe(1);
  expect(posts()).toBe(1);
  expect(existsSync(tree)).toBeFalse();
});
test("a second assignee after POST blocks creation", () => {
  const { claim, owned, tree } = pilot();
  writeFileSync(
    owned,
    readFileSync(owned, "utf8").replace(
      '[{"login":"operator"}]',
      '[{"login":"operator"},{"login":"other"}]',
    ),
  );
  expect(claim().code).toBe(1);
  expect(existsSync(tree)).toBeFalse();
});
for (const [signalName, reason] of [
  ["interrupt-claim", "claiming"],
  ["interrupt-tree", "creating"],
] as const) {
  test("recover after process death at " + reason, () => {
    const { claim, resume, run, posts, tree, signal, home } = pilot();
    signal(signalName);
    expect(claim().code).not.toBe(0);
    expect(JSON.parse(run("status").out)).toMatchObject({ reason });
    expect(resume().code).toBe(0);
    expect(posts()).toBe(1);
    expect(existsSync(tree)).toBeTrue();
    expect(
      readFileSync(join(home, "git-calls"), "utf8").split("worktree add")
        .length,
    ).toBe(2);
  });
}
test("a failed fetch cannot use a cached base", () => {
  const { claim, tree, git, target, remote, signal, posts, resume, home } =
    pilot();
  git(
    target,
    "fetch",
    remote,
    "refs/heads/develop:refs/remotes/origin/develop",
  );
  signal("fail-fetch");
  expect(claim().code).toBe(1);
  expect(existsSync(tree)).toBeFalse();
  unlinkSync(join(home, "fail-fetch"));
  expect(resume().code).toBe(0);
  expect(posts()).toBe(1);
});
test("a stale GitHub revision cannot authorize a different fetched commit", () => {
  const { claim, tree, git, remote } = pilot();
  git(
    remote,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@ci.example",
    "commit",
    "--allow-empty",
    "-m",
    "advance",
  );
  expect(claim().code).toBe(1);
  expect(existsSync(tree)).toBeFalse();
});
test("losing ownership invalidates a prepared handoff", () => {
  const { claim, resume, ticket, run } = pilot();
  expect(claim().code).toBe(0);
  writeFileSync(
    ticket,
    readFileSync(ticket, "utf8").replace('"operator"', '"other"'),
  );
  expect(resume().code).toBe(1);
  expect(JSON.parse(run("status").out).next).not.toBe(
    "supervised-implementation",
  );
});
test("preserves commits, staged and unstaged edits, ignored and untracked files", () => {
  const { git, target, tree, claim, resume } = pilot();
  writeFileSync(join(target, ".gitignore"), "ignored\n");
  writeFileSync(join(target, "tracked"), "original");
  git(target, "add", ".gitignore", "tracked");
  git(
    target,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@ci.example",
    "commit",
    "-m",
    "manual",
  );
  const head = git(target, "rev-parse", "HEAD");
  writeFileSync(join(target, "tracked"), "staged");
  git(target, "add", "tracked");
  writeFileSync(join(target, "tracked"), "pending");
  writeFileSync(join(target, "ignored"), "ignored");
  writeFileSync(join(target, "untracked"), "untracked");
  expect(claim().code).toBe(0);
  writeFileSync(join(tree, "base"), "manual edit");
  expect(resume().code).toBe(0);
  expect(readFileSync(join(tree, "base"), "utf8")).toBe("manual edit");
  expect(git(target, "rev-parse", "HEAD")).toBe(head);
  expect(git(target, "show", ":tracked")).toBe("staged");
  for (const [file, text] of Object.entries({
    tracked: "pending",
    ignored: "ignored",
    untracked: "untracked",
  }))
    expect(readFileSync(join(target, file), "utf8")).toBe(text);
});
test("a conflicting branch is never reset or adopted", () => {
  const { git, target, tree, id, claim, remote, sha } = pilot();
  const branch = "codex/mission-" + id;
  git(target, "fetch", remote, "develop");
  git(target, "branch", branch, sha);
  expect(claim().code).toBe(1);
  expect(git(target, "rev-parse", branch)).toBe(sha);
  expect(existsSync(tree)).toBeFalse();
});
test("a conflicting checkout after interruption is preserved", () => {
  const { git, tree, claim, resume, signal } = pilot();
  signal("interrupt-tree");
  expect(claim().code).not.toBe(0);
  git(tree, "switch", "-c", "manual");
  writeFileSync(join(tree, "base"), "keep");
  expect(resume().code).toBe(1);
  expect(git(tree, "branch", "--show-current")).toBe("manual");
  expect(readFileSync(join(tree, "base"), "utf8")).toBe("keep");
});
test("an interrupted checkout with a missing index cannot be handed off", () => {
  const { claim, signal, tree, git, resume } = pilot();
  signal("interrupt-tree");
  expect(claim().code).not.toBe(0);
  const index = git(
    tree,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  );
  unlinkSync(index);
  expect(resume().code).toBe(1);
});
test("scope drift after eligibility blocks the assignment", () => {
  const { ticket, claim, posts } = pilot();
  writeFileSync(
    ticket,
    readFileSync(ticket, "utf8").replace("Bootstrap", "Different task"),
  );
  expect(claim().code).toBe(1);
  expect(posts()).toBe(0);
});
test("contention in the POST response blocks even if the next GET shows only the operator", () => {
  const { claim, home, owned, tree, resume, posts } = pilot();
  writeFileSync(
    join(home, "post-reply"),
    readFileSync(owned, "utf8").replace(
      '[{"login":"operator"}]',
      '[{"login":"operator"},{"login":"other"}]',
    ),
  );
  expect(claim().code).toBe(1);
  expect(resume().code).toBe(1);
  expect(posts()).toBe(1);
  expect(existsSync(tree)).toBeFalse();
});
test("a corrupt index after interruption stops recovery without rewriting it", () => {
  const { claim, signal, tree, git, resume } = pilot();
  signal("interrupt-tree");
  expect(claim().code).not.toBe(0);
  const index = git(
    tree,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  );
  writeFileSync(index, "");
  expect(resume().code).toBe(1);
  expect(readFileSync(index).length).toBe(0);
});
test("a prepared checkout cannot be handed off again on a stale base", () => {
  const { git, remote, claim, resume, tree, sha } = pilot();
  expect(claim().code).toBe(0);
  git(
    remote,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@ci.example",
    "commit",
    "--allow-empty",
    "-m",
    "advance",
  );
  expect(resume().code).toBe(1);
  expect(git(tree, "rev-parse", "HEAD")).toBe(sha);
});
test("a confirmed refusal is recorded separately from an interrupted request", () => {
  const { signal, claim, run, posts } = pilot();
  signal("forbidden");
  expect(claim().code).toBe(1);
  expect(JSON.parse(run("status").out)).toMatchObject({
    reason: "denied",
    next: "operator-review",
  });
  expect(claim().code).toBe(1);
  expect(posts()).toBe(1);
});
