import { Database } from "bun:sqlite";
import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

export const directory = join(
  homedir(),
  "Library/Application Support/melian-loop/Antazx/melian",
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

export function suspended() {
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
  control().close();
  guard();
}

export function guard(): void {
  if (
    !lstatSync(file, { throwIfNoEntry: false }) &&
    lstatSync(join(directory, "mission.sqlite"), { throwIfNoEntry: false })
  )
    rejectIncident("tampering");
  if (suspended()) throw new Denied("suspended");
}

// Independent of both the claim writer lock and the candidate checkout.
export function suspend(reason: z.infer<typeof incident>["incident"]) {
  const active = suspended();
  if (active && reason !== "emergency-stop") return active;
  using db = control();
  db.run("INSERT OR REPLACE INTO incident VALUES (1,?,?)", [
    crypto.randomUUID(),
    reason,
  ]);
  return suspended();
}

export function rejectIncident(
  reason: "tampering" | "secret-exposure" | "unauthorized-effect",
): never {
  suspend(reason);
  throw new Denied(reason);
}

export function reactivate(id: string): void {
  using db = control();
  if (
    db.run("DELETE FROM incident WHERE id=1 AND incidentId=?", [
      z.uuid().parse(id),
    ]).changes !== 1
  )
    throw Error();
}

export const operation = z.enum(["claim", "implement", "diagnose", "commit"]);
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const entry = z.strictObject({
  mission: z.uuid(),
  ticket: z.literal(3),
  target: z.literal("Antazx/melian"),
  executor: z.enum(["runner", "implementer", "diagnostician"]),
  operation: z.enum([
    ...operation.options,
    "start",
    "unknown",
    "emergency-stop",
    "reactivate",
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
    "diagnosed",
    "handoff",
    "stopped",
    "reactivated",
    "unconfirmed",
    "blocked",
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

export function recordDecision(
  db: Database,
  record: {
    id: string;
    issue: number;
    repository: string;
    policy: string;
    revision: string;
    requirements: string;
  },
  action: Entry["operation"],
  reason: Entry["reason"],
  outcome: Entry["outcome"],
  evidence = record.requirements,
): void {
  const roles = { implement: "implementer", diagnose: "diagnostician" };
  const event = entry.parse({
    mission: record.id,
    ticket: record.issue,
    target: record.repository,
    policy: record.policy,
    revision: record.revision,
    evidence,
    operation: action,
    executor:
      action === "diagnose" || action === "implement"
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
