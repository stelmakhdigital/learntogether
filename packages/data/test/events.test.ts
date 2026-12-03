import test from "node:test";
import assert from "node:assert/strict";
import { appendEvent, FEED_MAX, FEED_PAGE, headSeq, listEvents, migrate, openDb, tailSeq, freshSession } from "../src/index.ts";
import { fileURLToPath } from "node:url";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

function transcript(events: number) {
  const db = openDb(":memory:");
  migrate(db, MIGRATIONS, ":memory:");
  const { id } = freshSession(db, "урок");
  for (let i = 0; i < events; i += 1) {
    appendEvent(db, { sessionId: id, type: "say", actor: "learner", payload: { text: `строка ${i + 1}` } });
  }
  return { db, sessionId: id };
}

test("a lesson opens at its end, not at its beginning", () => {
  const { db, sessionId } = transcript(120);
  const page = listEvents(db, sessionId, { last: true, limit: 50 });
  assert.equal(page.length, 50);
  assert.equal(page[0]?.seq, 71, "последние 50 событий — это 71…120, а не 1…50");
  assert.equal(page.at(-1)?.seq, 120);
  assert.ok(
    page.every((row, i) => i === 0 || row.seq > (page[i - 1]?.seq ?? 0)),
    "страница приходит по возрастанию seq: лента — это линия времени",
  );
  assert.equal(headSeq(db, sessionId), 1, "читатель узнаёт самый ранний seq и понимает, что показаны не все");
  assert.equal(tailSeq(db, sessionId), 120);
});

test("history is paged backwards from what the reader already holds", () => {
  const { db, sessionId } = transcript(120);
  const older = listEvents(db, sessionId, { last: true, limit: 50, beforeSeq: 71 });
  assert.equal(older[0]?.seq, 21);
  assert.equal(older.at(-1)?.seq, 70, "страница истории заканчивается ровно перед тем, что уже есть");
  assert.ok(older.every((row) => row.seq < 71));
});

test("a live reader follows the tail and gets exactly what it missed", () => {
  const { db, sessionId } = transcript(120);
  const missed = listEvents(db, sessionId, { afterSeq: 118 });
  assert.deepEqual(
    missed.map((row) => row.seq),
    [119, 120],
  );
});

test("page sizes are budgets, not suggestions", () => {
  const small = transcript(FEED_PAGE + 40);
  assert.equal(listEvents(small.db, small.sessionId, { last: true }).length, FEED_PAGE, "страница по умолчанию закреплена");
  assert.equal(
    listEvents(small.db, small.sessionId, { last: true, limit: FEED_PAGE * 10 }).length,
    FEED_PAGE + 40,
    "просить можно больше, но потолок страницы держит",
  );
  const big = transcript(FEED_MAX + 10);
  assert.equal(listEvents(big.db, big.sessionId, { last: true, limit: FEED_PAGE * 10 }).length, FEED_MAX, "и этот потолок тоже");
});
