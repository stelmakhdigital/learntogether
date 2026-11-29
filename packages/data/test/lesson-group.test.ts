import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createSession, getClaim, migrate, openDb, recordClaim, type Db } from "@lth/data";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

function fresh(): Db {
  const db = openDb(":memory:");
  migrate(db, { dir: MIGRATIONS, file: ":memory:" });
  return db;
}

function stepIn(db: Db, sessionId: string): string {
  const plan = `pn_${Math.random().toString(36).slice(2, 8)}`;
  const step = `st_${Math.random().toString(36).slice(2, 8)}`;
  db.prepare("insert into plan_node (id, session_id, title, why, ready_when, position) values (?, ?, 'т', 'з', 'к', 1)").run(plan, sessionId);
  db.prepare(`insert into step (id, session_id, plan_node_id, status, created_at, accepted_at)
    values (?, ?, ?, 'accepted', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`).run(step, sessionId, plan);
  return step;
}

test("a node's group is its lesson's stable rank, written at birth", () => {
  const db = fresh();
  const first = createSession(db, { title: "Первый" }).id;
  const second = createSession(db, { title: "Второй" }).id;
  const a = recordClaim(db, { sessionId: first, text: "а", isRoot: true, originStepId: stepIn(db, first) });
  const b = recordClaim(db, { sessionId: second, text: "б", isRoot: true, originStepId: stepIn(db, second) });
  assert.equal(a.group, 1, "первый урок — первый ранг");
  assert.equal(b.group, 2);

  // Новый урок не двигает старые группы: значение, записанное однажды, — навсегда.
  const third = createSession(db, { title: "Третий" }).id;
  const c = recordClaim(db, { sessionId: third, text: "в", isRoot: true, originStepId: stepIn(db, third) });
  assert.equal(c.group, 3);
  assert.equal(getClaim(db, a.id)!.group, 1, "снимок после: старые группы целы");
  assert.equal(getClaim(db, b.id)!.group, 2);
});

test("the backfill migration is idempotent and tie-breaks the same second by id", () => {
  const db = fresh();
  const sql = readFileSync(fileURLToPath(new URL("../migrations/007_group_is_the_lesson.sql", import.meta.url)), "utf8");

  // Два урока, рождённые в одну секунду: dense rank с tie-break id детерминирован.
  const now = () => new Date("2026-02-02T00:00:00Z");
  const x = createSession(db, { title: "Икс", id: "ses_x", now }).id;
  const y = createSession(db, { title: "Игрек", id: "ses_y", now }).id;
  db.prepare(`insert into claim (id, session_id, text, is_root, created_at) values ('cl_x', ?, 'икс', 1, '2026-02-02T00:00:00Z')`).run(x);
  db.prepare(`insert into claim (id, session_id, text, is_root, created_at) values ('cl_y', ?, 'игрек', 1, '2026-02-02T00:00:00Z')`).run(y);

  db.exec(sql);
  const group = (id: string) => (db.prepare(`select "group" as g from claim where id = ?`).get(id) as { g: number | null }).g;
  assert.equal(group("cl_x"), 1, "в одну секунду порядок задаёт id: ses_x < ses_y");
  assert.equal(group("cl_y"), 2);

  // Повтор миграции не пишет ни строки: where отсеивает уже правильные значения.
  const before = db.prepare("select rowid, \"group\" from claim order by rowid").all();
  db.exec(sql);
  assert.deepEqual(db.prepare("select rowid, \"group\" from claim order by rowid").all(), before, "повтор — пустая запись");
});
