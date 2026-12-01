import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { mkdirSync, mkdtempSync, readdirSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  abandonRunningJobs,
  claimQueuedJob,
  enqueueJob,
  finishJob,
  freshSession,
  getJob,
  listJobs,
  migrate,
  openDb,
} from "../src/index.ts";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

function migrated() {
  const dir = mkdtempSync(join(tmpdir(), "lth-jobs-"));
  const migrations = join(dir, "migrations");
  mkdirSync(migrations);
  for (const name of readdirSync(MIGRATIONS)) copyFileSync(join(MIGRATIONS, name), join(migrations, name));
  const file = join(dir, "app.db");
  const db = openDb(file);
  migrate(db, migrations, file);
  const session = freshSession(db, "урок");
  const at = (ms: number) => () => new Date(Date.parse("2026-06-01T10:00:00Z") + ms);
  return { db, session: session.id, at };
}

test("the queue hands out one job to one taker, in the order it arrived", () => {
  const { db, session, at } = migrated();
  const first = enqueueJob(db, { kind: "background", sessionId: session, instruction: "первое" }, at(0));
  enqueueJob(db, { kind: "background", sessionId: session, instruction: "второе" }, at(1000));
  assert.equal(first.status, "queued");
  const claimed = claimQueuedJob(db, at(2000));
  assert.ok(claimed !== null && claimed.instruction === "первое" && claimed.status === "running");
  finishJob(db, claimed.id, "done", "ход записан", at(3000));
  assert.equal(getJob(db, claimed.id)?.finished_at, new Date(Date.parse("2026-06-01T10:00:03Z")).toISOString());
  const second = claimQueuedJob(db, at(4000));
  assert.ok(second !== null && second.instruction === "второе");
  assert.equal(claimQueuedJob(db, at(5000)), null, "очередь пуста — работы нет");
});

test("a restart names broken promises instead of keeping them", () => {
  const { db, session, at } = migrated();
  enqueueJob(db, { kind: "background", sessionId: session, instruction: "зависшая" }, at(0));
  claimQueuedJob(db, at(1000));
  assert.equal(abandonRunningJobs(db, at(2000)), 1);
  const jobs = listJobs(db);
  assert.equal(jobs[0]!.status, "failed");
  assert.match(jobs[0]!.detail, /перезапуст/);
  assert.throws(() => enqueueJob(db, { kind: "background", sessionId: session, instruction: "  " }));
});
