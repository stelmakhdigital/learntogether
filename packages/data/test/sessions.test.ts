import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { fixedClock } from "@lth/domain";
import { createSession, getSession, listSessions, migrate, openDb, type Db } from "../src/index.ts";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

function db(): Db {
  const opened = openDb(":memory:");
  migrate(opened, { dir: MIGRATIONS, file: ":memory:" });
  return opened;
}

test("an empty library lists nothing rather than pretending", () => {
  assert.deepEqual(listSessions(db()), []);
});

test("a session is stored with a trimmed title and an opaque id", () => {
  const at = fixedClock("2026-03-01T09:00:00Z");
  const session = createSession(db(), { title: "  Термодинамика  ", now: at });
  assert.equal(session.title, "Термодинамика");
  assert.equal(session.phase, "start");
  assert.equal(session.created_at, "2026-03-01T09:00:00.000Z");
  assert.match(session.id, /^ses_[0-9a-f-]{36}$/);
});

test("a blank title is refused before it reaches the database", () => {
  const target = db();
  for (const blank of ["", "   ", "\t\n"]) {
    assert.throws(() => createSession(target, { title: blank }), /нужно название/);
  }
  assert.deepEqual(listSessions(target), []);
});

test("the list is newest first and stable when two sessions share a moment", () => {
  const target = db();
  const at = fixedClock("2026-03-01T09:00:00Z");
  createSession(target, { title: "Рано", id: "ses_1", now: fixedClock("2026-02-01T09:00:00Z") });
  createSession(target, { title: "Поздно", id: "ses_2", now: at });
  createSession(target, { title: "Одновременно б", id: "ses_b", now: at });
  createSession(target, { title: "Одновременно а", id: "ses_a", now: at });
  assert.deepEqual(
    listSessions(target).map((row) => row.title),
    ["Поздно", "Одновременно а", "Одновременно б", "Рано"],
  );
});

test("a reused id is refused, and an unknown id reads back as nothing", () => {
  const target = db();
  createSession(target, { title: "Занятый", id: "ses_dup" });
  assert.throws(() => createSession(target, { title: "Второй", id: "ses_dup" }), /UNIQUE constraint failed/);
  assert.equal(getSession(target, "ses_none"), null);
  assert.equal(getSession(target, "ses_dup")?.title, "Занятый");
});
