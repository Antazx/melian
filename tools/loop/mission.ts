import { Database } from "bun:sqlite";
import { readFileSync, realpathSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";

const project = {
  repository: "Antazx/melian",
  base: "develop",
  issue: 3,
  parent: 2,
} as const;
const directory = join(
  homedir(),
  "Library/Application Support/melian-loop",
  project.repository,
);
const file = join(directory, "mission.sqlite");
const login = z.string().regex(/^[a-zA-Z0-9-]{1,39}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const mission = z.strictObject({
  id: z.uuid(),
  account: login,
  repository: z.literal(project.repository),
  issue: z.literal(project.issue),
  parent: z.literal(project.parent),
  base: z.literal(project.base),
  revision: z.string().regex(/^[a-f0-9]{40}$/),
  requirements: digest,
  comments: digest,
  parentContext: digest,
  policy: digest,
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

function runCommand(command: string[]) {
  const result = Bun.spawnSync(command, {
    stdin: "ignore",
    stderr: "ignore",
    timeout: 15000,
  });
  if (result.exitCode !== 0) throw Error();
  return result.stdout.toString().trim();
}

// GitHub returns full resources. Project only the fields in our contract,
// including negative signals such as pull_request, before strict validation.
function githubFields<T extends z.ZodRawShape>(shape: T) {
  return z.preprocess((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return value;
    return Object.fromEntries(
      Object.entries(value).filter(([key]) => Object.hasOwn(shape, key)),
    );
  }, z.strictObject(shape));
}

function api(path: string, pages = false): unknown {
  return JSON.parse(
    runCommand([
      "gh",
      "api",
      "--hostname",
      "github.com",
      "--method",
      "GET",
      path,
      ...(pages ? ["--paginate", "--slurp"] : []),
    ]),
  );
}

function verifyTarget(input: string) {
  const target = realpathSync(input);
  if (
    !lstatSync(join(target, ".git")).isDirectory() ||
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

function verifyIssue(repo: string, requirements: string) {
  const path = repo + "/issues/" + project.issue;
  const content = {
    repository_url: z.literal("https://api.github.com/" + repo),
    title: z.string().min(1),
    body: z.string().min(1),
  };
  const issue = githubFields({
    ...content,
    number: z.literal(project.issue),
    pull_request: z.never().optional(),
    state: z.literal("open"),
    assignees: z.array(z.unknown()).length(0),
    labels: z.array(githubFields({ name: z.string() })),
  }).parse(api(path));
  if (hash([issue.title, issue.body]) !== requirements) throw Error();
  if (
    !issue.labels.some((label) => label.name === "ready-for-agent") ||
    !/^## Acceptance criteria\s+[-*] \[ \] \S/m.test(issue.body)
  )
    throw Error();
  const comments = z
    .array(z.array(githubFields({ body: z.string() })))
    .min(1)
    .parse(api(path + "/comments", true))
    .flat();
  const parent = githubFields({
    ...content,
    number: z.literal(project.parent),
  }).parse(api(path + "/parent"));
  // The pilot has no prerequisites. Closure alone cannot prove integration (ADR 0005).
  z.array(z.array(z.never()))
    .min(1)
    .parse(api(path + "/dependencies/blocked_by", true));
  return { comments: hash(comments), parentContext: hash(parent) };
}

function snapshot(input: string) {
  const target = verifyTarget(input);
  const { account, requirements } = z
    .strictObject({ account: login, requirements: digest })
    .parse(JSON.parse(readFileSync(join(directory, "policy.json"), "utf8")));
  githubFields({ login: z.literal(account) }).parse(api("user"));
  const repo = "repos/" + project.repository;
  githubFields({ full_name: z.literal(project.repository) }).parse(api(repo));
  const branch = githubFields({
    name: z.literal(project.base),
    commit: githubFields({ sha: z.string() }),
  }).parse(api(repo + "/branches/" + project.base));
  const context = verifyIssue(repo, requirements);
  return mission.parse({
    ...project,
    id: crypto.randomUUID(),
    account,
    revision: branch.commit.sha,
    requirements,
    ...context,
    target: hash(target),
    policy: hash([
      project,
      account,
      requirements,
      readFileSync(import.meta.path, "utf8"),
    ]),
    state: "waiting",
    reason: "eligible",
    next: "supervised-claim",
    permissions: "read-only",
  });
}

function main() {
  process.umask(0o077);
  const [command, issueArgument, target, ...rest] = process.argv.slice(2);
  for (let path = directory; path !== dirname(path); path = dirname(path)) {
    if (lstatSync(join(path, ".git"), { throwIfNoEntry: false })) throw Error();
  }
  const existing = lstatSync(file, { throwIfNoEntry: false });
  if (realpathSync(directory) !== directory || (existing && !existing.isFile()))
    throw Error();
  if (command === "status" && issueArgument === undefined) {
    using db = new Database(file, { readonly: true });
    const row = z
      .strictObject({ record: z.string() })
      .parse(db.query("SELECT record FROM mission WHERE id=1").get());
    return mission.parse(JSON.parse(row.record));
  }
  if (
    command !== "start" ||
    issueArgument !== String(project.issue) ||
    !target ||
    rest.length ||
    existing
  )
    throw Error();
  const record = snapshot(target);
  using db = new Database(file, { create: true });
  db.transaction(() => {
    db.run(
      "CREATE TABLE mission(id INTEGER PRIMARY KEY, record TEXT NOT NULL)",
    );
    db.run("INSERT INTO mission VALUES(1, ?)", [JSON.stringify(record)]);
  })();
  return record;
}
try {
  console.log(JSON.stringify(main()));
} catch {
  console.error("mission unavailable or ineligible");
  process.exitCode = 1;
}
