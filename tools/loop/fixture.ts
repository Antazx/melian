import { z } from "zod";
import { afterEach, expect } from "bun:test";
import {
  realpathSync,
  cpSync,
  readFileSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Resolve the macOS developer tool once. Each simulated mission still runs
// real Git commands through its own recording and fault-injection script.
function resolveGit(): string {
  if (process.platform !== "darwin") return "/usr/bin/git";
  const result = Bun.spawnSync(["/usr/bin/xcrun", "--find", "git"], {
    env: { PATH: "/usr/bin:/bin" },
  });
  if (!result.success) throw Error("cannot locate system Git");
  return z
    .string()
    .startsWith("/")
    .endsWith("/git")
    .parse(result.stdout.toString().trim());
}
let resolvedGit: string | undefined;
function fixtureGit() {
  resolvedGit ??= resolveGit();
  return resolvedGit;
}

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true });
});
export function fixture(
  change: Record<string, unknown> = {},
  origin = "https://github.com/Antazx/melian.git",
  overrides: Record<string, unknown> = {},
  implementation?: unknown,
  permissions?: string[],
  scope = { issue: 3, parent: 2 },
) {
  const systemGit = fixtureGit();
  const home = mkdtempSync(join(realpathSync(tmpdir()), "mission-"));
  homes.push(home);
  const target = join(home, "target");
  Bun.spawnSync([systemGit, "init", "-q", target]);
  Bun.spawnSync([systemGit, "-C", target, "remote", "add", "origin", origin]);
  const state = join(
    home,
    "Library/Application Support/melian-loop/Antazx/melian",
  );
  mkdirSync(state, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(state, "policy.json"),
    JSON.stringify({
      account: "operator",
      scope: { ...scope, prerequisites: [] },
      implementation,
      permissions,
      requirements:
        change["title"] === "PUBLISH_PRIVATE"
          ? "2574ff21c4a548127a13bd9257f9103b6b9878d55cb2878dbcc84d6a8f16bd2d"
          : "c3bb542e69692beed49a5a9e8b6454b21a93ec01987bb818344ec5286eb9b171",
    }),
    { mode: 0o600 },
  );
  const repo = "repos/Antazx/melian";
  const issue = repo + "/issues/" + scope.issue;
  const issueData = {
    number: scope.issue,
    repository_url: "https://api.github.com/repos/Antazx/melian",
    state: "open",
    title: "Bootstrap",
    body: "## Acceptance criteria\n- [ ] Check types",
    labels: [{ name: "ready-for-agent" }],
    assignees: [],
    ...change,
  };
  const replies = {
    user: { login: "operator" },
    [repo]: { full_name: "Antazx/melian" },
    [repo + "/branches/develop"]: {
      name: "develop",
      commit: { sha: "a".repeat(40) },
    },
    [issue]: issueData,
    [issue + "/comments"]: [[{ body: "PRIVATE do not run" }]],
    [issue + "/parent"]: {
      number: scope.parent,
      repository_url: "https://api.github.com/repos/Antazx/melian",
      title: "CI",
      body: "Parent",
    },
    [issue + "/dependencies/blocked_by"]: [[]],
    ...overrides,
  };
  const ticket = join(home, "ticket");
  const branch = join(home, "branch");
  const owned = join(home, "owned");
  writeFileSync(
    owned,
    JSON.stringify({ ...issueData, assignees: [{ login: "operator" }] }),
  );
  const cases = Object.entries(replies).map(([path, value], index) => {
    let name = "reply-" + index;
    if (path === issue) name = "ticket";
    if (path === repo + "/branches/develop") name = "branch";
    writeFileSync(join(home, name), JSON.stringify(value));
    return `"api --hostname github.com --method GET ${path}${Array.isArray(value) ? " --paginate --slurp" : ""}") exec /bin/cat "$HOME/${name}";;`;
  });
  writeFileSync(
    join(home, "gh"),
    `#!/bin/sh
set -eu
echo "$*" >> "$HOME/calls"
if test -f "$HOME/switch-user" && test "$*" = "api --hostname github.com --method GET ${issue}/dependencies/blocked_by --paginate --slurp"; then echo '{"login":"other"}' > "$HOME/reply-0"; fi
case "$*" in
"api --hostname github.com --method GET user")
  if test -f "$HOME/offline-after-review"; then
    for request in "$HOME"/.codex/worktrees/*/review-*/request "$HOME"/.codex/worktrees/*/check-*/request; do
      if test -f "$request"; then
        mv "$HOME/offline-after-review" "$HOME/recovered"
        echo "network is unreachable" >&2
        exit 1
      fi
    done
  fi
  if test -f "$HOME/offline"; then echo "dial tcp: lookup api.github.com: no such host" >&2; exit 1; fi
  if test -f "$HOME/rejected"; then echo '{"status":"403"}'; exit 1; fi
  for marker in "$HOME"/.codex/worktrees/*/worker/mutate; do
    if test -f "$marker"; then echo manual > "$(dirname "$marker")/../melian/value.ts"; fi
  done
  exec /bin/cat "$HOME/reply-0";;
"api --hostname github.com graphql -f query=query { "*)
  if test -f "$HOME/final-read-error" && test ! -f "$HOME/remove-obligation"; then exit 1; fi
  echo '{"data":{"repository":{"nameWithOwner":"Antazx/melian","viewerPermission":"WRITE","defaultBranchRef":{"name":"main"},"branchProtectionRules":{"pageInfo":{"hasNextPage":false},"nodes":[]}}}}';;
"api --hostname github.com graphql -f query=query BaseChecks "*)
  if test -f "$HOME/new-rule" && test ! -f "$HOME/remove-obligation"; then
    echo '{"data":{"repository":{"ref":{"branchProtectionRule":{"requiresStatusChecks":true,"requiredStatusChecks":[{"context":"gate","app":null}]}},"nameWithOwner":"Antazx/melian"}}}'
  else
    echo '{"data":{"repository":{"ref":{"branchProtectionRule":null},"nameWithOwner":"Antazx/melian"}}}'
  fi;;
"api --hostname github.com --method GET ${repo}/rules/branches/codex%2Fmission-"*)
  if test -f "$HOME/protected"; then echo '[[{"type":"creation"}]]'; else echo '[[]]'; fi;;
"api --hostname github.com graphql -f query=query Integration "*)
  exec "${process.execPath}" --no-install "${import.meta.dir}/hosted-fixture.ts" gate "$@";;
"api --hostname github.com graphql -f query=mutation "*)
  exec "${process.execPath}" --no-install "${import.meta.dir}/hosted-fixture.ts" mutation "$@";;
"api --hostname github.com --method POST ${issue}/comments "*|"api --hostname github.com --method PATCH ${issue} "*|"api --hostname github.com --method "*" ${repo}/pulls"*|"api --hostname github.com --method GET ${repo}/actions/"*|"api --hostname github.com --method GET ${repo}/commits/"*|"api --hostname github.com --method GET ${repo}/rules/branches/develop"*)
  shift 4
  exec "${process.execPath}" --no-install "${import.meta.dir}/hosted-fixture.ts" "$@";;
"pr "*|"issue "*) touch "$HOME/unauthorized"; exit 0;;
"api --hostname github.com --method POST ${issue}/assignees -f assignees[]=operator")
  if test -f "$HOME/pause"; then
    touch "$HOME/entered"
    while test -f "$HOME/pause"; do sleep 0.05; done
  fi
  if test -f "$HOME/forbidden"; then echo '{"status":"403"}'; exit 1; fi
  test ! -f "$HOME/deny" || exit 1
  cp "$HOME/owned" "$HOME/ticket"
  test ! -f "$HOME/interrupt-claim" || kill -KILL "$PPID"
  if test -f "$HOME/post-reply"; then exec /bin/cat "$HOME/post-reply"; else exec /bin/cat "$HOME/ticket"; fi;;
${cases.join("\n")}
*) exit 1;;
esac`,
    { mode: 0o700 },
  );
  const env = { HOME: home, PATH: home + ":/usr/bin:/bin" };
  function run(...args: string[]) {
    const result = Bun.spawnSync(["./loop", ...args], {
      env,
    });
    return {
      code: result.exitCode,
      out: result.stdout.toString(),
      error: result.stderr.toString(),
    };
  }
  return {
    run,
    target,
    home,
    state,
    env,
    ticket,
    branch,
    owned,
    start: () => run("start", String(scope.issue), target),
  };
}

export function pilot(
  implementation?: unknown,
  permissions?: string[],
  title = "Bootstrap",
  validation?: string,
  withCompiler = false,
) {
  const { run, home, target, start, env, ticket, branch, owned, state } =
    fixture({ title }, undefined, {}, implementation, permissions);
  const systemGit = fixtureGit();
  const shellGit = Bun.$.escape(systemGit);
  function git(root: string, ...args: string[]) {
    const r = Bun.spawnSync([systemGit, "-C", root, ...args], {
      env: { HOME: home, PATH: "/usr/bin:/bin" },
    });
    if (r.exitCode !== 0) throw Error(r.stderr.toString());
    return r.stdout.toString().trim();
  }
  const remote = join(home, "remote");
  git(home, "init", "-b", "develop", remote);
  writeFileSync(join(remote, "base"), "integrated");
  if (withCompiler) {
    // Model an offline, versioned project toolchain in the disposable repository only.
    cpSync(process.execPath, join(remote, "bun"));
    cpSync(
      join(import.meta.dir, "node_modules/typescript"),
      join(remote, "typescript"),
      { recursive: true },
    );
    git(remote, "add", "bun", "typescript");
  }
  if (validation !== undefined) {
    writeFileSync(join(remote, "verify.sh"), validation);
    git(remote, "add", "verify.sh");
  }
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
*" ls-tree "*)
 if test -f "$HOME/slow-final"; then
   for request in "$HOME"/.codex/worktrees/*/review-*/request; do
     if test -f "$request"; then sleep 3; fi
   done
 fi;;
*" push "*)
 ${shellGit} -c "url.file://$HOME/remote.insteadOf=https://github.com/Antazx/melian.git" "$@"
 test ! -f "$HOME/interrupt-push" || kill -KILL "$PPID"
 exit 0;;
*" ls-remote "*)
 exec ${shellGit} -c "url.file://$HOME/remote.insteadOf=https://github.com/Antazx/melian.git" "$@";;
*" fetch "*)
 test ! -f "$HOME/fail-fetch" || exit 1
 exec ${shellGit} -c "url.file://$HOME/remote.insteadOf=https://github.com/Antazx/melian.git" "$@";;
*" commit "*)
 ${shellGit} "$@"
 test ! -f "$HOME/interrupt-commit" || kill -KILL "$PPID"
 exit 0;;
*" branch -d -- "*)
  if test -f "$HOME/before-remove-branch"; then
    kill -KILL "$PPID"
    exit 1
  fi
  ${shellGit} "$@" || exit $?
  test ! -f "$HOME/interrupt-branch" || kill -KILL "$PPID"
  exit 0;;
*" ls-files -v -z "*)
  case "$PWD $* " in
    *"/integrated "*)
      if test -f "$HOME/late-ignored"; then
        IFS= read -r candidate < "$HOME/late-ignored" || exit 1
        if test ! -f "$candidate/late.local"; then
          printf '%s' "pending local work" > "$candidate/late.local" || exit 1
        fi
      fi ;;
  esac
  exec ${shellGit} "$@";;
*" worktree remove "*)
  case "$*" in
    */melian) resource=candidate ;;
    */integrated) resource=integrated ;;
    */recheck) resource=recheck ;;
    *) resource=other ;;
  esac
  if test -f "$HOME/before-remove-$resource"; then
    kill -KILL "$PPID"
    exit 1
  fi
  test ! -f "$HOME/refuse-retirement" || exit 1
  ${shellGit} "$@" || exit $?
  test ! -f "$HOME/interrupt-retirement" || kill -KILL "$PPID"
  test ! -f "$HOME/after-remove-$resource" || kill -KILL "$PPID"
  case "$*" in
    */integrated) test ! -f "$HOME/interrupt-before-branch" || kill -KILL "$PPID" ;;
  esac
  exit 0;;
*" worktree add "*)
 ${shellGit} "$@"
 test ! -f "$HOME/interrupt-tree" || kill -KILL "$PPID"
 exit 0;;
esac
exec ${shellGit} "$@"`,
    { mode: 0o700 },
  );
  git(target, "config", "user.name", "Test");
  git(target, "config", "user.email", "test@ci.example");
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
    state,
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

// Move only the disposable CLI process's clock. Production has no clock override.
export function runAt(
  p: Pick<ReturnType<typeof pilot>, "home" | "env">,
  now: number,
  ...args: string[]
) {
  const clock = join(p.home, "clock.ts");
  writeFileSync(clock, "Date.now=()=>" + now);
  return Bun.spawnSync(
    [
      process.execPath,
      "--no-install",
      "--preload",
      clock,
      "mission.ts",
      ...args,
    ],
    { env: p.env },
  );
}
