import Database from "better-sqlite3";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type Db = Database.Database;

/**
 * Opens the one database the app uses. Foreign keys stay on: silent orphan
 * rows are how a knowledge graph starts lying about what a lesson proved.
 */
export function openDb(path: string): Db {
  if (path !== ":memory:" && path !== "") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  return db;
}

/** Checkpoint + copy, so a backup never misses rows still sitting in the WAL. */
export function copyDb(db: Db, dest: string): string {
  if (db.memory) throw new Error("in-memory database has nothing to copy");
  db.pragma("wal_checkpoint(TRUNCATE)");
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(db.name, dest);
  return dest;
}
