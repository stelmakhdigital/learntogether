import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { appendEvent, freshSession, listEvents, migrate, openDb, tailSeq } from "../src/index.ts";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

function copyMigrations(): { dir: string; migrations: string } {
  const root = mkdtempSync(join(tmpdir(), "lth-db-"));
  const migrations = join(root, "migrations");
  mkdirSync(migrations);
  for (const name of readdirSync(MIGRATIONS)) copyFileSync(join(MIGRATIONS, name), join(migrations, name));
  return { dir: root, migrations };
}

function migrated(): { db: ReturnType<typeof openDb>; file: string; dir: string; migrations: string } {
  const { dir, migrations } = copyMigrations();
  const file = join(dir, "app.db");
  const db = openDb(file);
  const applied = migrate(db, migrations, file);
  assert.ok(applied.length >= 1, "первый прогон что-то применяет");
  return { db, file, dir, migrations };
}

test("migrations apply once, and a changed applied file is a loud refusal", () => {
  const { db, file, dir, migrations } = migrated();
  assert.deepEqual(migrate(db, migrations, file), [], "повтор не применяет ничего");

  const first = join(migrations, "001_init.sql");
  writeFileSync(first, `${readFileSync(first, "utf8")}\n-- quietly edited after the fact\n`);
  assert.throws(() => migrate(db, migrations, file), /изменена после применения/);
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test("a database that journals files missing from the catalogue refuses to start", () => {
  const { db, file, dir, migrations } = migrated();
  db.prepare("insert into _migration (name, checksum, applied_at) values ('009_ghost.sql', 'x', 'now')").run();
  assert.throws(() => migrate(db, migrations, file), /нет в каталоге/);
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test("events append with dense seq and keep their payload", () => {
  const { db, dir } = migrated();
  const { id } = freshSession(db, "Энтропия");
  const first = appendEvent(db, { sessionId: id, type: "say", actor: "learner", payload: { text: "привет" } });
  appendEvent(db, { sessionId: id, type: "say", actor: "teacher", payload: { text: "расскажи" } });
  assert.equal(first.seq, 1);
  assert.equal(tailSeq(db, id), 2);

  const rows = listEvents(db, id, { afterSeq: 1 });
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0]!.payload, { text: "расскажи" });
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test("a data-bearing base is copied before a migration run touches it", () => {
  const { db, file, dir, migrations } = migrated();
  const { id } = freshSession(db, "копия");
  appendEvent(db, { sessionId: id, type: "say", actor: "learner", payload: {} });

  writeFileSync(join(migrations, "999_probe.sql"), "create table _probe (x integer);\n");
  migrate(db, migrations, file);
  const backups = readdirSync(join(dir, "app.db-backups"));
  assert.equal(backups.length, 1, "копия взята ровно одна");
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/* Миграция 023 переписывает уже сохранённые данные, поэтому она проверена на
   данных, а не на наличии файла: мир до неё — каталог без 023. */
test("stored confidence moves from the 1..5 ladder to percents", () => {
  const root = mkdtempSync(join(tmpdir(), "lth-conf-"));
  const migrations = join(root, "migrations");
  mkdirSync(migrations);
  const all = readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql")).sort();
  for (const name of all.filter((name) => !name.startsWith("023"))) copyFileSync(join(MIGRATIONS, name), join(migrations, name));

  const file = join(root, "app.db");
  const db = openDb(file);
  migrate(db, migrations, file);
  const id = freshSession(db, "Тест", () => new Date(0)).id;
  appendEvent(db, { sessionId: id, type: "verdict", actor: "server", payload: { verdict: "correct", confidence: 4 } });
  appendEvent(db, { sessionId: id, type: "verdict", actor: "server", payload: { verdict: "correct", confidence: 1 } });
  appendEvent(db, { sessionId: id, type: "verdict", actor: "server", payload: { verdict: "correct" } });

  for (const name of all.filter((name) => name.startsWith("023"))) copyFileSync(join(MIGRATIONS, name), join(migrations, name));
  assert.ok(migrate(db, migrations, file).length >= 1, "023 применилась");

  const rows = db.prepare("select payload from event where type = 'verdict' order by seq").all() as { payload: string }[];
  const values = rows.map((row) => (JSON.parse(row.payload) as { confidence?: number }).confidence);
  assert.deepEqual(values, [80, 20, undefined], "лестница стала процентами, молчание осталось молчанием");

  db.close();
  rmSync(root, { recursive: true, force: true });
});
