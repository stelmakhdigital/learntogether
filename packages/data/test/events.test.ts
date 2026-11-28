import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { fixedClock } from "@lth/domain";
import * as events from "../src/repos/events.ts";
import { appendEvent, listEvents, lastEventSeq, migrate, openDb, type Db } from "../src/index.ts";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

function db(): Db {
  const opened = openDb(":memory:");
  migrate(opened, { dir: MIGRATIONS, file: ":memory:" });
  opened.prepare("insert into session (id, title, created_at) values ('ses_1', 'Тема', '2026-01-01T00:00:00Z')").run();
  opened.prepare("insert into session (id, title, created_at) values ('ses_2', 'Другая', '2026-01-01T00:00:00Z')").run();
  return opened;
}

test("M-12 events are numbered per lesson and in order", () => {
  const target = db();
  const first = appendEvent(target, { sessionId: "ses_1", type: "phase", actor: "server", payload: { to: "probing" } });
  const second = appendEvent(target, { sessionId: "ses_1", type: "note", actor: "teacher", payload: { text: "смотрим" } });
  assert.deepEqual([first.seq, second.seq], [1, 2]);
  assert.equal(lastEventSeq(target, "ses_1"), 2);
  assert.equal(lastEventSeq(target, "ses_2"), 0);
  assert.deepEqual(listEvents(target, "ses_2"), []);
});

test("M-12 the same sequence number cannot be written twice", () => {
  const target = db();
  appendEvent(target, { sessionId: "ses_1", type: "a", actor: "server" });
  assert.throws(
    () => target.prepare("insert into event (id, session_id, seq, type, actor, payload, created_at) values ('evt_x','ses_1',1,'a','server','{}','2026-01-01T00:00:00Z')").run(),
    /UNIQUE constraint failed: event.session_id, event.seq/,
  );
});

test("M-12 the database itself refuses to rewrite or erase an event", () => {
  const target = db();
  const event = appendEvent(target, { sessionId: "ses_1", type: "answer", actor: "learner", payload: { text: "как понял" } });

  assert.throws(
    () => target.prepare("update event set payload = '{\"text\":\"подправили\"}' where id = ?").run(event.id),
    /события только добавляются/,
  );
  assert.throws(() => target.prepare("delete from event where id = ?").run(event.id), /события только добавляются/);
  assert.deepEqual((listEvents(target, "ses_1")[0]!.payload as { text: string }).text, "как понял");
});

test("M-12 nothing in the repository updates or deletes an event", () => {
  // Surface snapshot: a future updateEvent or deleteEvent has to talk this test
  // out of the way, which is the moment the rule gets argued about.
  assert.deepEqual(Object.keys(events).sort(), ["appendEvent", "lastEventSeq", "listEvents"]);
});

test("payload comes back as it was written, and a broken one is an error", () => {
  const target = db();
  const at = fixedClock("2026-04-05T06:07:08Z");
  appendEvent(target, {
    sessionId: "ses_1",
    type: "goal",
    actor: "teacher",
    payload: { aim: "энтропия", ready_when: "сформулирует", numbers: [1, 2] },
    now: at,
  });

  const [event] = listEvents(target, "ses_1");
  assert.deepEqual(event!.payload, { aim: "энтропия", ready_when: "сформулирует", numbers: [1, 2] });
  assert.equal(event!.created_at, "2026-04-05T06:07:08.000Z");
  assert.equal(event!.actor, "teacher");

  target.prepare("insert into event (id, session_id, seq, type, actor, payload, created_at) values ('evt_bad','ses_1',2,'x','server','не json','2026-01-01T00:00:00Z')").run();
  assert.throws(() => listEvents(target, "ses_1"), /событие evt_bad хранит не JSON/);
});

test("events can be read in pages and from a point on", () => {
  const target = db();
  for (let i = 0; i < 5; i += 1) {
    appendEvent(target, { sessionId: "ses_1", type: `e${i}`, actor: "server" });
  }
  assert.deepEqual(
    listEvents(target, "ses_1", { limit: 2 }).map((row) => row.seq),
    [1, 2],
  );
  assert.deepEqual(
    listEvents(target, "ses_1", { afterSeq: 3 }).map((row) => row.type),
    ["e3", "e4"],
  );
});
