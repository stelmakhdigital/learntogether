import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { fixedClock, optionOrder } from "@lth/domain";
import {
  claimMemory,
  migrate,
  openCheck,
  openDb,
  recordAnswer,
  recordReview,
  recordVerdict,
  type Db,
} from "@lth/data";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

/**
 * The closed loop of Stage 4: a check is answered → the verdict closes it → the
 * node the step taught is re-scheduled in the same transaction. Everything here
 * is checked through what the base ended up holding, because that date is what
 * the queue will read.
 */
function lesson(): Db {
  const db = openDb(":memory:");
  migrate(db, { dir: MIGRATIONS, file: ":memory:" });
  db.prepare("insert into session (id, title, created_at) values ('ses_1', 'Энтропия', '2026-01-01T00:00:00Z')").run();
  db.prepare("insert into plan_node (id, session_id, title, why, ready_when, position) values ('pln_1', 'ses_1', 'Узел', 'зачем', 'как', 1)").run();
  db.prepare("insert into plan_node (id, session_id, title, why, ready_when, position) values ('pln_2', 'ses_1', 'Чужой узел', 'зачем', 'как', 2)").run();
  for (const [id, plan] of [["stp_1", "pln_1"], ["stp_2", "pln_2"]] as const) {
    db.prepare("insert into step (id, session_id, plan_node_id, status, created_at) values (?, ?, ?, 'open', '2026-01-01T00:00:00Z')").run(id, "ses_1", plan);
  }
  return db;
}

/** A node as the graph writes it when it accepts a step (one node per step). */
function born(db: Db, id: string, stepId: string | null, text = `узел ${id}`, created = "2026-03-01T00:00:00Z"): void {
  db.prepare("insert into claim (id, session_id, origin_step_id, text, is_root, created_at) values (?, ?, ?, ?, ?, ?)")
    .run(id, "ses_1", stepId, text, stepId === null ? 1 : 0, created);
}

const choice = {
  sessionId: "ses_1",
  stepId: "stp_1",
  kind: "choice" as const,
  stem: "Что происходит с энтропией в замкнутой системе?",
  options: ["растёт", "убывает", "не меняется"],
  correct: 0,
};

/** Shown index of a stored option (M-04: the key lives in the row, not on screen). */
function shown(db: Db, checkId: string, stored: number, count = 3): number {
  return optionOrder(checkId, count).indexOf(stored);
}

function reviewEvents(db: Db): { type: string; payload: Record<string, unknown> }[] {
  const rows = db.prepare("select type, payload from event where type = 'review' order by seq").all() as { type: string; payload: string }[];
  return rows.map((row) => ({ type: row.type, payload: JSON.parse(row.payload) as Record<string, unknown> }));
}

test("a passed verdict reschedules the node the step taught, in the same transaction", () => {
  const db = lesson();
  born(db, "clm_1", "stp_1");
  const { check } = openCheck(db, choice);
  recordAnswer(db, { checkId: check.id, chosen: shown(db, check.id, 0), confidence: 70, now: fixedClock("2026-03-10T12:00:00Z") });

  const memory = claimMemory(db, "clm_1")!;
  assert.deepEqual(
    { reps: memory.reps, lapses: memory.lapses, stability: memory.stability },
    { reps: 1, lapses: 0, stability: 2.4 },
    "первый good по своим весам",
  );
  assert.ok(memory.stability > 0);
  // The date is the moment of the verdict + the interval the core named (2 days
  // for a first `good`), not «now» of whoever reads it later.
  assert.equal(memory.due_at, "2026-03-12T12:00:00Z");
  assert.equal(memory.reviewed_at, "2026-03-10T12:00:00Z");

  const events = reviewEvents(db);
  assert.equal(events.length, 1, "ровно одно review-событие на один узел");
  assert.equal(events[0]!.payload.rating, 3, "confidence 70 — середина шкалы, это good");
  assert.equal(events[0]!.payload.interval_days, 2);
});

test("confidence moves the rating: 90 is easy, 30 is hard, 70 is good", () => {
  const seen: Record<number, number> = {};
  for (const confidence of [90, 30, 70]) {
    const db = lesson();
    born(db, "clm_1", "stp_1");
    const { check } = openCheck(db, choice);
    recordAnswer(db, { checkId: check.id, chosen: shown(db, check.id, 0), confidence, now: fixedClock("2026-03-10T12:00:00Z") });
    seen[confidence] = reviewEvents(db)[0]!.payload.rating as number;
  }
  assert.deepEqual(seen, { 90: 4, 30: 2, 70: 3 });
});

test("a not_yet verdict is a lapse: the memory state collapses below what it was", () => {
  const db = lesson();
  born(db, "clm_1", "stp_1");
  const before = recordReview(db, { claimId: "clm_1", rating: 3, now: new Date("2026-03-05T12:00:00Z") });
  assert.ok(before.stability > 0);

  const { check } = openCheck(db, choice);
  recordAnswer(db, { checkId: check.id, chosen: shown(db, check.id, 1), confidence: 70, now: fixedClock("2026-03-10T12:00:00Z") });

  const memory = claimMemory(db, "clm_1")!;
  assert.equal(memory.lapses, 1);
  assert.ok(memory.stability < before.stability, `after ${memory.stability} vs before ${before.stability}`);
  assert.equal(memory.due_at, "2026-03-11T12:00:00Z", "срок = момент вердикта + новый интервал (сутки — минимум)");
  const cadence = (due: string, reviewed: string) => (Date.parse(due) - Date.parse(reviewed)) / 86_400_000;
  assert.ok(
    cadence(memory.due_at, memory.reviewed_at) < cadence(before.due_at, "2026-03-05T12:00:00Z"),
    "после провала узел возвращается чаще, а не продолжает прежний ритм",
  );
  assert.equal(reviewEvents(db)[1]!.payload.rating, 1);
});

test("«не знаю» rates again whatever the verdict line says", () => {
  const db = lesson();
  born(db, "clm_1", "stp_1");
  const { check } = openCheck(db, choice);
  recordAnswer(db, { checkId: check.id, unknown: true, confidence: 100, now: fixedClock("2026-03-10T12:00:00Z") });

  const memory = claimMemory(db, "clm_1")!;
  assert.deepEqual({ reps: memory.reps, lapses: memory.lapses }, { reps: 1, lapses: 1 });
  const events = reviewEvents(db);
  assert.equal(events.length, 1, "отсутствие ответа — тоже контакт с узлом, ровно одна запись");
  assert.equal(events[0]!.payload.rating, 1, "уверенность 100 при «не знаю» ничего не перевешивает");
});

test("a free answer closed by the grader reschedules the node too", () => {
  const db = lesson();
  born(db, "clm_1", "stp_1");
  const { check } = openCheck(db, {
    sessionId: "ses_1",
    stepId: "stp_1",
    kind: "explain" as const,
    stem: "Почему энтропия растёт?",
    reference: "потому что число микросостояний растёт",
  });
  recordAnswer(db, { checkId: check.id, text: "потому что система переходит в более вероятное состояние", confidence: 90, now: fixedClock("2026-03-10T12:00:00Z") });
  assert.equal(claimMemory(db, "clm_1")!.reps, 0, "пока нет вердикта — нет и пересчёта");

  recordVerdict(db, { checkId: check.id, status: "passed", reason: "reference_item", now: fixedClock("2026-03-10T12:00:00Z") });
  const events = reviewEvents(db);
  assert.equal(events.length, 1);
  assert.equal(events[0]!.payload.rating, 4, "прошёл и заявил уверенность 90 — easy");
  assert.equal(claimMemory(db, "clm_1")!.due_at, "2026-03-16T12:00:00Z", "первый easy — шесть суток");
});

test("only the node this step taught is touched", () => {
  const db = lesson();
  born(db, "clm_1", "stp_1");
  born(db, "clm_other_step", "stp_2");
  born(db, "clm_root", null, "корень без шага");
  const untouched = ["clm_other_step", "clm_root"].map((id) => ({ id, before: claimMemory(db, id) }));

  const { check } = openCheck(db, choice);
  recordAnswer(db, { checkId: check.id, chosen: shown(db, check.id, 0), confidence: 70, now: fixedClock("2026-03-10T12:00:00Z") });

  assert.deepEqual(reviewEvents(db).map((row) => row.payload.claim_id), ["clm_1"]);
  for (const row of untouched) {
    assert.deepEqual(claimMemory(db, row.id), row.before, `${row.id} трогать не следовало`);
  }

  // Two nodes of one step would be two records — the schema forbids the first
  // half of that sentence (`claim_one_per_step`), so the loop can only ever see
  // one node per step. Pinned here so the rule is not believed by memory.
  assert.throws(
    () => born(db, "clm_second_of_step", "stp_1", "второй узел того же шага"),
    /UNIQUE constraint failed: claim.origin_step_id/,
  );
});

test("a verdict on a step that taught nothing writes no review and still closes the check", () => {
  const db = lesson();
  const { check } = openCheck(db, choice);
  recordAnswer(db, { checkId: check.id, chosen: shown(db, check.id, 0), confidence: 70, now: fixedClock("2026-03-10T12:00:00Z") });
  assert.deepEqual(reviewEvents(db), []);
  assert.ok((db.prepare("select closed_at from \"check\" where id = ?").get(check.id) as { closed_at: string }).closed_at);
});
