import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { fixedClock, optionOrder } from "@lth/domain";
import {
  acceptStep,
  claimMemory,
  migrate,
  openCheck,
  openDb,
  recordAnswer,
  recordClaim,
  type Db,
} from "@lth/data";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

/**
 * The first contact of a node with memory, in the order the lesson actually
 * produces: `openStep → openCheck → recordAnswer → acceptStep → recordClaim`.
 * The node is born AFTER the verdict of its step (a check needs the step open,
 * `recordClaim` needs it accepted, and `claim_one_per_step` forbids a second
 * node), so nothing can reschedule this node at the verdict — the birth itself
 * is the rescheduling. Everything is checked through what the base ended up
 * holding, because that date is what the queue will read.
 */
function lesson(): Db {
  const db = openDb(":memory:");
  migrate(db, { dir: MIGRATIONS, file: ":memory:" });
  db.prepare("insert into session (id, title, created_at) values ('ses_1', 'Энтропия', '2026-01-01T00:00:00Z')").run();
  db.prepare("insert into plan_node (id, session_id, title, why, ready_when, position) values ('pln_1', 'ses_1', 'Узел', 'зачем', 'как', 1)").run();
  db.prepare("insert into plan_node (id, session_id, title, why, ready_when, position) values ('pln_2', 'ses_1', 'Чужой узел', 'зачем', 'как', 2)").run();
  return db;
}

/** The whole taught half of the real order, up to (not including) the node write. */
function stepAccepted(db: Db, stepId: string, planId: string, confidence: number, answerAt: string): string {
  db.prepare("insert into step (id, session_id, plan_node_id, status, created_at) values (?, 'ses_1', ?, 'open', ?)")
    .run(stepId, planId, "2026-03-01T00:00:00Z");
  const { check } = openCheck(db, {
    sessionId: "ses_1",
    stepId,
    kind: "choice",
    stem: "Что происходит с энтропией в замкнутой системе?",
    options: ["растёт", "убывает", "не меняется"],
    correct: 0,
    now: fixedClock("2026-03-01T00:00:00Z"),
  });
  recordAnswer(db, {
    checkId: check.id,
    chosen: shown(db, check.id, 0),
    confidence,
    now: fixedClock(answerAt),
  });
  acceptStep(db, { sessionId: "ses_1", stepId, now: fixedClock(answerAt) });
  return check.id;
}

/** Shown index of a stored option (M-04: the key lives in the row, not on screen). */
function shown(db: Db, checkId: string, stored: number, count = 3): number {
  return optionOrder(checkId, count).indexOf(stored);
}

function reviewEvents(db: Db): { type: string; payload: Record<string, unknown> }[] {
  const rows = db.prepare("select type, payload from event where type = 'review' order by seq").all() as { type: string; payload: string }[];
  return rows.map((row) => ({ type: row.type, payload: JSON.parse(row.payload) as Record<string, unknown> }));
}

test("the node born of an accepted step is scheduled at the answer's moment, once", () => {
  const db = lesson();
  stepAccepted(db, "stp_1", "pln_1", 70, "2026-03-10T12:00:00Z");
  // The teacher gets to `node_record` a day later: the schedule must not move
  // with that delay, memory is measured from the learner's answer.
  recordClaim(db, {
    sessionId: "ses_1",
    text: "энтропия замкнутой системы не убывает",
    isRoot: true,
    originStepId: "stp_1",
    now: fixedClock("2026-03-11T09:00:00Z"),
  });

  const id = (db.prepare("select id from claim").get() as { id: string }).id;
  const memory = claimMemory(db, id)!;
  assert.deepEqual(
    { reps: memory.reps, lapses: memory.lapses, stability: memory.stability, difficulty: memory.difficulty },
    { reps: 1, lapses: 0, stability: 2.4, difficulty: 6 },
    "первый good по своим весам",
  );
  // The date is the moment of the verdict + the interval the core named (2 days
  // for a first `good`), not the birth trigger's «рождение + 1 сутки».
  assert.equal(memory.reviewed_at, "2026-03-10T12:00:00Z");
  assert.equal(memory.due_at, "2026-03-12T12:00:00Z");

  const events = reviewEvents(db);
  assert.equal(events.length, 1, "ровно одно review-событие на рождение");
  assert.equal(events[0]!.payload.rating, 3, "confidence 70 — середина шкалы, это good");
  assert.equal(events[0]!.payload.interval_days, 2);
});

test("the first rating reads the confidence: 90 easy/6 сут., 60 good/2, 10 hard/1", () => {
  const seen: Record<number, { rating: number; stability: number; difficulty: number; interval: number }> = {};
  for (const [n, confidence] of [[1, 90], [2, 60], [3, 10]] as const) {
    const db = lesson();
    stepAccepted(db, `stp_${n}`, "pln_1", confidence, "2026-03-10T12:00:00Z");
    recordClaim(db, {
      sessionId: "ses_1",
      text: `узел ${n}`,
      isRoot: true,
      originStepId: `stp_${n}`,
      now: fixedClock("2026-03-11T09:00:00Z"),
    });
    const id = (db.prepare("select id from claim").get() as { id: string }).id;
    const memory = claimMemory(db, id)!;
    const event = reviewEvents(db)[0]!.payload;
    seen[confidence] = {
      rating: event.rating as number,
      stability: memory.stability,
      difficulty: memory.difficulty,
      interval: event.interval_days as number,
    };
    assert.equal(
      memory.due_at,
      new Date(Date.parse("2026-03-10T12:00:00Z") + (event.interval_days as number) * 86_400_000).toISOString().slice(0, 19) + "Z",
      "срок назван планировщиком от момента вердикта",
    );
  }
  assert.deepEqual(seen, {
    90: { rating: 4, stability: 5.8, difficulty: 5, interval: 6 },
    60: { rating: 3, stability: 2.4, difficulty: 6, interval: 2 },
    10: { rating: 2, stability: 0.8, difficulty: 7, interval: 1 },
  });
});

test("only the node this step taught is touched", () => {
  const db = lesson();
  stepAccepted(db, "stp_1", "pln_1", 70, "2026-03-10T12:00:00Z");
  // Another node of another lesson, and a root that no step taught: neither
  // answers this check, neither may move when this node is born.
  db.prepare("insert into session (id, title, created_at) values ('ses_2', 'Рычаги', '2025-12-01T00:00:00Z')").run();
  db.prepare("insert into claim (id, session_id, text, is_root, created_at) values ('clm_other', 'ses_2', 'рычаг равновесен', 1, '2025-12-02T00:00:00Z')").run();
  const untouched = ["clm_other"].map((id) => ({ id, before: claimMemory(db, id) }));

  recordClaim(db, {
    sessionId: "ses_1",
    text: "энтропия не убывает",
    isRoot: true,
    originStepId: "stp_1",
    now: fixedClock("2026-03-10T12:30:00Z"),
  });

  const born = (db.prepare("select id from claim where session_id = 'ses_1'").get() as { id: string }).id;
  assert.deepEqual(reviewEvents(db).map((row) => row.payload.claim_id), [born]);
  for (const row of untouched) {
    assert.deepEqual(claimMemory(db, row.id), row.before, `${row.id} трогать не следовало`);
  }
});

test("«не знаю» cannot birth a node: the step it would rate is never accepted", () => {
  const db = lesson();
  db.prepare("insert into step (id, session_id, plan_node_id, status, created_at) values ('stp_1', 'ses_1', 'pln_1', 'open', '2026-03-01T00:00:00Z')").run();
  const { check } = openCheck(db, {
    sessionId: "ses_1",
    stepId: "stp_1",
    kind: "choice",
    stem: "Что не убывает?",
    options: ["энтропия", "порядок"],
    correct: 0,
  });
  recordAnswer(db, { checkId: check.id, unknown: true, confidence: 100, now: fixedClock("2026-03-10T12:00:00Z") });

  // The rating at birth is never AGAIN because AGAIN never reaches birth:
  // «не знаю» closes the check with not_yet, and not_yet does not accept the step.
  assert.throws(() => acceptStep(db, { sessionId: "ses_1", stepId: "stp_1" }), /check_not_passed|вердикт not_yet/);
  assert.deepEqual(reviewEvents(db), [], "пока шаг не принят — узла нет, пересчёта нет");
});

test("a step accepted beside the flow (no verdict to read) leaves the birth trigger in charge", () => {
  const db = lesson();
  // A row inserted without the check/verdict path: `recordClaim` refuses an
  // open step, so only a hand-inserted 'accepted' step can lack a verdict.
  db.prepare("insert into step (id, session_id, plan_node_id, status, created_at, accepted_at) values ('stp_raw', 'ses_1', 'pln_1', 'accepted', '2026-03-01T00:00:00Z', '2026-03-05T00:00:00Z')").run();
  recordClaim(db, {
    sessionId: "ses_1",
    text: "узел без вердикта",
    isRoot: true,
    originStepId: "stp_raw",
    now: fixedClock("2026-03-05T12:00:00Z"),
  });

  const id = (db.prepare("select id from claim").get() as { id: string }).id;
  const memory = claimMemory(db, id)!;
  assert.deepEqual({ reps: memory.reps, stability: memory.stability }, { reps: 0, stability: 0 });
  assert.equal(memory.due_at, "2026-03-06T12:00:00Z", "страховка рождения: срок через сутки, планировщик к нему не касался");
  assert.deepEqual(reviewEvents(db), []);
});
