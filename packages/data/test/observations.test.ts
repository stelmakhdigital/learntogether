import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import {
  createSession,
  listEvents,
  migrate,
  observations,
  openDb,
  recordObservations,
  RefusedError,
  type Db,
} from "../src/index.ts";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

function lesson(): { db: Db; sessionId: string } {
  const db = openDb(":memory:");
  migrate(db, { dir: MIGRATIONS, file: ":memory:" });
  return { db, sessionId: createSession(db, { title: "Энтропия" }).id };
}

function code(running: () => unknown): string | null {
  try {
    running();
    return null;
  } catch (error) {
    return error instanceof RefusedError ? error.code : `не RefusedError: ${(error as Error).message}`;
  }
}

test("a probe records what the teacher saw, as several facts", () => {
  const { db, sessionId } = lesson();
  const written = recordObservations(db, {
    sessionId,
    observations: [
      { sign: "называет энтропию беспорядком", relation: "holds" },
      { sign: "условие замкнутости", relation: "partial", note: "  вспоминает после подсказки  " },
      { sign: "связь с вторым началом", relation: "absent" },
    ],
  });

  assert.equal(written.length, 3);
  assert.equal(written[1]!.note, "вспоминает после подсказки");
  assert.equal(written[0]!.note, null);
  assert.deepEqual(
    observations(db, sessionId).map((row) => [row.sign, row.relation]),
    [
      ["называет энтропию беспорядком", "holds"],
      ["условие замкнутости", "partial"],
      ["связь с вторым началом", "absent"],
    ],
  );
  assert.deepEqual(
    listEvents(db, sessionId).map((row) => `${row.actor}:${row.type}`),
    ["teacher:probe"],
  );
});

test("a later look is a new fact, not a corrected one", () => {
  const { db, sessionId } = lesson();
  recordObservations(db, { sessionId, observations: [{ sign: "условие замкнутости", relation: "absent" }] });
  recordObservations(db, { sessionId, observations: [{ sign: "условие замкнутости", relation: "holds" }] });

  assert.deepEqual(
    observations(db, sessionId).map((row) => row.relation),
    ["absent", "holds"],
    "след понимания остаётся",
  );
});

test("an observation has a sign and a known relation", () => {
  const { db, sessionId } = lesson();
  assert.equal(code(() => recordObservations(db, { sessionId, observations: [] })), "probe_empty");
  assert.equal(code(() => recordObservations(db, { sessionId, observations: [{ sign: "  ", relation: "holds" }] })), "observation_sign_missing");
  assert.equal(
    code(() => recordObservations(db, { sessionId, observations: [{ sign: "что-то", relation: "на глаз" as "holds" }] })),
    "observation_relation_unknown",
  );
  assert.deepEqual(observations(db, sessionId), []);
});

test("«держит неверное» and «не знает» are different facts, and the base keeps them apart", () => {
  const { db, sessionId } = lesson();
  recordObservations(db, {
    sessionId,
    observations: [
      { sign: "энтропия = беспорядок в любой системе", relation: "confused" },
      { sign: "формула", relation: "absent" },
    ],
  });
  assert.deepEqual(observations(db, sessionId).map((row) => row.relation), ["confused", "absent"]);

  assert.throws(
    () =>
      db
        .prepare("insert into observation (id, session_id, sign, relation, created_at) values ('obs_x',?, 'что-то', 'почти', '2026-01-01T00:00:00Z')")
        .run(sessionId),
    /CHECK constraint failed/,
  );
});
