import { z } from "zod";

const revisionSchema = z.string().regex(/^[0-9a-f]{40}$/);
const packageName = /^(?:@[a-zA-Z0-9._~-]+\/)?[a-zA-Z0-9._~-]+$/;
const exactVersion = /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/;
const subject = z
  .strictObject({
    ecosystem: z.enum(["npm", "github-actions"]),
    name: z.string().min(1),
    version: z.string().min(1),
  })
  .refine((item) =>
    item.ecosystem === "npm"
      ? packageName.test(item.name) && exactVersion.test(item.version)
      : /^[\w.-]+\/[\w.-]+$/.test(item.name) &&
        revisionSchema.safeParse(item.version).success,
  );
type Subject = z.infer<typeof subject>;

function git(...args: string[]): Buffer {
  const result = Bun.spawnSync(["git", "--no-replace-objects", ...args], {
    env: { PATH: process.env["PATH"], GIT_NO_LAZY_FETCH: "1" },
  });
  if (!result.success) throw new Error("git");
  return result.stdout;
}

const lock = z.object({
  lockfileVersion: z.literal(3),
  packages: z.record(
    z.string(),
    z.object({
      name: z.string().optional(),
      version: z.string().optional(),
    }),
  ),
});

function packages(source: string): Subject[] {
  const entries = lock.parse(JSON.parse(source)).packages;
  const subjects: Subject[] = [];
  for (const [path, entry] of Object.entries(entries)) {
    if (path === "") continue;
    const name = entry.name ?? path.split("node_modules/").at(-1);
    subjects.push(
      subject.parse({ ecosystem: "npm", name, version: entry.version }),
    );
  }
  return subjects;
}

class MutableAction extends Error {}

function fields(value: unknown): Map<string, unknown> {
  const block = z.record(z.string(), z.unknown()).parse(value);
  const result = new Map<string, unknown>();
  for (const [key, item] of Object.entries(block)) {
    const name = key.toLowerCase();
    if (result.has(name)) throw new Error("ambiguous field");
    result.set(name, item);
  }
  return result;
}

function reference(value: unknown): Subject[] {
  const target = z.string().parse(value);
  if (target.startsWith("./") && !target.split("/").includes("..")) return [];
  const [, name, version] =
    /^([\w.-]+\/[\w.-]+)(?:\/[\w./-]+)?@([a-fA-F0-9]{40})$/.exec(target) ?? [];
  if (!name || !version) throw new MutableAction();
  return [
    {
      ecosystem: "github-actions",
      name: name.toLowerCase(),
      version: version.toLowerCase(),
    },
  ];
}

function steps(value: unknown): Subject[] {
  return z
    .array(z.unknown())
    .min(1)
    .parse(value)
    .flatMap((step) => {
      const item = fields(step);
      if (item.has("uses") === item.has("run")) throw new Error("invalid step");
      if (item.has("uses")) return reference(item.get("uses"));
      z.string().trim().min(1).parse(item.get("run"));
      return [];
    });
}

function actionMetadata(value: unknown): Subject[] {
  const runs = fields(fields(value).get("runs"));
  const using = z.string().parse(runs.get("using")).toLowerCase();
  if (using === "docker" || runs.has("image")) throw new MutableAction();
  if (using === "composite" && !runs.has("main"))
    return steps(runs.get("steps"));
  if (!/^node[1-9]\d*$/.test(using) || runs.has("steps"))
    throw new Error("unsupported action");
  z.string().trim().min(1).parse(runs.get("main"));
  return [];
}

function workflow(value: unknown): Subject[] {
  const jobs = fields(fields(value).get("jobs"));
  if (!jobs.size) throw new Error("empty workflow");
  return [...jobs.values()].flatMap((job) => {
    const item = fields(job);
    if (item.has("uses") === item.has("steps")) throw new Error("invalid job");
    return item.has("uses")
      ? reference(item.get("uses"))
      : steps(item.get("steps"));
  });
}

function inventory(revision: string) {
  const tree = git("ls-tree", "--full-tree", "-r", "-z", revision + "^{commit}")
    .toString()
    .split("\0");
  const files = new Map<string, string>();
  const requiredLocks = new Set(["package-lock.json"]);
  const subjects = new Map<string, Subject>();
  for (const entry of tree) {
    if (!entry) continue;
    const [metadata, path, extra] = entry.split("\t");
    if (!metadata || !path || extra !== undefined) throw new Error("tree");
    // Git preserves case even when npm reads these paths case-insensitively.
    const filename = path.slice(path.lastIndexOf("/") + 1);
    const normalized = filename.toLowerCase();
    if (normalized === "npm-shrinkwrap.json")
      throw new Error("unsupported lock");
    if (normalized === "package.json" || normalized === "package-lock.json") {
      if (filename !== normalized) throw new Error("ambiguous npm filename");
    }
    if (filename === "package.json")
      requiredLocks.add(path.replace(/package\.json$/, "package-lock.json"));
    const isLock = filename === "package-lock.json";
    const isWorkflow = /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(path);
    const isAction = /(^|\/)action\.ya?ml$/i.test(path);
    if (!isLock && !isAction && !isWorkflow) continue;
    const [, hash] =
      /^100(?:644|755) blob ([a-f0-9]{40})$/.exec(metadata) ?? [];
    if (!hash) throw new Error("blob");
    const bytes = git("cat-file", "blob", hash);
    files.set(path, Bun.SHA256.hash(bytes, "hex"));
    const contents = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const parseActions = isWorkflow ? workflow : actionMetadata;
    const items = isLock
      ? packages(contents)
      : parseActions(Bun.YAML.parse(contents));
    for (const item of items) subjects.set(identity(item), item);
  }
  if ([...requiredLocks].some((path) => !files.has(path)) || !subjects.size)
    throw new Error("missing lock");
  return {
    revision,
    inventorySha256: Bun.SHA256.hash(JSON.stringify([...files]), "hex"),
    subjects: [...subjects.values()],
  };
}

const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const advisoryId = z.string().regex(/^GHSA-(?:[a-z0-9]{4}-){2}[a-z0-9]{4}$/);
const advisory = z.strictObject({
  id: advisoryId,
  severity: z.enum(["low", "medium", "high", "critical"]),
});
const report = z.strictObject({
  version: z.literal(1),
  revision: revisionSchema,
  inventorySha256: digestSchema,
  checkedAt: z.iso.datetime(),
  databaseUpdatedAt: z.iso.datetime(),
  results: z.array(
    subject.safeExtend({
      advisories: z
        .array(advisory)
        .refine(
          (items) =>
            new Set(items.map((item) => item.id)).size === items.length,
        ),
    }),
  ),
});

const policySchema = z.strictObject({
  version: z.literal(1),
  exceptions: z.array(
    subject.safeExtend({
      id: advisoryId,
      reason: z.string().trim().min(1),
      expiresAt: z.iso
        .datetime()
        .refine((value) => Date.parse(value) > Date.now()),
    }),
  ),
});

function identity(item: Subject): string {
  return JSON.stringify([item.ecosystem, item.name, item.version]);
}

function verifyCoverage(
  current: ReturnType<typeof inventory>,
  evidence: z.infer<typeof report>,
): void {
  const checkedAt = Date.parse(evidence.checkedAt);
  const updatedAt = Date.parse(evidence.databaseUpdatedAt);
  const now = Date.now();
  const oldest = now - 24 * 60 * 60 * 1000;
  if (!(oldest < updatedAt && updatedAt <= checkedAt && checkedAt <= now)) {
    throw new Error("freshness");
  }
  if (
    current.revision !== evidence.revision ||
    current.inventorySha256 !== evidence.inventorySha256
  )
    throw new Error("inventory");
  const pending = new Set(current.subjects.map(identity));
  for (const result of evidence.results) {
    if (!pending.delete(identity(result)))
      throw new Error("unexpected subject");
  }
  if (pending.size) throw new Error("missing subject");
}

function evaluate(
  evidence: z.infer<typeof report>,
  policy: z.infer<typeof policySchema>,
) {
  let findings = 0;
  let waived = 0;
  let blocked = false;
  for (const result of evidence.results) {
    for (const finding of result.advisories) {
      findings++;
      if (finding.severity === "low" || finding.severity === "medium") continue;
      const exception = policy.exceptions.some(
        (item) => identity(item) === identity(result) && item.id === finding.id,
      );
      if (exception) waived++;
      else blocked = true;
    }
  }
  console.log(
    (blocked ? "blocked:advisory" : "pass") +
      " findings=" +
      findings +
      " waived=" +
      waived,
  );
  process.exitCode = blocked ? 1 : 0;
}

try {
  const [command, sha, digest, policy, extra] = Bun.argv.slice(2);
  const current = inventory(revisionSchema.parse(sha));
  if (command === "inventory" && digest === undefined) {
    console.log(JSON.stringify(current));
  } else if (command === "check" && digest && policy && extra === undefined) {
    const input = await Bun.stdin.bytes();
    if (Bun.SHA256.hash(input, "hex") !== digestSchema.parse(digest))
      throw new Error("digest");
    const evidence = report.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(input)),
    );
    verifyCoverage(current, evidence);
    evaluate(evidence, policySchema.parse(await Bun.file(policy).json()));
  } else throw new Error("command");
} catch (error) {
  const blocked = error instanceof MutableAction;
  console.log(
    blocked ? "blocked:action-reference" : "unavailable:invalid-input",
  );
  process.exitCode = blocked ? 1 : 2;
}
