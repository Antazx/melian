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
export function hasArchive(): boolean {
  const info = lstatSync(archive, { throwIfNoEntry: false });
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
export function integrity(db: Database): void {
  z.tuple([z.strictObject({ integrity_check: z.literal("ok") })]).parse(
    db.query("PRAGMA integrity_check").all(),
  );
}

// SQLite's rollback journal commits the dirty flag and transition together.
// A kill before the next snapshot can never make an older grant current.
export function protect(db: Database, create = false): void {
  if (hasArchive() === create) throw Error();
  db.run("ATTACH DATABASE ? AS recovery", [archive]);
  if (create) {
    db.run(
      "CREATE TABLE recovery.snapshots(data BLOB NOT NULL, digest TEXT NOT NULL, current INTEGER NOT NULL)",
    );
  }
  for (const table of [
    "execution",
    "operator_control",
    "checkpoint",
    "audit",
  ]) {
    db.run(
      `CREATE TEMP TRIGGER dirty_${table} AFTER INSERT ON main.${table} BEGIN UPDATE snapshots SET current=0 WHERE current=1; END`,
    );
  }
}

export function backup(db: Database): void {
  db.transaction(() => {
    integrity(db);
    if (held(db) === "unverified") return;
    const data = db.serialize();
    db.run("UPDATE recovery.snapshots SET current=0");
    db.run("INSERT INTO recovery.snapshots VALUES(?,?,1)", [
      data,
      digest(data),
    ]);
    db.run(
      "DELETE FROM recovery.snapshots WHERE rowid NOT IN (SELECT rowid FROM recovery.snapshots ORDER BY rowid DESC LIMIT 2)",
    );
  }).immediate();
}

export function readBackup(validate: (db: Database) => string) {
  if (!hasArchive()) throw Error();
  using db = new Database(archive, { readonly: true });
  integrity(db);
  for (const row of db
    .query("SELECT * FROM snapshots ORDER BY rowid DESC LIMIT 2")
    .all()) {
    try {
      const {
        data,
        digest: proof,
        current,
      } = z
        .strictObject({
          data: z.instanceof(Uint8Array),
          digest: z.string(),
          current: z.literal([0, 1]),
        })
        .parse(row);
      if (digest(data) !== proof) continue;
      using copy = Database.deserialize(data, true);
      integrity(copy);
      return { id: validate(copy), data, current: current === 1 };
    } catch {
      /* An older copy is useful only for inspection. */
    }
  }
  throw Error();
}

export function restore(data: Uint8Array, current: boolean): void {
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
    db.run("INSERT INTO operator_control(decision) VALUES (?)", [
      current ? "recovered" : "unverified",
    ]);
    integrity(db);
  }
  renameSync(temp, missionFile);
}
