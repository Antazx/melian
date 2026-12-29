import { Database } from "bun:sqlite";
import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

export const project = {
  repository: "Antazx/melian",
  base: "develop",
} as const;
export const directory = join(
  homedir(),
  "Library/Application Support/melian-loop",
  project.repository,
);
const file = join(directory, "control.sqlite");
const incident = z.strictObject({
  incidentId: z.uuid(),
  incident: z.enum([
    "emergency-stop",
    "secret-exposure",
    "tampering",
    "unauthorized-effect",
  ]),
});

function control() {
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (info && (!info.isFile() || info.nlink !== 1)) throw Error();
  const db = new Database(file, { create: true });
  db.run("PRAGMA busy_timeout=1000");
  db.run(
    "CREATE TABLE IF NOT EXISTS incident(id INTEGER PRIMARY KEY, incidentId TEXT, incident TEXT)",
  );
  return db;
}

type Suspension = z.infer<typeof incident> & {
  state: "suspended";
  next: "resolve-incident";
};
export function suspended(): Suspension | undefined {
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isFile() || info.nlink !== 1) throw Error();
  using db = new Database(file, { readonly: true });
  db.run("PRAGMA busy_timeout=1000");
  const row = db
    .query("SELECT incidentId, incident FROM incident WHERE id=1")
    .get();
  if (row)
    return {
      ...incident.parse(row),
      state: "suspended",
      next: "resolve-incident",
    };
  return;
}

export function initializeControl(): void {
  using db = control();
  db.run(
    "CREATE TABLE IF NOT EXISTS tracker_wait(id INTEGER PRIMARY KEY, attempts INTEGER NOT NULL, retryAt INTEGER NOT NULL)",
  );
  guard();
}

export function backoff(waits: number): number {
  return [30, 120, 300, 900][waits] ?? 1800;
}

type TrackerWait = { attempts: number; retryAt: number };
export function trackerWait(): TrackerWait | undefined {
  if (!lstatSync(file, { throwIfNoEntry: false })) return;
  using db = new Database(file, { readonly: true });
  if (
    !db.query("SELECT name FROM sqlite_master WHERE name='tracker_wait'").get()
  )
    return;
  const row = db
    .query("SELECT attempts,retryAt FROM tracker_wait WHERE id=1")
    .get();
  if (!row) return;
  return z
    .strictObject({ attempts: z.int().positive(), retryAt: z.int().positive() })
    .parse(row);
}

export function recordTransportFailure(): void {
  const count = trackerWait()?.attempts ?? 0;
  using db = control();
  db.run("INSERT OR REPLACE INTO tracker_wait VALUES (1,?,?)", [
    count + 1,
    Date.now() + 1000 * backoff(count),
  ]);
}

export function clearTrackerWait(): void {
  if (!trackerWait()) return;
  using db = control();
  db.run("DELETE FROM tracker_wait");
}

export function workerLock(shared = false): Database {
  const path = join(directory, "worker.lock.sqlite");
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info && (!info.isFile() || info.nlink !== 1)) throw Error();
  const lock = new Database(path, { create: true });
  // Review supervisors may coexist. Recovery and editing need exclusive access.
  if (shared) {
    lock.run("BEGIN");
    lock.query("SELECT count(*) FROM sqlite_master").get();
  } else lock.run("BEGIN EXCLUSIVE");
  return lock;
}

export const missionFile = join(directory, "mission.sqlite");
const hold = z.enum([
  "paused",
  "stopped",
  "resumed",
  "recovered",
  "unverified",
]);
export function held(
  db: Database,
): Exclude<z.infer<typeof hold>, "resumed"> | undefined {
  if (
    !db
      .query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='operator_control'",
      )
      .get()
  )
    return;
  const row = db
    .query("SELECT decision FROM operator_control ORDER BY rowid DESC LIMIT 1")
    .get();
  if (!row) return;
  const { decision } = z.strictObject({ decision: hold }).parse(row);
  return decision === "resumed" ? undefined : decision;
}

export function guard(ignoreHold = false): void {
  if (
    !lstatSync(file, { throwIfNoEntry: false }) &&
    lstatSync(join(directory, "mission.sqlite"), { throwIfNoEntry: false })
  )
    rejectIncident("tampering");
  if (suspended()) throw new Denied("suspended");
  if (!ignoreHold && lstatSync(missionFile, { throwIfNoEntry: false })) {
    using db = new Database(missionFile, { readonly: true });
    if (held(db)) throw new Denied("suspended");
  }
}

// Independent of both the claim writer lock and the candidate checkout.
export function suspend(
  reason: z.infer<typeof incident>["incident"],
): Suspension {
  const active = suspended();
  if (active && reason !== "emergency-stop") return active;
  using db = control();
  db.run("INSERT OR REPLACE INTO incident VALUES (1,?,?)", [
    crypto.randomUUID(),
    reason,
  ]);
  const stopped = suspended();
  if (!stopped) throw Error();
  return stopped;
}

export function rejectIncident(
  reason: "tampering" | "secret-exposure" | "unauthorized-effect",
): never {
  suspend(reason);
  throw new Denied(reason);
}

export function reactivate(
  id: string,
  mission?: { db: Database; record: AuditContext },
): void {
  if (process.env["MELIAN_LOOP_READ_ONLY"] !== undefined)
    throw new Denied("runtime");
  if (suspended()?.incidentId !== z.uuid().parse(id))
    throw new Denied("invalid");
  if (!mission) {
    using db = new Database(file, { readwrite: true });
    if (
      db.run("DELETE FROM incident WHERE id=1 AND incidentId=?", [id])
        .changes !== 1
    )
      throw Error();
    return;
  }
  // With SQLite's rollback journal, the two databases commit together.
  const { db, record } = mission;
  db.run("ATTACH DATABASE ? AS controls", [file]);
  db.transaction(() => {
    if (
      db.run("DELETE FROM controls.incident WHERE id=1 AND incidentId=?", [id])
        .changes !== 1
    )
      throw Error();
    recordDecision(db, record, "reactivate", "validated", "reactivated");
  })();
}

export const operation = z.enum([
  "claim",
  "implement",
  "diagnose",
  "commit",
  "review",
  "publish",
  "integrate",
  "retire",
]);
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const entry = z.strictObject({
  mission: z.uuid(),
  ticket: z.int().positive(),
  target: z.literal(project.repository),
  executor: z.enum(["runner", "implementer", "diagnostician", "reviewer"]),
  operation: z.enum([
    ...operation.options,
    "start",
    "unknown",
    "emergency-stop",
    "reactivate",
    "pause",
    "stop",
    "resume",
    "recover",
    "archive",
    "restart",
  ]),
  policy: digest,
  revision: sha,
  evidence: z.union([sha, digest]),
  decision: z.enum(["allow", "deny"]),
  reason: z.enum([
    "validated",
    "invalid",
    "runtime",
    "grant",
    "suspended",
    "identity",
    "tampering",
    "unauthorized-effect",
    "secret-exposure",
  ]),
  outcome: z.enum([
    "pending",
    "eligible",
    "prepared",
    "proposed",
    "implemented",
    "reviewed",
    "published",
    "integrated",
    "closed",
    "regression",
    "review-blocked",
    "diagnosed",
    "handoff",
    "stopped",
    "paused",
    "resumed",
    "recovered",
    "archiving",
    "claimed",
    "unverified",
    "reactivated",
    "unconfirmed",
    "provider",
    "approval",
    "scope",
    "connectivity",
    "failed",
    "budget",
    "blocked",
    "manual-changes",
  ]),
});
type Entry = z.infer<typeof entry>;
export function audit(db: Database): Entry[] {
  return db
    .query("SELECT event FROM audit ORDER BY rowid")
    .all()
    .map((row) =>
      entry.parse(
        JSON.parse(z.strictObject({ event: z.string() }).parse(row).event),
      ),
    );
}

type AuditContext = {
  id: string;
  issue: number;
  repository: string;
  policy: string;
  revision: string;
  requirements: string;
};
export function recordDecision(
  db: Database,
  record: AuditContext,
  action: Entry["operation"],
  reason: Entry["reason"],
  outcome: Entry["outcome"],
  evidence = record.requirements,
): void {
  const roles = {
    review: "reviewer",
    implement: "implementer",
    diagnose: "diagnostician",
  };
  const event = entry.parse({
    mission: record.id,
    ticket: record.issue,
    target: record.repository,
    policy: record.policy,
    revision: record.revision,
    evidence,
    operation: action,
    executor:
      action === "diagnose" || action === "implement" || action === "review"
        ? roles[action]
        : "runner",
    decision: reason === "validated" ? "allow" : "deny",
    reason,
    outcome,
  });
  db.run("INSERT INTO audit(event) VALUES (?)", [JSON.stringify(event)]);
}

export class Denied extends Error {
  constructor(readonly reason: Exclude<Entry["reason"], "validated">) {
    super();
  }
}
