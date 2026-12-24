import { Database } from "bun:sqlite";
import {
  copyFileSync,
  constants,
  lstatSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { directory, held, missionFile } from "./authority";

const archive = join(directory, "recovery.sqlite");
export function hasArchive(path = archive): boolean {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (
    info &&
    (!info.isFile() ||
      info.nlink !== 1 ||
      info.uid !== process.getuid?.() ||
      info.mode & 0o077)
  )
    throw Error();
  return !!info;
}
function digest(bytes: Uint8Array) {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}
class Corrupt extends Error {}
export function integrity(db: Database): void {
  const result = db.query("PRAGMA integrity_check").all();
  if (
    !z
      .tuple([z.strictObject({ integrity_check: z.literal("ok") })])
      .safeParse(result).success
  )
    throw new Corrupt();
}

export function damaged(): boolean {
  try {
    using db = new Database(missionFile, { readonly: true });
    integrity(db);
    return !db
      .query("SELECT name FROM sqlite_master WHERE name='mission'")
      .get();
  } catch (error) {
    if (
      error instanceof Corrupt ||
      z
        .object({ code: z.enum(["SQLITE_CORRUPT", "SQLITE_NOTADB"]) })
        .safeParse(error).success
    )
      return true;
    throw error;
  }
}

// SQLite's rollback journal commits the dirty flag and transition together.
// A kill before the next snapshot can never make an older grant current.
export function protect(db: Database, create = false): void {
  if (hasArchive() === create) throw Error();
  db.run("ATTACH DATABASE ? AS recovery", [archive]);
  if (create) {
    db.run(
      "CREATE TABLE recovery.snapshots(data BLOB NOT NULL, digest TEXT NOT NULL, current TEXT)",
    );
  }
  for (const table of [
    "execution",
    "operator_control",
    "checkpoint",
    "audit",
  ]) {
    db.run(
      `CREATE TEMP TRIGGER dirty_${table} AFTER INSERT ON main.${table} BEGIN UPDATE snapshots SET current=NULL; END`,
    );
  }
}

export function backup(db: Database, transition?: () => void): void {
  db.transaction(() => {
    integrity(db);
    transition?.();
    const verified = held(db) !== "unverified";
    const data = db.serialize();
    db.run("UPDATE recovery.snapshots SET current=NULL");
    db.run("INSERT INTO recovery.snapshots VALUES(?,?,?)", [
      data,
      digest(data),
      verified ? digestForCurrent(data) : null,
    ]);
    db.run(
      "DELETE FROM recovery.snapshots WHERE rowid NOT IN (SELECT rowid FROM recovery.snapshots ORDER BY rowid DESC LIMIT 2)",
    );
  }).immediate();
}

function digestForCurrent(data: Uint8Array) {
  return new Bun.CryptoHasher("sha256")
    .update("current:")
    .update(data)
    .digest("hex");
}

export function readBackup(
  validate: (db: Database) => string,
  path = archive,
): {
  id: string;
  data: Uint8Array;
  current: boolean;
} {
  if (!hasArchive(path)) throw Error();
  using db = new Database(path, { readonly: true });
  integrity(db);
  const rows = db
    .query("SELECT * FROM snapshots ORDER BY rowid DESC LIMIT 2")
    .all();
  for (const [index, row] of rows.entries()) {
    try {
      const {
        data,
        digest: proof,
        current,
      } = z
        .strictObject({
          data: z.instanceof(Uint8Array),
          digest: z.string(),
          current: z.string().nullable(),
        })
        .parse(row);
      if (digest(data) !== proof) continue;
      using copy = Database.deserialize(data, true);
      integrity(copy);
      return {
        id: validate(copy),
        data,
        current: index === 0 && current === digestForCurrent(data),
      };
    } catch {
      /* An older copy is useful only for inspection. */
    }
  }
  throw Error();
}

export function restore(
  data: Uint8Array,
  current: boolean,
  auditRecovery: (db: Database) => void,
): void {
  const token = crypto.randomUUID();
  const temp = missionFile + ".restore-" + token;
  for (const suffix of ["-journal", "-wal", "-shm"])
    if (lstatSync(missionFile + suffix, { throwIfNoEntry: false }))
      throw Error();
  copyFileSync(
    missionFile,
    missionFile + ".damaged-" + token,
    constants.COPYFILE_EXCL,
  );
  writeFileSync(temp, data, { flag: "wx", mode: 0o600, flush: true });
  {
    using db = new Database(temp, { readwrite: true });
    protect(db);
    db.transaction(() => {
      db.run("INSERT INTO operator_control(decision) VALUES (?)", [
        current ? "recovered" : "unverified",
      ]);
      auditRecovery(db);
    })();
    integrity(db);
  }
  renameSync(temp, missionFile);
}
