import type { Database } from "bun:sqlite";
import { destination, git, verifyTree } from "./worktree";
import { z } from "zod";
import { readFileSync, lstatSync, realpathSync } from "node:fs";
import { join } from "node:path";

const skills = [
  "loop-implement",
  "ponytail",
  "tdd",
  "melian-typescript",
  "melian-testing",
  "handoff",
  "diagnosing-bugs",
] as const;
export const instructions = Object.fromEntries(
  skills.map((name) => [
    name,
    readFileSync(
      join(import.meta.dir, "../../.agents/skills", name, "SKILL.md"),
      "utf8",
    ),
  ]),
);
export const implementationPolicy = z.strictObject({
  files: z
    .array(
      z
        .string()
        .regex(
          /^(?!.*(?:^|\/)\.git(?:\/|$))(?!.*(?:^|\/)\.{1,2}(?:\/|$))[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/,
        ),
    )
    .min(1)
    .max(64),
  decisions: z.array(z.string().min(1).max(1000)).max(12),
  attempts: z.int().min(1).max(10),
  seconds: z.int().min(1).max(7200),
});

export class TrackerUnavailable extends Error {}
type Scope = {
  policy: z.infer<typeof implementationPolicy>;
  title: string;
  specification: string;
};
type Assignment = {
  id: string;
  repository: string;
  issue: number;
  parent: number;
  revision: string;
};
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const check = z.enum(["passed", "unavailable"]);
const ready = z
  .strictObject({
    kind: z.literal("ready"),
    checks: z.strictObject({
      regression: z.enum(["red-green", "unavailable"]),
      negative: check,
      types: check,
      suite: check,
      diff: z.literal("reviewed"),
    }),
    acceptance: z.array(z.enum(["passed", "unverified"])).min(1),
    gaps: z
      .array(z.enum(["missing-tool", "not-configured", "unsupported-platform"]))
      .max(3),
  })
  .refine(
    (r) =>
      (!Object.values(r.checks).includes("unavailable") &&
        !r.acceptance.includes("unverified")) ||
      r.gaps.length > 0,
  );
const failure = z.enum(["types", "suite", "negative", "regression"]);
const wait = z.enum(["provider", "connectivity", "approval", "scope"]);
const resume = z.enum(["test", "implement", "verify"]);
const finding = z.enum([
  "configuration",
  "implementation",
  "test",
  "inconclusive",
]);
const reply = z.union([
  ready,
  z.strictObject({ kind: z.literal("failed"), check: failure }),
  z.strictObject({ kind: z.literal("wait"), reason: wait }),
  z.strictObject({ kind: z.literal("handoff"), resume }),
  z.strictObject({ kind: z.literal("diagnosed"), finding }),
]);
const reason = z.enum([
  "running",
  "proposed",
  "committing",
  "implemented",
  "blocked",
  "failed",
  "budget",
  "handoff",
  "diagnosed",
  ...wait.options,
]);
const checkpoint = z.strictObject({
  reason,
  prior: reason.optional(),
  next: z.enum([
    "operator-review",
    "confirm-local-commit",
    "reconcile-commit",
    "independent-review",
    "verify-gaps",
    "supervised-implementation",
    "local-diagnosis",
    "revisit-hypothesis",
    "independent-diagnosis",
  ]),
  attempts: z.int().nonnegative(),
  failures: z.array(failure).max(10),
  edits: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  resume: resume.optional(),
  delegation: z
    .strictObject({
      reason: z.literal("third-equivalent-failure"),
      check: failure,
      finding,
      elapsedMs: z.int().nonnegative(),
    })
    .optional(),
  candidate: sha,
  tree: sha.optional(),
  evidence: ready.optional(),
  skills: z.array(z.enum(skills)),
  elapsedMs: z.int().nonnegative(),
});
type Checkpoint = z.infer<typeof checkpoint>;
export function progress(db: Database): Checkpoint | undefined {
  if (
    !db
      .query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='execution'",
      )
      .get()
  )
    return;
  const row = db
    .query("SELECT record FROM execution ORDER BY rowid DESC LIMIT 1")
    .get();
  if (!row) return;
  return checkpoint.parse(
    JSON.parse(z.strictObject({ record: z.string() }).parse(row).record),
  );
}

function save(db: Database, current: Checkpoint): Checkpoint {
  db.run("INSERT INTO execution(record) VALUES (?)", [
    JSON.stringify(checkpoint.parse(current)),
  ]);
  return current;
}

// A fresh process has no conversation to resume. Never forward the operator's token environment.
function invoke(
  path: string,
  prompt: string,
  timeout: number,
  diagnose: boolean,
) {
  const result = Bun.spawnSync(
    [
      "codex",
      "exec",
      "--ephemeral",
      "--ignore-user-config",
      "--no-subagents",
      "--disable",
      "multi_agent_v2",
      "--disable",
      "apps",
      "-c",
      'web_search="disabled"',
      "--sandbox",
      diagnose ? "read-only" : "workspace-write",
      "-c",
      "sandbox_workspace_write.network_access=false",
      "-c",
      'shell_environment_policy.inherit="none"',
      "-",
    ],
    {
      cwd: path,
      env: { HOME: process.env["HOME"], PATH: process.env["PATH"] },
      stdin: Buffer.from(prompt),
      stderr: "ignore",
      timeout,
      killSignal: "SIGKILL",
    },
  );
  if (result.exitCode !== 0) return undefined;
  return reply.parse(JSON.parse(result.stdout.toString()));
}

function pending(path: string, files: string[]) {
  if (git(path, "diff", "--cached", "--name-only")) throw Error();
  const changed = git(
    path,
    "ls-files",
    "--modified",
    "--others",
    "--exclude-standard",
    "-z",
  )
    .split("\0")
    .filter(Boolean);
  const hash = new Bun.CryptoHasher("sha256");
  for (const file of changed) {
    if (!files.includes(file)) throw Error();
    const full = join(path, file);
    const info = lstatSync(full, { throwIfNoEntry: false });
    if (info && (!info.isFile() || realpathSync(full) !== full)) throw Error();
    hash.update(JSON.stringify([file, info?.mode, info?.size]));
    if (info) hash.update(readFileSync(full));
  }
  return { changed, edits: changed.length ? hash.digest("hex") : undefined };
}

function stage(path: string, files: string[], changed: string[]) {
  if (!changed.length) throw Error();
  git(path, "--literal-pathspecs", "add", "--", ...changed);
  const staged = git(
    path,
    "diff",
    "--cached",
    "--no-renames",
    "--name-only",
    "-z",
  )
    .split("\0")
    .filter(Boolean);
  if (!staged.length || staged.some((file) => !files.includes(file)))
    throw Error();
  return git(path, "write-tree");
}

function confirm(
  db: Database,
  path: string,
  previous: Checkpoint,
  requested: string,
  base: string,
  verify: (head: string) => void,
) {
  if (previous.tree !== requested || !previous.evidence) throw Error();
  if (previous.reason === "proposed") {
    verify(previous.candidate);
    if (
      git(path, "write-tree") !== requested ||
      git(path, "diff", "--name-only") ||
      git(path, "ls-files", "--others", "--exclude-standard")
    )
      throw Error();
    save(db, { ...previous, reason: "committing", next: "reconcile-commit" });
    git(
      path,
      "commit",
      "-m",
      previous.candidate !== base
        ? "Address supervised findings for #3"
        : "Implement supervised ticket #3",
    );
  } else if (previous.reason !== "committing") throw Error();
  const candidate = git(path, "rev-parse", "HEAD");
  verify(candidate);
  if (
    git(path, "show", "-s", "--format=%P", candidate) !== previous.candidate ||
    git(path, "rev-parse", candidate + "^{tree}") !== requested ||
    git(path, "status", "--porcelain")
  )
    throw Error();
  return save(db, {
    ...previous,
    candidate,
    reason: "implemented",
    next: previous.evidence.gaps.length ? "verify-gaps" : "independent-review",
  });
}

export function execute(
  db: Database,
  target: string,
  record: Assignment,
  command: "implement" | "commit",
  args: string[],
  checkScope: () => Scope,
): Checkpoint {
  const saved = progress(db);
  const previous = saved?.prior
    ? { ...saved, reason: saved.prior, prior: undefined }
    : saved;
  const { path, branch } = destination(record.id);
  const verify = (head: string) =>
    verifyTree(target, path, "refs/heads/" + branch, head);
  const diagnose = args[1] === "diagnose";
  const correction = args[1] === "correct";
  if (command === "implement") {
    if (args[0] !== "--supervised") throw Error();
    if (correction) {
      if (
        previous?.reason !== "implemented" ||
        args.length !== 4 ||
        args[2] !== previous.candidate
      )
        throw Error();
    } else if (diagnose) {
      if (args.length !== 2 || previous?.next !== "independent-diagnosis")
        throw Error();
    } else if (
      args.length !== 1 ||
      (previous &&
        ![
          "supervised-implementation",
          "local-diagnosis",
          "revisit-hypothesis",
        ].includes(previous.next))
    )
      throw Error();
  }
  let scope: Scope;
  try {
    scope = checkScope();
  } catch (error) {
    const current = previous ?? {
      candidate: record.revision,
      skills: [],
      attempts: 0,
      failures: [],
      elapsedMs: 0,
      next: "supervised-implementation" as const,
    };
    if (error instanceof TrackerUnavailable)
      return save(db, {
        ...current,
        reason: "connectivity",
        prior: previous?.reason,
      });
    return save(db, { ...current, reason: "scope", next: "operator-review" });
  }
  const { policy, title, specification } = scope;
  if (command === "commit") {
    if (!previous || args.length !== 1) throw Error();
    return confirm(
      db,
      path,
      previous,
      sha.parse(args[0]),
      record.revision,
      verify,
    );
  }

  const returnedFinding = correction
    ? z.string().trim().min(1).max(1000).parse(args[3])
    : undefined;
  const candidate = previous?.candidate ?? record.revision;
  verify(candidate);
  if (pending(path, policy.files).edits !== previous?.edits) throw Error();
  const acceptance = specification
    .split(/^## Acceptance criteria\s*$/m)[1]
    ?.split(/^## /m)[0]
    ?.match(/^[-*] \[ \] .+$/gm);
  if (!acceptance?.length) throw Error();
  const active: Checkpoint = {
    reason: "running",
    next: "operator-review",
    candidate,
    attempts: previous?.attempts ?? 0,
    failures: previous?.failures ?? [],
    elapsedMs: previous?.elapsedMs ?? 0,
    delegation: previous?.delegation,
    skills: diagnose
      ? ["diagnosing-bugs"]
      : [
          "loop-implement",
          "ponytail",
          "tdd",
          "melian-typescript",
          "melian-testing",
          "handoff",
        ],
  };
  if (!diagnose && active.failures.length)
    active.skills.push("diagnosing-bugs");
  const remaining = policy.seconds * 1000 - active.elapsedMs;
  if (remaining <= 0 || (!diagnose && active.attempts >= policy.attempts))
    return save(db, { ...active, reason: "budget" });
  const task = diagnose
    ? 'Independent read-only diagnosis only. Never delegate, modify files, or contact services. Return only {"kind":"diagnosed","finding":"configuration"} with finding configuration, implementation, test or inconclusive.'
    : "Follow $loop-implement. Its constraints and JSON response contract override supporting skill examples. Never delegate, use remote services or write Git metadata. Supply handoff as JSON only.";
  const prompt =
    active.skills
      .map((name) => "$" + name + "\n" + instructions[name])
      .join("\n") +
    "\n" +
    task +
    "\n" +
    JSON.stringify({
      repository: record.repository,
      ticket: record.issue,
      parent: record.parent,
      title,
      specification,
      acceptance,
      decisions: policy.decisions,
      prerequisites: [],
      worktree: path,
      base: record.revision,
      files: policy.files,
      returnedFinding,
      limits: {
        remainingMs: remaining,
        attempts: policy.attempts - active.attempts,
      },
      recovery: previous ?? null,
    });
  save(db, active);
  const start = performance.now();
  const elapsed = () => Math.ceil(performance.now() - start);
  try {
    const result = invoke(path, prompt, remaining, diagnose);
    const duration = elapsed();
    const current = { ...active, elapsedMs: active.elapsedMs + duration };
    if (duration >= remaining)
      return save(db, { ...current, reason: "budget" });
    try {
      checkScope();
    } catch (error) {
      return save(db, {
        ...current,
        reason: error instanceof TrackerUnavailable ? "connectivity" : "scope",
      });
    }
    verify(candidate);
    const { changed, edits } = pending(path, policy.files);
    if (!result)
      return save(db, {
        ...current,
        reason: "provider",
        edits,
        next: diagnose ? "independent-diagnosis" : "supervised-implementation",
      });
    if (diagnose) {
      const last = active.failures.at(-1);
      if (result.kind !== "diagnosed" || !last || edits !== previous?.edits)
        throw Error();
      return save(db, {
        ...current,
        reason: "diagnosed",
        edits,
        next: "supervised-implementation",
        delegation: {
          reason: "third-equivalent-failure",
          check: last,
          finding: result.finding,
          elapsedMs: duration,
        },
      });
    }
    switch (result.kind) {
      case "diagnosed":
        throw Error();
      case "handoff":
        return save(db, {
          ...current,
          edits,
          reason: "handoff",
          resume: result.resume,
          next: "supervised-implementation",
        });
      case "wait":
        return save(db, {
          ...current,
          edits,
          reason: result.reason,
          next:
            result.reason === "scope"
              ? "operator-review"
              : "supervised-implementation",
        });
      case "failed": {
        const failures = [...current.failures, result.check];
        const count = failures.filter((code) => code === result.check).length;
        const attempts = current.attempts + 1;
        const failed = { ...current, edits, failures, attempts };
        if (count === 3)
          return save(db, {
            ...failed,
            reason: "failed",
            next: "independent-diagnosis",
          });
        if (attempts >= policy.attempts)
          return save(db, { ...failed, reason: "budget" });
        return save(db, {
          ...failed,
          reason: "failed",
          next: count === 1 ? "local-diagnosis" : "revisit-hypothesis",
        });
      }
      case "ready": {
        if (result.acceptance.length !== acceptance.length) throw Error();
        const tree = stage(path, policy.files, changed);
        return save(db, {
          ...current,
          reason: "proposed",
          next: "confirm-local-commit",
          tree,
          evidence: result,
          attempts: active.attempts + 1,
        });
      }
    }
  } catch {
    save(db, {
      ...active,
      reason: "blocked",
      elapsedMs: active.elapsedMs + elapsed(),
    });
    throw Error();
  }
}
