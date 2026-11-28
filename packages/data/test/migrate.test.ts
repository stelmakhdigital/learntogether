import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixedClock } from "@lth/domain";
import { copyDb, migrate, openDb, plannedMigrations } from "../src/index.ts";

function dir(): string {
  return mkdtempSync(join(tmpdir(), "lth-data-"));
}

function migrations(files: Record<string, string>): string {
  const d = dir();
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(d, name), sql);
  return d;
}

const ONE = { "001_init.sql": readFileSync(new URL("../migrations/001_init.sql", import.meta.url), "utf8") };

test("plannedMigrations sorts by the leading number and ignores anything else", () => {
  const d = migrations({
    "010_later.sql": "select 1;",
    "002_second.sql": "select 2;",
    "001_first.sql": "select 1;",
    "notes.md": "не миграция",
    "readme.sql": "не миграция",
  });
  assert.deepEqual(plannedMigrations(d).map((m) => m.name), ["001_first.sql", "002_second.sql", "010_later.sql"]);
});

test("a missing migrations directory is named, not an errno", () => {
  assert.throws(() => plannedMigrations("/нет/такого-каталога"), /нет каталога миграций: \/нет\/такого-каталога/);
});

test("migrate creates the schema once and says so only the first time", () => {
  const d = migrations(ONE);
  const db = openDb(":memory:");
  const first = migrate(db, { dir: d, file: ":memory:" });
  assert.deepEqual(first.applied, ["001_init.sql"]);
  assert.deepEqual(first.backups, []);

  const again = migrate(db, { dir: d, file: ":memory:" });
  assert.deepEqual(again.applied, []);
  assert.ok(
    (db.prepare("select name from sqlite_master where type = 'table' and name = 'session'").get() as { name: string }).name === "session",
  );
  db.close();
});

test("a migration edited after it ran stops the app instead of being re-run", () => {
  const d = migrations(ONE);
  const db = openDb(":memory:");
  migrate(db, { dir: d, file: ":memory:" });
  writeFileSync(join(d, "001_init.sql"), `${ONE["001_init.sql"]!}\n-- подправили тайно\n`);
  assert.throws(() => migrate(db, { dir: d, file: ":memory:" }), /изменена после применения/);
  db.close();
});

test("a recorded migration whose file disappeared is refused, not forgotten", () => {
  const d = migrations(ONE);
  const db = openDb(":memory:");
  migrate(db, { dir: d, file: ":memory:" });
  const other = migrations({ "000_other.sql": "select 1;" });
  assert.throws(() => migrate(db, { dir: other, file: ":memory:" }), /нет в каталоге/);
  db.close();
});

test("a brand-new database is not copied: there is nothing to lose yet", () => {
  const file = join(dir(), "new.db");
  const db = openDb(file);
  const report = migrate(db, { dir: migrations(ONE), file });
  assert.deepEqual(report.applied, ["001_init.sql"]);
  assert.deepEqual(report.backups, []);
  db.close();
});

test("the first pending change is preceded by a copy of the previous state", () => {
  const home = dir();
  const mdir = migrations(ONE);
  const file = join(home, "app.db");
  const db = openDb(file);
  migrate(db, { dir: mdir, file });
  db.prepare("insert into session (id, title, created_at) values ('ses_a', 'Первый', '2026-01-01T00:00:00Z')").run();

  writeFileSync(join(mdir, "002_phase.sql"), "alter table session add column goal text;\n");
  const report = migrate(db, { dir: mdir, file, now: fixedClock("2026-02-03T04:05:06Z") });

  assert.equal(report.applied.length, 1);
  assert.equal(report.backups.length, 1);
  const backup = report.backups[0]!;
  assert.match(backup, /2026-02-03T04-05-06Z-before-002_phase\.sql$/);
  const before = openDb(backup);
  assert.deepEqual(
    (before.prepare("select title from session").all() as { title: string }[]).map((r) => r.title),
    ["Первый"],
  );
  assert.equal(
    (before.prepare("select count(*) as n from pragma_table_info('session') where name = 'goal'").get() as { n: number }).n,
    0,
  );
  before.close();

  const columns = (db.prepare("select name from pragma_table_info('session')").all() as { name: string }[])
    .map((r) => r.name);
  assert.ok(columns.includes("goal"));
  db.close();
});

test("a copy taken by hand opens and holds the same rows", () => {
  const home = dir();
  const file = join(home, "app.db");
  const db = openDb(file);
  migrate(db, { dir: migrations(ONE), file });
  db.prepare("insert into session (id, title, created_at) values ('ses_b', 'Держим', '2026-01-02T00:00:00Z')").run();
  const dest = join(home, "dump", "copy.db");
  copyDb(db, dest);
  db.close();

  const opened = openDb(dest);
  assert.deepEqual(
    (opened.prepare("select title from session").all() as { title: string }[]).map((r) => r.title),
    ["Держим"],
  );
  opened.close();
  assert.throws(() => copyDb(openDb(":memory:"), join(home, "nope.db")), /in-memory/);
});

test("foreign keys are on, so an orphan row cannot be written quietly", () => {
  const d = migrations({
    ...ONE,
    "002_child.sql":
      "create table note (id text primary key, session_id text not null references session(id) on delete cascade);\n",
  });
  const db = openDb(":memory:");
  migrate(db, { dir: d, file: ":memory:" });
  assert.equal((db.pragma("foreign_keys", { simple: true }) as number), 1);
  assert.throws(
    () => db.prepare("insert into note (id, session_id) values ('n', 'ses_missing')").run(),
    /FOREIGN KEY constraint failed/,
  );
  db.close();
});

test("backups go to the requested directory", () => {
  const home = dir();
  const mdir = migrations(ONE);
  const file = join(home, "app.db");
  const db = openDb(file);
  migrate(db, { dir: mdir, file });
  writeFileSync(join(mdir, "002_x.sql"), "select 1;\n");
  const report = migrate(db, { dir: mdir, file, backupDir: join(home, "сбережение") });
  assert.equal(report.backups.length, 1);
  assert.deepEqual(readdirSync(join(home, "сбережение")).length, 1);
  db.close();
});
