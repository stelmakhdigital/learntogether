import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { systemClock, type Clock } from "@lth/domain";
import { copyDb, type Db } from "./db.ts";

const TABLE = "_migration";

export type Planned = { name: string; sql: string; checksum: string };

/** Migration files in apply order. A file that does not start with digits is not a migration. */
export function plannedMigrations(dir: string): Planned[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (cause) {
    throw new Error(`нет каталога миграций: ${dir}`, { cause });
  }
  return names
    .filter((name) => /^\d[\w.-]*\.sql$/.test(name))
    .sort((a, b) => a.localeCompare(b, "en"))
    .map((name) => {
      const sql = readFileSync(join(dir, name), "utf8");
      return { name, sql, checksum: createHash("sha256").update(sql).digest("hex").slice(0, 16) };
    });
}

export type MigrateOptions = {
  /** Directory holding the .sql files. */
  dir: string;
  /** Database file, used to name the pre-migration copy. ":memory:" skips copies. */
  file: string;
  backupDir?: string;
  now?: Clock;
};

export type MigrateReport = { applied: string[]; backups: string[] };

function hasUserData(db: Db): boolean {
  const row = db
    .prepare(`select count(*) as n from sqlite_master where type = 'table' and name <> ?`)
    .get(TABLE) as { n: number };
  return row.n > 0;
}

/**
 * Applies pending migrations and refuses to guess when the history disagrees
 * with the files. A copy of the database is taken before the first change, so
 * a bad migration is a step back rather than a restore from a distant backup.
 */
export function migrate(db: Db, options: MigrateOptions): MigrateReport {
  const now = options.now ?? systemClock;
  db.exec(
    `create table if not exists ${TABLE} (name text primary key, checksum text not null, applied_at text not null)`,
  );

  const rows = db.prepare(`select name, checksum from ${TABLE}`).all() as { name: string; checksum: string }[];
  const recorded = new Map(rows.map((row) => [row.name, row.checksum]));
  const plan = plannedMigrations(options.dir);

  for (const migration of plan) {
    const seen = recorded.get(migration.name);
    if (seen !== undefined && seen !== migration.checksum) {
      throw new Error(
        `миграция ${migration.name} изменена после применения: в базе ${seen}, в файле ${migration.checksum}`,
      );
    }
  }
  const missing = [...recorded.keys()].filter((name) => !plan.some((m) => m.name === name));
  if (missing.length > 0) {
    throw new Error(`база считает применёнными файлы, которых нет в каталоге: ${missing.join(", ")}`);
  }

  const pending = plan.filter((migration) => !recorded.has(migration.name));
  const backups: string[] = [];
  if (pending.length > 0 && !db.memory && hasUserData(db)) {
    const stamp = now().toISOString().replaceAll(":", "-").replace(/\.\d+Z$/, "Z");
    const dir = options.backupDir ?? `${options.file}-backups`;
    backups.push(copyDb(db, join(dir, `${stamp}-before-${pending[0]!.name}`)));
  }

  const record = db.prepare(`insert into ${TABLE} (name, checksum, applied_at) values (?, ?, ?)`);
  for (const migration of pending) {
    db.transaction(() => {
      db.exec(migration.sql);
      record.run(migration.name, migration.checksum, now().toISOString());
    })();
  }

  return { applied: pending.map((migration) => migration.name), backups };
}
