import Sqlite from "better-sqlite3";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { newId, systemClock, type Clock } from "@lth/domain";

export type Db = Sqlite.Database;

export function openDb(file: string): Db {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const db = Sqlite(file);
  // journal_mode is set where it belongs: outside any migration transaction.
  if (file !== ":memory:") db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

const CHECKSUM = (source: string): string => createHash("sha256").update(source).digest("hex");

function journal(db: Db): Map<string, string> {
  db.prepare(`create table if not exists _migration (
    name text primary key,
    checksum text not null,
    applied_at text not null
  )`).run();
  const rows = db.prepare("select name, checksum from _migration").all() as { name: string; checksum: string }[];
  return new Map(rows.map((row) => [row.name, row.checksum]));
}

/**
 * Apply pending migrations in name order. Applied files are immutable: a
 * checksum mismatch on an already-applied file is a loud refusal, not a shrug.
 * A database with data gets a copy before the first statement of the run.
 */
export function migrate(db: Db, dir: string, file: string, now: Clock = systemClock): string[] {
  const done = journal(db);
  const files = readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();

  for (const name of files) {
    const checksum = CHECKSUM(readFileSync(join(dir, name), "utf8"));
    const recorded = done.get(name);
    if (recorded === undefined) continue;
    if (recorded !== checksum) {
      throw new Error(`миграция ${name} изменена после применения: правьте новую, а не применённую`);
    }
    done.delete(name);
  }
  const missing = [...done.keys()];
  if (missing.length > 0) {
    throw new Error(`база считает применёнными файлы, которых нет в каталоге: ${missing.join(", ")}`);
  }

  const hasData = (() => {
    // Before the first migration the tables do not exist yet — nothing to back up.
    const tables = db
      .prepare("select count(*) as n from sqlite_master where type = 'table' and name in ('session', 'event')")
      .get() as { n: number };
    if (tables.n === 0) return false;
    return (
      (db.prepare("select count(*) as n from session").get() as { n: number }).n > 0 ||
      (db.prepare("select count(*) as n from event").get() as { n: number }).n > 0
    );
  })();
  if (hasData && file !== ":memory:") {
    const stamp = now().toISOString().replaceAll(":", "-").slice(0, 19);
    const backupDir = join(dirname(file), `${file.split("/").pop() ?? "db"}-backups`);
    mkdirSync(backupDir, { recursive: true });
    const target = join(backupDir, `${stamp}.db`);
    copyFileSync(file, target);
  }

  const applied: string[] = [];
  for (const name of files) {
    if (journal(db).has(name)) continue;
    const source = readFileSync(join(dir, name), "utf8");
    db.transaction(() => {
      db.exec(source);
      db.prepare("insert into _migration (name, checksum, applied_at) values (?, ?, ?)").run(
        name,
        CHECKSUM(source),
        now().toISOString(),
      );
    })();
    applied.push(name);
  }
  return applied;
}

export function freshSession(db: Db, title: string, now: Clock = systemClock): { id: string } {
  const id = newId("ses");
  db.prepare("insert into session (id, title, created_at) values (?, ?, ?)").run(id, title, now().toISOString());
  return { id };
}
