import {
  retire,
  retirementReport,
  verifyFiles,
  type RetirementReport,
} from "./retirement";
import { api, githubFields, TrackerUnavailable } from "./github";
import { report } from "./report";
import { publish, verifyUnpublished } from "./publication";
import {
  integrate,
  reconcileIntegration,
  IntegrationBudgetExceeded,
} from "./integration";
import {
  git,
  verifyOwnership,
  verifyBranchOwner,
  verifyTree,
  runCommand,
  fetchBase,
  destination,
  prepareTree,
} from "./worktree";
import {
  implementationPolicy,
  type Checkpoint,
  instructions,
  execute,
  executionHistory,
  reconcileExecution,
  progress,
  savePublication,
  integrationWriter,
  integrationOutcome,
} from "./implementation";
import { reviewInstructions, verifyBlobs } from "./review";

import {
  protect,
  damaged,
  backup,
  readBackup,
  restore,
  integrity,
  hasArchive,
} from "./recovery";
import { Database } from "bun:sqlite";
import {
  mkdirSync,
  renameSync,
  readFileSync,
  realpathSync,
  lstatSync,
} from "node:fs";
import {
  directory,
  held,
  missionFile as file,
  project,
  initializeControl,
  workerLock,
  trackerWait,
  clearTrackerWait,
  guard,
  suspend,
  suspended,
  reactivate,
  operation,
  audit,
  recordDecision,
  rejectIncident,
  Denied,
} from "./authority";
import { dirname, join } from "node:path";
import { z } from "zod";

const login = z.string().regex(/^[a-zA-Z0-9-]{1,39}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const ticket = z.int().positive();
const scopeSchema = z
  .strictObject({
    issue: ticket,
    parent: ticket,
    prerequisites: z.array(
      z.strictObject({ issue: ticket, mission: z.uuid() }),
    ),
  })
  .refine(
    ({ issue, parent, prerequisites }) =>
      new Set([issue, parent, ...prerequisites.map((p) => p.issue)]).size ===
      prerequisites.length + 2,
  );
const mission = z.strictObject({
  id: z.uuid(),
  account: login,
  repository: z.literal(project.repository),
  issue: ticket,
  parent: ticket,
  prerequisites: z
    .array(
      z.strictObject({
        issue: ticket,
        revision: z.string().regex(/^[a-f0-9]{40}$/),
      }),
    )
    .optional(),
  base: z.literal(project.base),
  revision: z.string().regex(/^[a-f0-9]{40}$/),
  requirements: digest,
  comments: digest,
  parentContext: digest,
  policy: digest,
  replacement: z
    .strictObject({
      grants: z.array(z.uuid()).max(64),
      chargedMs: z.int().nonnegative(),
      chargedAttempts: z.int().positive().max(10).optional(),
    })
    .refine(
      (value) => value.grants.length > 0 || value.chargedAttempts !== undefined,
    )
    .optional(),
  target: digest,
  state: z.literal("waiting"),
  reason: z.literal("eligible"),
  next: z.literal("supervised-claim"),
  permissions: z.literal("read-only"),
});
function hash(data: unknown) {
  return new Bun.CryptoHasher("sha256")
    .update(JSON.stringify(data))
    .digest("hex");
}

function verifyTarget(input: string) {
  const target = realpathSync(input);
  if (
    !lstatSync(join(target, ".git")).isDirectory() ||
    [
      "GIT_DIR",
      "GIT_WORK_TREE",
      "GIT_COMMON_DIR",
      "GIT_INDEX_FILE",
      "GIT_OBJECT_DIRECTORY",
      "GIT_NAMESPACE",
    ].some((key) => process.env[key] !== undefined) ||
    runCommand(["git", "-C", target, "rev-parse", "--show-toplevel"]) !==
      target ||
    directory === target ||
    directory.startsWith(target + "/") ||
    import.meta.dir.startsWith(target + "/")
  )
    throw Error();
  for (const flags of [[], ["--push"]]) {
    const url = runCommand([
      "git",
      "-C",
      target,
      "remote",
      "get-url",
      ...flags,
      "--all",
      "origin",
    ]);
    if (url !== "https://github.com/" + project.repository + ".git")
      throw Error();
  }
  return target;
}

type Closure = { summary?: string };
function verifyIssue(
  repo: string,
  scope: z.infer<typeof scopeSchema>,
  tip: string,
  requirements: string,
  owner?: string,
  closure?: Closure,
) {
  const path = repo + "/issues/" + scope.issue;
  const content = {
    repository_url: z.literal("https://api.github.com/" + repo),
    title: z.string().min(1),
    body: z.string().min(1),
  };
  const issue = githubFields({
    ...content,
    number: z.literal(scope.issue),
    pull_request: z.never().optional(),
    state: closure ? z.enum(["open", "closed"]) : z.literal("open"),
    state_reason: z.string().nullable().optional(),
    closed_by: githubFields({ login: z.string() }).nullable().optional(),
    closed_at: z.iso.datetime().nullable().optional(),
    assignees: owner
      ? z.tuple([githubFields({ login: z.literal(owner) })])
      : z.array(z.never()),
    labels: z.array(githubFields({ name: z.string() })),
  }).parse(api(path));
  if (hash([issue.title, issue.body]) !== requirements) throw Error();
  if (
    !issue.labels.some((label) => label.name === "ready-for-agent") ||
    !/^## Acceptance criteria\s+[-*] \[ \] \S/m.test(issue.body)
  )
    throw Error();
  if (
    issue.state === "closed" &&
    (issue.state_reason !== "completed" ||
      issue.closed_by?.login !== owner ||
      !issue.closed_at)
  )
    throw Error();
  let comment: number | undefined;
  const comments = z
    .array(
      z.array(
        githubFields({
          body: z.string(),
          id: z.int().positive().optional(),
          user: githubFields({ login: z.string() }).nullable().optional(),
        }),
      ),
    )
    .min(1)
    .parse(api(path + "/comments", true))
    .flat()
    .flatMap(({ body, user, id }) => {
      if (body !== closure?.summary) return [{ body }];
      if (comment || !id || user?.login !== owner) throw Error();
      comment = id;
      return [];
    });
  const parent = githubFields({
    ...content,
    number: z.literal(scope.parent),
  }).parse(api(path + "/parent"));
  const blockers = z
    .array(
      z.array(
        githubFields({
          repository_url: content.repository_url,
          number: ticket,
          state: z.literal("closed"),
          state_reason: z.literal("completed"),
          closed_at: z.iso.datetime(),
          pull_request: z.never().optional(),
        }),
      ),
    )
    .min(1)
    .parse(api(path + "/dependencies/blocked_by", true))
    .flat();
  if (blockers.length !== scope.prerequisites.length) throw Error();
  const prerequisites = scope.prerequisites.map((prerequisite) => {
    const blocker = blockers.find((b) => b.number === prerequisite.issue);
    if (!blocker) throw Error();
    const archived = completed(
      join(directory, "completed-" + prerequisite.mission, "mission.sqlite"),
      prerequisite.mission,
    );
    if (
      archived.record.issue !== blocker.number ||
      archived.integration.closedAt !== blocker.closed_at
    )
      throw Error();
    const revision = archived.integration.revision;
    githubFields({
      status: z.enum(["identical", "ahead"]),
      merge_base_commit: githubFields({ sha: z.literal(revision) }),
    }).parse(api(repo + "/compare/" + revision + "..." + tip));
    return { issue: prerequisite.issue, revision };
  });
  return {
    prerequisites,
    comments: hash(comments),
    parentContext: hash(parent),
    issue,
    comment,
  };
}

function privateJSON(path: string): unknown {
  const info = lstatSync(path);
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    realpathSync(path) !== path ||
    info.uid !== process.getuid?.() ||
    (info.mode & 0o077) !== 0
  )
    throw Error();
  return JSON.parse(readFileSync(path, "utf8"));
}

function fileGrant(id: string) {
  return `files-${z.uuid().parse(id)}.json`;
}

// Keep the original fingerprint order so the previous runner remains verifiable.
const runnerSources = [
  "worker-bin/git",
  "worker-bin/gh",
  "report.ts",
  "recovery.ts",
  "implementation.ts",
  "review.ts",
  "github.ts",
  "publication.ts",
  "integration.ts",
  "hosted.ts",
  "authority.ts",
  "isolation.ts",
  "handoff.ts",
  "mission.ts",
  "worktree.ts",
];
const replacementInputs = [
  "delivery.ts",
  "loop",
  "package.json",
  "package-lock.json",
  "tsconfig.json",
];

function grants(
  replacement?: Mission["replacement"],
  runner = import.meta.dir,
  path = join(directory, "policy.json"),
) {
  const { account, requirements, implementation, permissions, scope } = z
    .strictObject({
      account: login,
      scope: scopeSchema,
      requirements: digest,
      implementation: implementationPolicy.optional(),
      permissions: z.array(operation).optional(),
    })
    .parse(privateJSON(path));
  const fileGroups: string[][] = [];
  if (replacement) {
    if (!implementation) throw Error();
    fileGroups.push([...implementation.files]);
    for (const id of replacement.grants) {
      const additions = implementationPolicy.shape.files.parse(
        privateJSON(join(dirname(path), fileGrant(id))),
      );
      fileGroups.push(additions);
      implementation.files.push(...additions);
    }
    const files = implementationPolicy.shape.files.parse(implementation.files);
    if (new Set(files.map((file) => file.toLowerCase())).size !== files.length)
      throw Error();
  }

  return {
    account,
    requirements,
    implementation,
    permissions,
    scope,
    policy: hash([
      project,
      scope,
      account,
      requirements,
      implementation,
      permissions,
      ...(replacement
        ? [
            replacement,
            fileGroups,
            ...replacementInputs.map((name) =>
              readFileSync(join(runner, name), "utf8"),
            ),
          ]
        : []),
      instructions,
      reviewInstructions,
      ...runnerSources.map((name) => readFileSync(join(runner, name), "utf8")),
      ...(runner === import.meta.dir ||
      lstatSync(join(runner, "retirement.ts"), { throwIfNoEntry: false })
        ? [readFileSync(join(runner, "retirement.ts"), "utf8")]
        : []),
    ]),
  };
}

function verifyGrants(record: Mission, runner = import.meta.dir) {
  try {
    const approved = grants(record.replacement, runner);
    if (
      approved.scope.issue === record.issue &&
      approved.scope.parent === record.parent &&
      approved.policy === record.policy
    )
      return approved;
  } catch {
    /* Unreadable authority cannot be used. */
  }
  suspend("tampering");
  throw new Denied("tampering");
}

function verifyIdentity(account: string) {
  const user = api("user");
  if (!githubFields({ login: z.literal(account) }).safeParse(user).success)
    throw new Denied("identity");
}

function snapshot(
  input: string,
  owner?: string,
  identity?: Pick<Mission, "id" | "replacement">,
  publishing = false,
  closure?: Closure,
) {
  const target = verifyTarget(input);
  const { id = crypto.randomUUID(), replacement } = identity ?? {};
  const { account, requirements, implementation, policy, scope } =
    grants(replacement);
  verifyIdentity(account);
  const repo = "repos/" + project.repository;
  githubFields({ full_name: z.literal(project.repository) }).parse(api(repo));
  const branch = githubFields({
    name: z.literal(project.base),
    commit: githubFields({ sha: z.string() }),
  }).parse(api(repo + "/branches/" + project.base));
  const { issue, comment, ...context } = verifyIssue(
    repo,
    scope,
    branch.commit.sha,
    requirements,
    owner,
    closure,
  );
  const record = mission.parse({
    ...project,
    issue: scope.issue,
    parent: scope.parent,
    id,
    account,
    revision: branch.commit.sha,
    requirements,
    ...context,
    target: hash(target),
    policy,
    replacement,
    state: "waiting",
    reason: "eligible",
    next: "supervised-claim",
    permissions: "read-only",
  });
  if (!publishing) clearTrackerWait();
  return { record, issue, implementation, comment };
}

function observeIntegration(root: string, record: Mission, summary?: string) {
  verifyGrants(record);
  const observed = snapshot(
    root,
    record.account,
    record,
    true,
    summary ? { summary } : {},
  );
  if (hash({ ...observed.record, revision: record.revision }) !== hash(record))
    throw Error();
  return {
    tip: observed.record.revision,
    closedAt:
      observed.issue.state === "closed"
        ? (observed.issue.closed_at ?? undefined)
        : undefined,
    comment: observed.comment,
  };
}

const phaseSchema = z.enum([
  "eligible",
  "claiming",
  "denied",
  "contested",
  "claimed",
  "creating",
  "verifying",
  "prepared",
]);
type Phase = z.infer<typeof phaseSchema>;
type Mission = z.infer<typeof mission>;

function load(db: Database) {
  const row = z
    .strictObject({ record: z.string() })
    .parse(db.query("SELECT record FROM mission WHERE id=1").get());
  const record = mission.parse(JSON.parse(row.record));
  // Older read-only missions remain inspectable but cannot acquire new authority.
  if (
    !db
      .query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='checkpoint'",
      )
      .get()
  )
    return { record, phase: "eligible" as const };
  const { phase } = z
    .strictObject({ phase: phaseSchema })
    .parse(
      db
        .query("SELECT phase FROM checkpoint ORDER BY rowid DESC LIMIT 1")
        .get(),
    );
  return { record, phase };
}

function status(record: Mission, phase: Phase) {
  if (phase === "eligible") return record;
  const next = {
    claiming: "reconcile-assignment",
    denied: "operator-review",
    contested: "operator-review",
    claimed: "verify-base",
    creating: "reconcile-worktree",
    verifying: "reconcile-worktree",
    prepared: "supervised-implementation",
  } as const;
  return {
    ...record,
    ...destination(record.id),
    reason: phase,
    next: next[phase],
  };
}

function assign(
  record: Mission,
): "accepted" | "denied" | "contested" | "unknown" {
  const path = "repos/" + record.repository + "/issues/" + record.issue;
  guard();
  const result = Bun.spawnSync(
    [
      "gh",
      "api",
      "--hostname",
      "github.com",
      "--method",
      "POST",
      path + "/assignees",
      "-f",
      "assignees[]=" + record.account,
    ],
    { stdin: "ignore", stderr: "ignore", timeout: 15000 },
  );
  let reply: unknown;
  try {
    reply = JSON.parse(result.stdout.toString());
  } catch {
    return "unknown";
  }
  if (result.exitCode !== 0) {
    const denied = githubFields({
      status: z.enum(["401", "403", "422"]),
    }).safeParse(reply);
    return denied.success ? "denied" : "unknown";
  }
  const assignment = githubFields({
    repository_url: z.literal(
      "https://api.github.com/repos/" + record.repository,
    ),
    number: z.literal(record.issue),
    assignees: z.tuple([githubFields({ login: z.literal(record.account) })]),
  });
  return assignment.safeParse(reply).success ? "accepted" : "contested";
}

async function exclusive<T>(action: () => T | Promise<T>): Promise<T> {
  // A separate SQLite writer lock survives checkpoint commits and is released on process death.
  const lockFile = join(directory, "claim.lock.sqlite");
  const lockInfo = lstatSync(lockFile, { throwIfNoEntry: false });
  if (lockInfo && !lockInfo.isFile()) throw Error();
  using lock = new Database(lockFile, {
    create: true,
  });
  lock.run("BEGIN IMMEDIATE");
  try {
    return await action();
  } finally {
    lock.run("ROLLBACK");
  }
}

async function writeMission<T>(
  action: (db: Database) => T | Promise<T>,
): Promise<T> {
  using db = new Database(file, { readwrite: true });
  integrity(db);
  protect(db);
  try {
    return await action(db);
  } finally {
    backup(db);
  }
}
function withLock<T>(action: (db: Database) => T | Promise<T>): Promise<T> {
  return exclusive(() => writeMission(action));
}

function reconcileClaim(
  db: Database,
  id: string,
  target: string,
  approved: boolean,
  permit: () => void,
) {
  const { record, phase } = load(db);
  function save(
    step: Phase,
    decision: "intent" | "confirmed" | "rejected" | "unknown",
  ) {
    db.run("INSERT INTO checkpoint(phase, decision) VALUES (?,?)", [
      step,
      decision,
    ]);
  }
  if (phase === "prepared" && progress(db)) throw Error();
  if (phase === "denied" || phase === "contested") throw Error();
  if (
    id !== record.id ||
    hash(target) !== record.target ||
    (phase === "eligible" && !approved)
  ) {
    save(phase, "rejected");
    throw Error();
  }
  function check(owned: boolean) {
    const { record: observed } = snapshot(
      target,
      owned ? record.account : undefined,
      record,
    );
    if (hash(observed) !== hash(record)) throw Error();
  }
  if (phase === "prepared") save("verifying", "intent");
  if (phase === "eligible") {
    try {
      check(false);
    } catch (error) {
      save("eligible", "rejected");
      throw error;
    }
    verifyIdentity(record.account);
    permit();
    save("claiming", "intent");
    const outcome = assign(record);
    if (outcome === "unknown") {
      save("claiming", "unknown");
      throw Error();
    }
    if (outcome !== "accepted") {
      save(outcome, "rejected");
      throw Error();
    }
  }
  check(true);
  if (phase !== "eligible") permit();
  let stage = phase === "verifying" ? "prepared" : phase;
  if (stage === "eligible" || stage === "claiming") {
    save("claimed", "confirmed");
    stage = "claimed";
  }
  verifyGrants(record);
  fetchBase(target, record.base, record.revision);
  check(true);
  verifyGrants(record);
  prepareTree(target, id, record.revision, stage, () =>
    save("creating", "intent"),
  );
  check(true);
  if (record.replacement) verifyCleanOwnership(target, record);
  save("prepared", "confirmed");
  return status(record, "prepared");
}

// A transport outage cannot resolve the outcome of an earlier write.
function pendingRemoteWrite(db: Database): boolean {
  if (load(db).phase === "claiming") return true;
  const current = progress(db);
  if (current?.integration)
    return integrationOutcome(current.integration.stage) === "unconfirmed";
  const stage = current?.publication?.stage;
  return (
    stage !== undefined &&
    ["pushing", "creating", "updating", "marking"].includes(stage)
  );
}

async function runOperation(db: Database, args: string[]) {
  const [command, issueArgument, target, ...rest] = args;

  const { record, phase } = load(db);
  const parsed = operation.safeParse(command);
  let action = parsed.success ? parsed.data : ("unknown" as const);
  if (command === "implement" && rest[1] === "diagnose") action = "diagnose";
  let authorized = false;
  let evidence = record.requirements;
  let originalRunner = import.meta.dir;
  let activeRecord = record;
  function permit(reference = record.requirements) {
    guard();
    verifyGrants(record, originalRunner);
    if (activeRecord !== record) verifyGrants(activeRecord);
    authorized = true;
    evidence = reference;
    recordDecision(db, record, action, "validated", "pending", evidence);
  }
  try {
    guard();
    if (
      action === "unknown" ||
      command === "diagnose" ||
      action === "retire" ||
      !target ||
      issueArgument !== record.id
    )
      throw Error();
    const root = realpathSync(target);
    if (hash(root) !== record.target) throw Error();
    if (process.env["MELIAN_LOOP_READ_ONLY"] !== undefined)
      throw new Denied("runtime");
    const checkpoint = progress(db);
    if (action === "integrate" && rest[0] === "--verify-merged-with") {
      const [, previous, revision, approvedPolicy] = z
        .tuple([
          z.literal("--verify-merged-with"),
          z.string().min(1),
          z.string().regex(/^[a-f0-9]{40}$/),
          digest,
        ])
        .parse(rest);
      if (
        checkpoint?.integration?.revision !== revision ||
        !["merged", "checking", "commenting", "commented", "closing"].includes(
          checkpoint.integration.stage,
        )
      )
        throw Error();
      // Keep the original policy and ledger intact. Pin the reviewed recovery
      // runner for this call and recheck both grants before each side effect.
      originalRunner = realpathSync(previous);
      verifyGrants(record, originalRunner);
      if (grants(record.replacement).policy !== approvedPolicy)
        throw new Denied("grant");
      activeRecord = { ...record, policy: approvedPolicy };
      recordDecision(
        db,
        record,
        action,
        "validated",
        "pending",
        activeRecord.policy,
      );
    }
    const grant = verifyGrants(record, originalRunner);
    if (
      (grant.permissions && !grant.permissions.includes(action)) ||
      (action !== "claim" && !grant.implementation)
    )
      throw new Denied("grant");
    if (checkpoint?.integration && action !== "integrate") throw Error();
    if (action === "integrate") {
      if (!grant.permissions?.includes("integrate")) throw new Denied("grant");
      if (phase !== "prepared" || !checkpoint || !grant.implementation?.review)
        throw Error();
      const result = await integrate({
        current: checkpoint,
        record: activeRecord,
        target: root,
        args: activeRecord === record ? rest : [],
        policy: grant.implementation.review,
        handoff: grant.implementation.handoff,
        seconds: grant.implementation.seconds,
        authorize: () => {
          verifyIdentity(record.account);
          permit(checkpoint.candidate);
        },
        observe: (summary) => observeIntegration(root, activeRecord, summary),
        refresh: (state) => savePublication(db, checkpoint, state),
        save: integrationWriter(db, checkpoint),
      });
      clearTrackerWait();
      if (result.next !== "complete") process.exitCode = 1;
      let outcome: "integrated" | "closed" | "regression" | "failed" =
        "integrated";
      if (result.next === "complete") outcome = "closed";
      if (result.next === "suspended") outcome = "regression";
      if (result.next === "operator-review") outcome = "failed";
      recordDecision(
        db,
        record,
        action,
        "validated",
        outcome,
        result.integration?.revision,
      );
      return { ...status(record, phase), ...result };
    }
    if (action === "claim") {
      if (
        rest.length &&
        (rest.length !== 1 || rest[0] !== "--approve-assignment")
      )
        throw Error();
      const result = reconcileClaim(
        db,
        record.id,
        root,
        rest.length === 1,
        permit,
      );
      recordDecision(db, record, "claim", "validated", "prepared");
      return result;
    }
    if (
      phase !== "prepared" ||
      (command !== "publish" &&
        command !== "implement" &&
        command !== "commit" &&
        command !== "review")
    )
      throw Error();
    const offline =
      action === "implement" &&
      rest[0] === "--supervised" &&
      rest[1] === "--offline";
    const source = rest[2];
    if (
      offline &&
      (!source || rest.length !== 3 || progress(db)?.prior !== "handoff")
    )
      throw Error();
    function check() {
      const current = verifyGrants(record);
      if (offline && source && current.implementation) {
        verifyTarget(root);
        const { title, body } = z
          .strictObject({ title: z.string(), body: z.string() })
          .parse(JSON.parse(readFileSync(source, "utf8")));
        if (hash([title, body]) !== record.requirements)
          throw new Denied("invalid");
        return { policy: current.implementation, title, specification: body };
      }
      const observed = snapshot(
        root,
        record.account,
        record,
        action === "publish",
      );
      if (hash(observed.record) !== hash(record) || !observed.implementation)
        throw Error();
      return {
        policy: observed.implementation,
        title: observed.issue.title,
        specification: observed.issue.body,
      };
    }
    if (action === "publish") {
      const current = progress(db);
      if (!grant.permissions?.includes("publish")) throw new Denied("grant");
      if (
        !current ||
        !["reviewed", "publication"].includes(current.reason) ||
        rest.length !== 3 ||
        rest[0] !== "--approve-publication" ||
        rest[1] !== record.revision ||
        rest[2] !== current.candidate
      )
        throw Error();
      check();
      const result = publish({
        target: root,
        record,
        current,
        authorize: () => {
          check();
          verifyIdentity(record.account);
          permit(current.candidate);
        },
        save: (publication) => savePublication(db, current, publication),
      });
      clearTrackerWait();
      if (result.next !== "human-review") process.exitCode = 1;
      recordDecision(
        db,
        record,
        action,
        "validated",
        result.reason === "review-blocked" ? "review-blocked" : "published",
        current.candidate,
      );
      return { ...status(record, phase), ...result };
    }
    const result = await execute(
      db,
      root,
      record,
      action,
      offline ? rest.slice(0, 1) : rest,
      check,
      permit,
      offline,
      grant.implementation?.files ?? [],
    );
    guard();
    const outcome = result.reason;
    if (
      outcome === "integration" ||
      outcome === "publication" ||
      outcome === "running" ||
      outcome === "reviewing" ||
      outcome === "committing" ||
      outcome === "staging"
    )
      throw Error();
    const completed = [
      "implemented",
      "reviewed",
      "proposed",
      "diagnosed",
      "handoff",
    ].includes(offline ? (result.prior ?? outcome) : outcome);
    if (!completed) process.exitCode = 1;
    recordDecision(
      db,
      record,
      action,
      authorized || completed ? "validated" : "invalid",
      outcome,
      action === "review"
        ? result.candidate
        : (result.tree ?? result.candidate),
    );
    return { ...status(record, phase), ...result };
  } catch (error) {
    let reason: "validated" | "invalid" | Denied["reason"] = authorized
      ? "validated"
      : "invalid";
    if (error instanceof Denied) reason = error.reason;
    let outcome: "budget" | "connectivity" | "unconfirmed" = "unconfirmed";
    if (error instanceof IntegrationBudgetExceeded) outcome = "budget";
    if (error instanceof TrackerUnavailable && !pendingRemoteWrite(db))
      outcome = "connectivity";
    recordDecision(db, record, action, reason, outcome, evidence);
    throw error;
  }
}

export type MissionProgress = Pick<
  ReturnType<typeof inspect>,
  "reason" | "next" | "replacement"
>;

function inspect(db: Database) {
  const { record, phase } = load(db);
  const current = {
    ...status(record, phase),
    ...(phase === "prepared" ? progress(db) : undefined),
  } as const;
  const reason = held(db);
  if (current.reason === "manual-changes") return current;
  if (!reason) {
    const waiting = trackerWait();
    if (waiting && Date.now() < waiting.retryAt)
      return {
        ...current,
        reason: "connectivity",
        retryAt: Math.max(waiting.retryAt, current.retryAt ?? 0),
        next: "wait-for-connectivity",
      } as const;
    return current;
  }
  if (reason === "recovered" || reason === "unverified")
    return {
      ...status(record, phase),
      reason,
      next: reason === "recovered" ? "manual-resume" : "operator-review",
    } as const;
  return {
    ...status(record, phase),
    priorStep: current.reason,
    reason,
    next: "manual-resume",
  } as const;
}

function controlMission(
  db: Database,
  command: "pause" | "stop" | "resume",
  id: string,
  target?: string,
  reviewed = false,
) {
  const { record, phase } = load(db);
  try {
    if (record.id !== id) throw Error();
    const prior = held(db);
    let reconcile: (() => boolean) | undefined;
    if (
      prior === "unverified" ||
      (prior === "recovered" && command !== "resume")
    )
      throw Error();
    let confirmed: Phase | undefined;
    if (command === "resume") {
      guard(true);
      if (phase === "denied" || phase === "contested") throw Error();
      if (!target || process.env["MELIAN_LOOP_READ_ONLY"] !== undefined)
        throw Error();
      verifyGrants(record);
      const root = verifyTarget(target);
      if (hash(root) !== record.target) throw Error();
      const current = progress(db);
      if (
        current &&
        (current.integration ||
          (current.next === "human-review" &&
            verifyGrants(record).permissions?.includes("integrate")))
      ) {
        if (reviewed || phase !== "prepared") throw Error();
        const save = integrationWriter(db, current);
        const state = reconcileIntegration({
          current,
          record,
          save,
          observe: (summary) => observeIntegration(root, record, summary),
        });
        if (state)
          reconcile = () => {
            save(state);
            return true;
          };
      }
      if (!reconcile) {
        const observed = snapshot(
          root,
          phase === "eligible" ? undefined : record.account,
          record,
        );
        if (hash(observed.record) !== hash(record)) throw Error();
        if (phase === "prepared") {
          reconcile = () =>
            reconcileExecution(
              db,
              root,
              record,
              observed.implementation?.files ?? [],
              reviewed,
            );
        } else {
          if (reviewed) throw Error();
          const { path, branch } = destination(id);
          const ref = "refs/heads/" + branch;
          const exists = lstatSync(path, { throwIfNoEntry: false });
          if (phase === "verifying" || (phase === "creating" && exists)) {
            verifyTree(root, path, ref, record.revision);
            if (record.replacement) verifyCleanOwnership(root, record);
            confirmed = "prepared";
          } else {
            if (exists || git(root, "for-each-ref", "--format=%(refname)", ref))
              throw Error();
            if (phase === "claiming") confirmed = "claimed";
          }
        }
      }
      guard(true);
    } else if (target || (prior === "stopped" && command === "pause"))
      throw Error();
    const decision = (
      { pause: "paused", stop: "stopped", resume: "resumed" } as const
    )[command];
    db.transaction(() => {
      if (held(db) !== prior) throw Error();
      if (reconcile && !reconcile()) {
        recordDecision(db, record, command, "invalid", "manual-changes");
        process.exitCode = 1;
        return;
      }
      if (confirmed)
        db.run(
          "INSERT INTO checkpoint(phase, decision) VALUES (?, 'confirmed')",
          [confirmed],
        );
      db.run("INSERT INTO operator_control(decision) VALUES (?)", [decision]);
      recordDecision(db, record, command, "validated", decision);
    }).immediate();
    return inspect(db);
  } catch (error) {
    recordDecision(
      db,
      record,
      command,
      error instanceof Denied ? error.reason : "invalid",
      "blocked",
    );
    throw error;
  }
}

function latestBackup(path?: string) {
  return readBackup((db) => {
    const { record } = load(db);
    progress(db);
    audit(db);
    return record.id;
  }, path);
}

function completed(path: string, id: string) {
  const info = lstatSync(path);
  if (
    !info.isFile() ||
    info.uid !== process.getuid?.() ||
    info.nlink !== 1 ||
    info.mode & 0o077 ||
    realpathSync(path) !== path
  )
    throw Error();
  using db = new Database(path, { readonly: true });
  integrity(db);
  const { record, phase } = load(db);
  const checkpoint = progress(db);
  if (
    record.id !== id ||
    phase !== "prepared" ||
    held(db) ||
    checkpoint?.integration?.stage !== "done" ||
    checkpoint.next !== "complete" ||
    audit(db).some(
      (entry) => entry.mission !== id || entry.ticket !== record.issue,
    )
  )
    throw Error();
  return { record, integration: checkpoint.integration, checkpoint };
}

function archiveProof(bytes: string, additions: string[]) {
  return additions.length
    ? hash([bytes, ...additions.map(privateJSON)])
    : hash(bytes);
}

function archive(id: string, target?: string) {
  guard();
  if (process.env["MELIAN_LOOP_READ_ONLY"] !== undefined || damaged())
    throw Error();
  const { record } = completed(file, id);
  const destination = join(directory, "completed-" + z.uuid().parse(id));
  const folder = lstatSync(destination, { throwIfNoEntry: false });
  if (
    folder &&
    (!folder.isDirectory() ||
      folder.uid !== process.getuid?.() ||
      folder.mode & 0o077)
  )
    throw Error();
  function locate(name: string) {
    const src = join(directory, name);
    const dest = join(destination, name);
    const moved = lstatSync(dest, { throwIfNoEntry: false });
    if (moved && lstatSync(src, { throwIfNoEntry: false })) throw Error();
    return { src, dest, path: moved ? dest : src };
  }
  const policy = locate("policy.json");
  const recovery = locate("recovery.sqlite");
  const snapshot = latestBackup(recovery.path);
  if (!snapshot.current || snapshot.id !== id) throw Error();
  const info = lstatSync(policy.path);
  if (
    !info.isFile() ||
    info.uid !== process.getuid?.() ||
    info.mode & 0o077 ||
    info.nlink !== 1
  )
    throw Error();
  const bytes = readFileSync(policy.path, "utf8");
  const additions =
    record.replacement?.grants.map((id) => locate(fileGrant(id))) ?? [];
  const proof = archiveProof(
    bytes,
    additions.map((item) => item.path),
  );
  const intent = (() => {
    using db = new Database(file, { readonly: true });
    return audit(db).at(-1);
  })();
  if (intent?.operation === "archive" && intent.outcome === "archiving") {
    if (intent.evidence !== proof) rejectIncident("tampering");
  } else {
    if (folder) throw Error();
    // The completed pilot predates ticket scopes. Its old grant can only be retired.
    if (
      record.issue === 3 &&
      record.parent === 2 &&
      record.prerequisites === undefined
    ) {
      const old = JSON.parse(bytes);
      if (
        old.account !== record.account ||
        old.requirements !== record.requirements ||
        old.scope !== undefined
      )
        rejectIncident("tampering");
    } else verifyGrants(record);
    using db = new Database(file, { readwrite: true });
    protect(db);
    // The intent and its recovery snapshot must survive a crash together.
    backup(db, () =>
      recordDecision(db, record, "archive", "validated", "archiving", proof),
    );
  }
  if (!folder) mkdirSync(destination, { mode: 0o700 });
  // Move the live database last. A retry resolves each earlier move by identity.
  for (const item of [
    policy,
    ...additions,
    recovery,
    locate("mission.sqlite"),
  ]) {
    guard();
    if (item.path === item.src) renameSync(item.src, item.dest);
  }
  return archived(id, target);
}

function archived(
  id: string,
  input?: string,
): {
  id: string;
  state: "archived";
  retirement: RetirementReport;
} {
  const result: { id: string; state: "archived" } = { id, state: "archived" };
  const folder = join(directory, "completed-" + z.uuid().parse(id));
  const path = join(folder, "mission.sqlite");
  const policy = join(folder, "policy.json");
  const recovery = join(folder, "recovery.sqlite");
  function archiveIdentity() {
    return [folder, path, policy, recovery].map((name) => {
      const info = lstatSync(name, { bigint: true });
      if (
        realpathSync(name) !== name ||
        info.uid !== BigInt(process.getuid?.() ?? -1) ||
        (info.mode & 0o077n) !== 0n ||
        (name === folder
          ? !info.isDirectory()
          : !info.isFile() || info.nlink !== 1n)
      )
        throw Error();
      return [info.dev, info.ino, info.birthtimeNs].map(String);
    });
  }
  const { record, integration, checkpoint } = completed(path, id);
  try {
    const identity = hash(archiveIdentity());
    function validateArchive() {
      if (hash(archiveIdentity()) !== identity) throw Error();
      guard();
      if (
        process.env["MELIAN_LOOP_READ_ONLY"] !== undefined ||
        lstatSync(file, { throwIfNoEntry: false })
      )
        throw Error();
      const control = join(directory, "control.sqlite");
      const info = lstatSync(control);
      const archiveInfo = lstatSync(folder);
      if (
        !info.isFile() ||
        info.nlink !== 1 ||
        info.uid !== process.getuid?.() ||
        realpathSync(control) !== control ||
        !archiveInfo.isDirectory() ||
        archiveInfo.uid !== process.getuid?.() ||
        archiveInfo.mode & 0o077 ||
        realpathSync(folder) !== folder
      )
        throw Error();
      using controlDb = new Database(control, { readonly: true });
      integrity(controlDb);
      const current = completed(path, id);
      if (
        hash(current.record) !== hash(record) ||
        hash(current.checkpoint) !== hash(checkpoint)
      )
        throw Error();
      const snapshot = latestBackup(recovery);
      const bytes = readFileSync(policy, "utf8");
      using db = new Database(path, { readonly: true });
      const history = audit(db);
      const intent = history.at(-1);
      using copy = Database.deserialize(snapshot.data, true);
      const backup = load(copy);
      if (
        backup.phase !== "prepared" ||
        held(copy) ||
        hash(backup.record) !== hash(record) ||
        hash(progress(copy)) !== hash(checkpoint) ||
        hash(audit(copy)) !== hash(history)
      )
        throw Error();
      if (
        !snapshot.current ||
        snapshot.id !== id ||
        intent?.operation !== "archive" ||
        intent.outcome !== "archiving" ||
        intent.evidence !==
          archiveProof(
            bytes,
            record.replacement?.grants.map((id) =>
              join(folder, fileGrant(id)),
            ) ?? [],
          )
      )
        throw Error();
      return z
        .object({ permissions: z.array(operation).optional() })
        .parse(JSON.parse(bytes));
    }
    const authority = validateArchive();
    using lock = workerLock();
    if (!authority.permissions?.includes("retire"))
      return {
        ...result,
        retirement: retirementReport(folder, id, {
          state: "retained",
          reason: "permission-required",
        }),
      };
    if (!input)
      return {
        ...result,
        retirement: retirementReport(folder, id, {
          state: "pending",
          reason: "target-required",
        }),
      };
    const target = verifyTarget(input);
    function authorize() {
      if (!lock.inTransaction) throw Error();
      if (!validateArchive().permissions?.includes("retire")) throw Error();
      const approved = grants(record.replacement, import.meta.dir, policy);
      if (
        approved.policy !== record.policy ||
        approved.account !== record.account ||
        approved.scope.issue !== record.issue ||
        approved.scope.parent !== record.parent ||
        verifyTarget(target) !== target ||
        hash(target) !== record.target
      )
        throw Error();
      verifyIdentity(record.account);
    }
    return {
      ...result,
      retirement: retire(
        target,
        folder,
        record,
        checkpoint,
        integration,
        authorize,
      ),
    };
  } catch {
    return {
      ...result,
      retirement: retirementReport(folder, id, {
        state: "pending",
        reason: "verify-control-and-archive",
      }),
    };
  }
}

function initializeMission(
  db: Database,
  record: Mission,
  phase: "eligible" | "claimed",
) {
  db.run("CREATE TABLE mission(id INTEGER PRIMARY KEY, record TEXT NOT NULL)");

  db.run(
    "CREATE TABLE execution(record TEXT NOT NULL, proof TEXT NOT NULL, recorded_at INTEGER NOT NULL DEFAULT (unixepoch()))",
  );
  db.run(
    "CREATE TABLE audit(event TEXT NOT NULL, recorded_at INTEGER NOT NULL DEFAULT (unixepoch()))",
  );
  db.run(
    "CREATE TABLE operator_control(decision TEXT NOT NULL, recorded_at INTEGER NOT NULL DEFAULT (unixepoch()))",
  );
  recordDecision(
    db,
    record,
    phase === "claimed" ? "restart" : "start",
    "validated",
    phase,
  );
  db.run("INSERT INTO mission VALUES(1, ?)", [JSON.stringify(record)]);
  db.run(
    "CREATE TABLE checkpoint(phase TEXT NOT NULL, decision TEXT NOT NULL, recorded_at INTEGER NOT NULL DEFAULT (unixepoch()))",
  );
  db.run("INSERT INTO checkpoint(phase,decision) VALUES (?,'confirmed')", [
    phase,
  ]);
}

function extendFiles(record: Mission, chargedMs: number) {
  return {
    grants: [...(record.replacement?.grants ?? []), record.id],
    chargedMs,
  };
}

function replaceCandidate(record: Mission, current: Checkpoint) {
  if (
    current.reason !== "review-blocked" ||
    current.next !== "operator-review" ||
    current.review?.result !== "protected" ||
    current.feedback?.length ||
    current.attempts < 1 ||
    !current.tree ||
    current.candidate === record.revision
  )
    throw Error();
  return {
    grants: record.replacement?.grants ?? [],
    chargedMs: current.elapsedMs,
    chargedAttempts: current.attempts,
  };
}

function verifyCleanOwnership(
  target: string,
  record: Mission,
  head = record.revision,
) {
  const { path, branch } = destination(record.id);
  verifyTree(target, path, "refs/heads/" + branch, head);
  verifyOwnership(target, path);
  verifyBranchOwner(target, record.id);
  verifyFiles(path, head);
}

function verifyReplacement(
  target: string,
  record: Mission,
  base: string,
  candidate?: string,
) {
  if (
    git(target, "rev-parse", "--verify", "refs/remotes/origin/develop") !==
      base ||
    git(target, "merge-base", record.revision, base) !== record.revision
  )
    throw Error();
  // Compare to fetched Git objects, never execute a file from the target.
  const inputs = [
    ...[...runnerSources, "retirement.ts", ...replacementInputs].map(
      (name) => "tools/loop/" + name,
    ),
    "AGENTS.md",
    ...[...Object.keys(instructions), "code-review"].map(
      (name) => ".agents/skills/" + name + "/SKILL.md",
    ),
  ];
  const entries = git(target, "ls-tree", "-rz", base, "--", ...inputs)
    .split("\0")
    .filter(Boolean);
  const found = new Set(entries.map((entry) => entry.split("\t")[1]));
  if (
    entries.length !== inputs.length ||
    inputs.some((path) => !found.has(path))
  )
    throw Error();
  verifyBlobs(realpathSync(join(import.meta.dir, "../..")), entries);
  verifyCleanOwnership(target, record, candidate);
}

// Reuse the confirmed assignment only. Never transfer an edit, verdict or publication.
function restart(id: string, target: string, args: string[]) {
  using lock = workerLock();
  using db = new Database(file, { readwrite: true });
  integrity(db);
  const { record, phase } = load(db);
  const prior = latestBackup();
  if (!prior.current || prior.id !== record.id) throw Error();
  // Never rotate a good snapshot with damaged live state on a denial.
  const current = progress(db);
  const history = audit(db);
  if (args[0] === "--approve-files" || args[0] === "--approve-candidate") {
    using copy = Database.deserialize(prior.data, true);
    if (
      hash(load(copy)) !== hash({ record, phase }) ||
      held(copy) !== held(db) ||
      hash(executionHistory(copy)) !== hash(executionHistory(db)) ||
      hash(audit(copy)) !== hash(history)
    )
      throw Error();
  }
  protect(db);
  try {
    const previousPath = z.string().min(1);
    const revision = z.string().regex(/^[a-f0-9]{40}$/);
    const [mode, runner, base, approval, candidate] = z
      .union([
        z.tuple([z.literal("--approve-restart"), previousPath, revision]),
        z.tuple([z.literal("--approve-files"), previousPath, revision, digest]),
        z.tuple([
          z.literal("--approve-candidate"),
          previousPath,
          revision,
          digest,
          revision,
        ]),
      ])
      .parse(args);
    guard(true);
    if (process.env["MELIAN_LOOP_READ_ONLY"] !== undefined)
      throw new Denied("runtime");

    if (
      record.id !== id ||
      phase !== "prepared" ||
      held(db) !== "stopped" ||
      !current ||
      current.publication ||
      current.integration ||
      (mode !== "--approve-files" && base === record.revision)
    )
      throw Error();
    const previous = realpathSync(runner);
    if (
      !lstatSync(join(previous, "mission.ts"), {
        throwIfNoEntry: false,
      })?.isFile()
    )
      throw Error();
    verifyGrants(record, previous);
    const old = destination(id);
    verifyTree(
      verifyTarget(target),
      old.path,
      "refs/heads/" + old.branch,
      candidate ?? record.revision,
    );
    let replacement: Mission["replacement"];
    if (mode === "--approve-candidate") {
      replacement = replaceCandidate(record, current);
      if (
        candidate !== current.candidate ||
        git(old.path, "rev-parse", "HEAD^{tree}") !== current.tree ||
        git(target, "merge-base", record.revision, candidate) !==
          record.revision ||
        git(target, "merge-base", base, candidate) !== record.revision ||
        executionHistory(db).some(
          (step) => step.publication || step.integration,
        )
      )
        throw Error();
      verifyUnpublished(target, old.branch, candidate, base);
    } else {
      if (
        current.reason !== "scope" ||
        current.candidate !== record.revision ||
        current.attempts !== 0 ||
        current.tree ||
        current.review
      )
        throw Error();
      replacement = approval
        ? extendFiles(record, current.elapsedMs)
        : record.replacement && {
            ...record.replacement,
            chargedMs: current.elapsedMs,
          };
      if (
        approval &&
        (current.edits ||
          current.startedAt !== undefined ||
          current.evidence ||
          current.reviewTrace ||
          current.feedback ||
          current.failures.length)
      )
        throw Error();
    }
    const fresh = snapshot(target, record.account, {
      id: crypto.randomUUID(),
      replacement,
    }).record;
    const approved = verifyGrants(fresh);
    if (
      fresh.revision !== base ||
      (approval &&
        (approved.policy !== approval ||
          !approved.implementation ||
          current.attempts >= approved.implementation.attempts ||
          current.elapsedMs >= approved.implementation.seconds * 1000)) ||
      (approved.permissions && !approved.permissions.includes("claim")) ||
      hash({
        ...fresh,
        id,
        revision: record.revision,
        policy: record.policy,
        replacement: record.replacement,
      }) !== hash(record)
    )
      throw Error();
    if (approval) {
      verifyIdentity(record.account);
      verifyReplacement(target, record, base, candidate);
    }
    // Both grants must still match after the network and filesystem checks.
    verifyGrants(record, previous);
    verifyGrants(fresh);
    guard(true);
    backup(db, () => {
      if (held(db) !== "stopped" || load(db).record.id !== id) throw Error();
      const prefix = "prior_" + z.uuid().parse(id).replaceAll("-", "") + "_";
      for (const table of [
        "mission",
        "execution",
        "operator_control",
        "audit",
        "checkpoint",
      ])
        db.run("ALTER TABLE " + table + " RENAME TO " + prefix + table);
      db.run(
        "ALTER TABLE recovery.snapshots RENAME TO " + prefix + "snapshots",
      );
      db.run(
        "CREATE TABLE recovery.snapshots(data BLOB NOT NULL, digest TEXT NOT NULL, current TEXT)",
      );
      initializeMission(db, fresh, "claimed");
    });
    return status(fresh, "claimed");
  } catch (error) {
    // Use the previous runner's vocabulary so it can still inspect a denial.
    backup(db, () =>
      recordDecision(
        db,
        record,
        "unknown",
        error instanceof Denied ? error.reason : "invalid",
        "blocked",
      ),
    );
    throw error;
  }
}

async function main() {
  process.umask(0o077);
  const [command, issueArgument, target, ...rest] = process.argv.slice(2);
  for (let path = directory; path !== dirname(path); path = dirname(path)) {
    if (lstatSync(join(path, ".git"), { throwIfNoEntry: false })) throw Error();
  }
  const existing = lstatSync(file, { throwIfNoEntry: false });
  const rootInfo = lstatSync(directory);
  if (rootInfo.uid !== process.getuid?.() || (rootInfo.mode & 0o077) !== 0)
    throw Error();
  if (
    realpathSync(directory) !== directory ||
    (existing && (!existing.isFile() || existing.nlink !== 1))
  )
    throw Error();
  if (command === "emergency-stop" && issueArgument === undefined) {
    const stopped = suspend("emergency-stop");
    if (existing && !damaged()) {
      await writeMission((db) =>
        recordDecision(
          db,
          load(db).record,
          "emergency-stop",
          "validated",
          "stopped",
        ),
      );
    }
    return stopped;
  }
  if (
    existing &&
    command === "recover" &&
    issueArgument &&
    target === undefined
  ) {
    return exclusive(async () => {
      if (!damaged()) {
        await writeMission((db) =>
          recordDecision(db, load(db).record, "recover", "invalid", "blocked"),
        );
        throw Error();
      }
      if (process.env["MELIAN_LOOP_READ_ONLY"] !== undefined) throw Error();
      const copy = latestBackup();
      if (copy.id !== issueArgument) throw Error();
      restore(copy.data, copy.current, (db) =>
        recordDecision(
          db,
          load(db).record,
          "recover",
          "validated",
          copy.current ? "recovered" : "unverified",
        ),
      );
      return writeMission((db) => ({ ...inspect(db), ...suspended() }));
    });
  }
  if (existing && command === "fingerprint" && issueArgument) {
    using db = new Database(file, { readonly: true });
    const { record } = load(db);
    if (target === undefined) {
      guard();
      return grants(record.replacement, realpathSync(issueArgument)).policy;
    }
    guard(true);
    if (
      (target !== "--add-files" && target !== "--replace-candidate") ||
      rest.length !== 1 ||
      rest[0] !== record.id ||
      held(db) !== "stopped"
    )
      throw Error();
    const current = progress(db);
    if (!current) throw Error();
    return grants(
      target === "--replace-candidate"
        ? replaceCandidate(record, current)
        : extendFiles(record, current.elapsedMs),
      realpathSync(issueArgument),
    ).policy;
  }
  if (command === "status" && issueArgument === undefined) {
    const incident = suspended();
    if (!existing && incident) return incident;
    if (existing && damaged())
      return {
        state: "waiting",
        id: latestBackup().id,
        reason: "damaged",
        next: "recover",
        ...incident,
      };
    using db = new Database(file, { readonly: true });
    try {
      return { ...inspect(db), ...incident };
    } catch (error) {
      if (error instanceof Denied && error.reason === "tampering")
        return suspended();
      throw error;
    }
  }
  if (existing && command === "report") {
    using db = new Database(file, { readonly: true });
    try {
      return db.transaction(() =>
        report(db, inspect(db), existing.size, process.argv.slice(3)),
      )();
    } catch (error) {
      // Only malformed persisted evidence is an incident. CLI misuse and
      // database access failures must not suspend an otherwise valid mission.
      if (error instanceof SyntaxError || error instanceof z.ZodError)
        rejectIncident("tampering");
      throw error;
    }
  }
  if (command === "audit" && issueArgument === undefined) {
    using db = new Database(file, { readonly: true });
    return audit(db);
  }
  if (
    command === "reactivate" &&
    issueArgument &&
    target === "--resolved" &&
    !rest.length
  ) {
    if (!existing) {
      reactivate(issueArgument);
      return { state: "reactivated" };
    }
    return withLock((db) => {
      const { record, phase } = load(db);
      try {
        verifyGrants(record);
        if (phase === "prepared") progress(db);
        reactivate(issueArgument, { db, record });
      } catch (error) {
        recordDecision(
          db,
          record,
          "reactivate",
          error instanceof Denied ? error.reason : "invalid",
          "blocked",
        );
        throw error;
      }
      return { state: "reactivated" };
    });
  }
  if (command === "archive" && issueArgument && rest.length === 0)
    return exclusive(() =>
      existing
        ? archive(issueArgument, target)
        : archived(issueArgument, target),
    );
  if (existing && command === "restart" && issueArgument && target)
    return exclusive(() => restart(issueArgument, target, rest));
  if (existing && issueArgument) {
    if ((command === "pause" || command === "stop") && target === undefined) {
      return writeMission((db) => controlMission(db, command, issueArgument));
    }
    if (
      command === "resume" &&
      (rest.length === 0 ||
        (rest.length === 1 && rest[0] === "--reviewed-edits"))
    )
      return withLock((db) =>
        controlMission(db, command, issueArgument, target, rest.length === 1),
      );
  }
  if (existing)
    return withLock((db) => runOperation(db, process.argv.slice(2)));
  guard();
  if (
    hasArchive() ||
    command !== "start" ||
    issueArgument !== String(grants().scope.issue) ||
    !target ||
    rest.length
  )
    throw Error();
  const { record } = snapshot(target);
  return exclusive(() => {
    if (
      lstatSync(file, { throwIfNoEntry: false }) ||
      hasArchive() ||
      String(record.issue) !== issueArgument
    )
      throw Error();
    verifyGrants(record);
    initializeControl();
    using db = new Database(file, { create: true });
    db.transaction(() => {
      initializeMission(db, record, "eligible");
      protect(db, true);
    })();
    backup(db);
    return record;
  });
}
try {
  console.log(JSON.stringify(await main()));
} catch {
  console.error("mission unavailable or ineligible");
  process.exitCode = 1;
}
