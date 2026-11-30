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
  recordVerdict,
  RefusedError,
  type Db,
} from "@lth/data";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

/**
 * A check that names its node (`check.claim_id`, migration 010). The whole
 * point is the real order of the lesson: the node is born from an accepted
 * step, and only LATER can a check name it — that check is the next contact,
 * and its verdict reschedules the node instead of birthing a copy of it.
 */
function lesson(): Db {
  const db = openDb(":memory:");
  migrate(db, { dir: MIGRATIONS, file: ":memory:" });
  db.prepare("insert into session (id, title, created_at) values ('ses_1', 'Энтропия', '2026-01-01T00:00:00Z')").run();
  db.prepare("insert into plan_node (id, session_id, title, why, ready_when, position) values ('pln_1', 'ses_1', 'Стрела', 'зачем', 'как', 1)").run();
  db.prepare("insert into plan_node (id, session_id, title, why, ready_when, position) values ('pln_2', 'ses_1', 'Границы', 'зачем', 'как', 2)").run();
  return db;
}

let stepSeq = 0;
function openStepRow(db: Db, planId: string): string {
  stepSeq += 1;
  const id = `stp_${stepSeq}`;
  db.prepare("insert into step (id, session_id, plan_node_id, status, created_at) values (?, 'ses_1', ?, 'open', '2026-03-01T00:00:00Z')")
    .run(id, planId);
  return id;
}

/** Birth one node the way the lesson does: step → check passed → accept → record. */
function bornNode(db: Db, text: string): string {
  const stepId = openStepRow(db, "pln_1");
  const { check } = openCheck(db, {
    sessionId: "ses_1",
    stepId,
    kind: "choice",
    stem: "Что происходит с энтропией в замкнутой системе?",
    options: ["растёт", "убывает", "не меняется"],
    correct: 0,
    now: fixedClock("2026-03-01T00:00:00Z"),
  });
  recordAnswer(db, { checkId: check.id, chosen: shown(db, check.id, 0), confidence: 70, now: fixedClock("2026-03-02T12:00:00Z") });
  acceptStep(db, { sessionId: "ses_1", stepId, now: fixedClock("2026-03-02T12:00:00Z") });
  recordClaim(db, { sessionId: "ses_1", text, isRoot: true, originStepId: stepId, now: fixedClock("2026-03-02T12:10:00Z") });
  return (db.prepare("select id from claim").get() as { id: string }).id;
}

function shown(db: Db, checkId: string, stored: number, count = 3): number {
  return optionOrder(checkId, count).indexOf(stored);
}

function events(db: Db, type: string): Record<string, unknown>[] {
  return (db.prepare("select payload from event where type = ? order by seq").all(type) as { payload: string }[])
    .map((row) => JSON.parse(row.payload) as Record<string, unknown>);
}

function code(running: () => unknown): string | null {
  try {
    running();
    return null;
  } catch (error) {
    return error instanceof RefusedError ? error.code : `не RefusedError: ${(error as Error).message}`;
  }
}

test("a later check that names the node is its next contact: reps grow, no copy is born", () => {
  const db = lesson();
  const claimId = bornNode(db, "энтропия замкнутой системы не убывает");
  const first = claimMemory(db, claimId)!;
  assert.deepEqual({ reps: first.reps, stability: first.stability }, { reps: 1, stability: 2.4 }, "рождение уже посчитано");

  const step2 = openStepRow(db, "pln_2");
  const { check } = openCheck(db, {
    sessionId: "ses_1",
    stepId: step2,
    kind: "choice",
    stem: "Как ведёт себя порядок в замкнутой системе?",
    options: ["не растёт", "растёт"],
    correct: 0,
    claimId,
    now: fixedClock("2026-03-06T09:00:00Z"),
  });
  recordAnswer(db, { checkId: check.id, chosen: optionOrder(check.id, 2).indexOf(0), confidence: 90, now: fixedClock("2026-03-06T09:30:00Z") });

  const after = claimMemory(db, claimId)!;
  assert.equal(after.reps, 2, "это был второй контакт с тем же узлом");
  assert.ok(after.stability > first.stability, `память выросла: ${first.stability} → ${after.stability}`);
  assert.equal(after.reviewed_at, "2026-03-06T09:30:00Z", "момент контакта — ответ, не вердикт оценщика");
  assert.notEqual(after.due_at, first.due_at, "срок назван заново");
  assert.equal((db.prepare("select count(*) n from claim").get() as { n: number }).n, 1, "повторение не родило дубль");
  assert.deepEqual(events(db, "review").map((e) => e.claim_id), [claimId, claimId], "второе review — о том же узле");
});

test("a not_yet verdict on a named node is a lapse for it", () => {
  const db = lesson();
  const claimId = bornNode(db, "энтропия замкнутой системы не убывает");
  const step2 = openStepRow(db, "pln_2");
  const { check } = openCheck(db, {
    sessionId: "ses_1",
    stepId: step2,
    kind: "choice",
    stem: "Где это перестаёт работать?",
    options: ["в открытых системах", "всегда"],
    correct: 0,
    claimId,
  });
  recordAnswer(db, { checkId: check.id, chosen: optionOrder(check.id, 2).indexOf(1), confidence: 80, now: fixedClock("2026-03-09T10:00:00Z") });

  const memory = claimMemory(db, claimId)!;
  assert.deepEqual({ reps: memory.reps, lapses: memory.lapses }, { reps: 2, lapses: 1 });
  assert.equal(memory.due_at, "2026-03-10T10:00:00Z", "срок = ответ + минимальный интервал");
});

test("a check without claimId behaves exactly as before: it reschedules nobody", () => {
  const db = lesson();
  const claimId = bornNode(db, "энтропия замкнутой системы не убывает");
  const before = claimMemory(db, claimId)!;

  const step2 = openStepRow(db, "pln_2");
  const { check } = openCheck(db, {
    sessionId: "ses_1",
    stepId: step2,
    kind: "choice",
    stem: "А теперь про границы?",
    options: ["да", "нет"],
    correct: 0,
  });
  recordAnswer(db, { checkId: check.id, chosen: optionOrder(check.id, 2).indexOf(0), confidence: 80, now: fixedClock("2026-03-06T09:00:00Z") });

  assert.deepEqual(claimMemory(db, claimId)!, before, "вопрос не про узел — узел не тронут");
  assert.equal(events(db, "review").length, 1, "только рождение");
});

test("an unknown claimId is refused, and not a row is written", () => {
  const db = lesson();
  const stepId = openStepRow(db, "pln_1");
  const before = {
    checks: (db.prepare(`select count(*) n from "check"`).get() as { n: number }).n,
    events: (db.prepare("select count(*) n from event").get() as { n: number }).n,
  };
  const failure = code(() => openCheck(db, {
    sessionId: "ses_1",
    stepId,
    kind: "choice",
    stem: "Про что спросим?",
    options: ["про всё", "ни про что"],
    correct: 0,
    claimId: "clm_нет-такого",
  }));
  assert.equal(failure, "claim_missing");
  assert.deepEqual(
    {
      checks: (db.prepare(`select count(*) n from "check"`).get() as { n: number }).n,
      events: (db.prepare("select count(*) n from event").get() as { n: number }).n,
    },
    before,
    "отказ ничего не дописал",
  );
});

test("the leak rule cuts both ways: a topic passes, the node's own words do not", () => {
  const db = lesson();
  const claimId = bornNode(db, "энтропия замкнутой системы не убывает");

  // Мера по границам слов, не по знакам: тема держится отдельными словами и
  // трёхсловными падежными фразами. Общая фраза «в замкнутой системе» длиннее
  // прежнего 20-значного порога (21 знак), но это три токена — вопрос проходит.
  // Ровно эту пару мерил судья на старом правиле и получал отказ.
  const topicStep = openStepRow(db, "pln_1");
  assert.equal(code(() => openCheck(db, {
    sessionId: "ses_1",
    stepId: topicStep,
    kind: "choice",
    stem: "Что происходит с энтропией в замкнутой системе?",
    options: ["растёт", "не меняется"],
    correct: 0,
    claimId,
  })), null, "вопрос про тему обязан проходить, даже деля с узлом 20+ знаков");
  const topicOpen = db.prepare(`select id from "check" where closed_at is null`).get() as { id: string };
  recordAnswer(db, { checkId: topicOpen.id, unknown: true, confidence: 0 });

  // Дословные 3–4 слова узла — цитата, и она отвергается.
  const quoteStep = openStepRow(db, "pln_1");
  assert.equal(code(() => openCheck(db, {
    sessionId: "ses_1",
    stepId: quoteStep,
    kind: "choice",
    stem: "Верно, что энтропия замкнутой системы не убывает?",
    options: ["да", "нет"],
    correct: 0,
    claimId,
  })), "check_leaks_claim", "четыре слова узла подряд — цитата");

  // Регистр и Ё не обходят меру: тот же прогон заглавными и с «е» вместо «ё» —
  // та же цитата (wordsKey ровняет их до сверки).
  const shoutStep = openStepRow(db, "pln_1");
  assert.equal(code(() => openCheck(db, {
    sessionId: "ses_1",
    stepId: shoutStep,
    kind: "choice",
    stem: "ЭНТРОПИЯ ЗАМКНУТОЙ СИСТЕМЫ НЕ УБЫВАЕТ?",
    options: ["да", "нет"],
    correct: 0,
    claimId,
  })), "check_leaks_claim", "крик и ё правила не обходят");
  // Обе цитаты отвергнуты молча: открытых проверок нет, идти дальше можно.
  assert.equal((db.prepare(`select count(*) n from "check" where closed_at is null`).get() as { n: number }).n, 0,
    "отказанная цитата не оставляет открытой проверки");

  const eventsBefore = (db.prepare("select count(*) n from event").get() as { n: number }).n;
  const step3 = openStepRow(db, "pln_2");
  const failure = code(() => openCheck(db, {
    sessionId: "ses_1",
    stepId: step3,
    kind: "choice",
    // Регистр, ё, пунктуация и лишние пробелы правила не обходят: сравниваются
    // приведённые строки (wordsKey), а не байты в наглой вставке.
    stem: "  Верно ли, что   ЭНТРОПИЯ ЗАМКНУТОЙ СИСТЕМЫ НЕ УБЫВАЕТ ?  ",
    options: ["да", "нет"],
    correct: 0,
    claimId,
  }));
  assert.equal(failure, "check_leaks_claim");
  assert.equal((db.prepare(`select count(*) n from "check" where step_id = ?`).get(step3) as { n: number }).n, 0,
    "ни строки проверки не записано");
  assert.equal((db.prepare("select count(*) n from event").get() as { n: number }).n, eventsBefore);
});

test("a leak refusal names the claim it refused on", () => {
  const db = lesson();
  const claimId = bornNode(db, "энтропия замкнутой системы не убывает");
  const step2 = openStepRow(db, "pln_2");
  try {
    openCheck(db, {
      sessionId: "ses_1",
      stepId: step2,
      kind: "explain",
      stem: "Повтори: энтропия замкнутой системы не убывает.",
      reference: "своими словами",
      claimId,
    });
    assert.fail("утечка обязана быть отвергнута");
  } catch (error) {
    assert.ok(error instanceof RefusedError);
    assert.equal(error.code, "check_leaks_claim");
    assert.ok(error.message.includes(claimId), `в отказе назван узел: ${error.message}`);
  }
});

/** [R2] на настоящем пути: нечитаемая дата памяти не стоит ученику вердикта. */
test("choice path with a corrupt reviewed_at: verdict written, check closed, skip named", () => {
  const db = lesson();
  const claimId = bornNode(db, "энтропия замкнутой системы не убывает");
  db.prepare("update claim set reviewed_at = 'на глаз' where id = ?").run(claimId);
  const before = claimMemory(db, claimId)!;

  const step2 = openStepRow(db, "pln_2");
  const { check } = openCheck(db, {
    sessionId: "ses_1",
    stepId: step2,
    kind: "choice",
    stem: "Ну как там порядок?",
    options: ["не растёт", "растёт"],
    correct: 0,
    claimId,
    now: fixedClock("2026-03-06T09:00:00Z"),
  });
  const answer = recordAnswer(db, { checkId: check.id, chosen: optionOrder(check.id, 2).indexOf(0), confidence: 90, now: fixedClock("2026-03-06T09:30:00Z") });
  assert.deepEqual(answer.verdict?.status, "passed", "вердикт дожил до wire");

  const memory = claimMemory(db, claimId)!;
  assert.deepEqual({ stability: memory.stability, reps: memory.reps, due_at: memory.due_at },
    { stability: before.stability, reps: before.reps, due_at: before.due_at }, "сроки не тронуты");
  assert.deepEqual(events(db, "review_skipped"), [
    { claim_id: claimId, text: "энтропия замкнутой системы не убывает", reason: "unreadable_reviewed_at" },
  ]);
  assert.ok(db.prepare(`select closed_at from "check" where id = ?`).get(check.id), "проверка закрыта");
});

test("grader path with a corrupt reviewed_at: one verdict, no half-state", () => {
  const db = lesson();
  const claimId = bornNode(db, "энтропия замкнутой системы не убывает");
  db.prepare("update claim set reviewed_at = 'на глаз' where id = ?").run(claimId);

  const step2 = openStepRow(db, "pln_2");
  const { check } = openCheck(db, {
    sessionId: "ses_1",
    stepId: step2,
    kind: "explain",
    stem: "Сформулируй своими словами.",
    reference: "беспорядок не убывает",
    claimId,
  });
  recordAnswer(db, { checkId: check.id, text: "беспорядок только растёт", confidence: 70, now: fixedClock("2026-03-06T09:30:00Z") });
  recordVerdict(db, { checkId: check.id, status: "passed", reason: "reference_covered", now: fixedClock("2026-03-06T09:40:00Z") });

  assert.deepEqual(events(db, "review_skipped").map((e) => e.reason), ["unreadable_reviewed_at"]);
  const closed = db.prepare(`select closed_at, answered_at from "check" where id = ?`).get(check.id) as { closed_at: string | null };
  assert.ok(closed.closed_at, "вердикт и закрытая проверка — один факт");
  assert.equal(events(db, "review").length, 1, "пересчёта не было");
});

test("if the memory reschedule blows up, the verdict blows up with it (no half-states)", () => {
  const db = lesson();
  const claimId = bornNode(db, "энтропия замкнутой системы не убывает");
  // Not a date disease (those are named skips) — a broken memory number: the
  // pure core refuses it, and `recordVerdict` must roll its own facts back.
  db.prepare("update claim set stability = 'не число' where id = ?").run(claimId);

  const step2 = openStepRow(db, "pln_2");
  const { check } = openCheck(db, {
    sessionId: "ses_1",
    stepId: step2,
    kind: "explain",
    stem: "Опиши свободным ответом.",
    reference: "беспорядок не убывает",
    claimId,
  });
  recordAnswer(db, { checkId: check.id, text: "беспорядок растёт", confidence: 60, now: fixedClock("2026-03-06T09:30:00Z") });

  assert.throws(() => recordVerdict(db, { checkId: check.id, status: "passed", reason: "reference_covered" }), RangeError);
  assert.equal((db.prepare("select count(*) n from verdict where check_id = ?").get(check.id) as { n: number }).n, 0, "вердикта не осталось");
  assert.equal((db.prepare(`select closed_at from "check" where id = ?`).get(check.id) as { closed_at: string | null }).closed_at, null,
    "и проверка осталась открытой");
  assert.equal((db.prepare("select count(*) n from answer where check_id = ?").get(check.id) as { n: number }).n, 1, "ответ ученика — отдельный факт, он жив");
});
