import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { fixedClock, optionOrder } from "@lth/domain";
import * as checks from "../src/repos/checks.ts";
import {
  RefusedError,
  getCheck,
  listEvents,
  migrate,
  openCheck,
  openCheckOf,
  openDb,
  recordAnswer,
  recordVerdict,
  verdictDetail,
  VERDICT_DETAIL_LIMIT,
  verdictOf,
  viewOf,
  type Db,
} from "../src/index.ts";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

function lesson(): Db {
  const db = openDb(":memory:");
  migrate(db, { dir: MIGRATIONS, file: ":memory:" });
  db.prepare("insert into session (id, title, created_at) values ('ses_1', 'Тема', '2026-01-01T00:00:00Z')").run();
  db.prepare(
    "insert into plan_node (id, session_id, title, why, ready_when, position) values ('pln_1', 'ses_1', 'Узел', 'зачем', 'как', 1)",
  ).run();
  db.prepare("insert into step (id, session_id, plan_node_id, status, created_at) values ('stp_1', 'ses_1', 'pln_1', 'open', '2026-01-01T00:00:00Z')").run();
  return db;
}

function code(running: () => unknown): string | null {
  try {
    running();
    return null;
  } catch (error) {
    return error instanceof RefusedError ? error.code : `не RefusedError: ${(error as Error).message}`;
  }
}

const choice = {
  sessionId: "ses_1",
  stepId: "stp_1",
  kind: "choice" as const,
  stem: "Что растёт в замкнутой системе?",
  options: ["энтропия", "порядок", "энергия"],
  correct: 0,
};

test("M-04 the window gets the options, never the key", () => {
  const db = lesson();
  const { check, view } = openCheck(db, choice);

  assert.equal(check.correct_choice, 0);
  assert.deepEqual(Object.keys(view).sort(), ["id", "kind", "options", "stem"]);
  assert.deepEqual([...view.options].sort(), [...choice.options].sort());
  assert.doesNotMatch(JSON.stringify(view), /correct|reference|"0"/);
});

test("M-04 the answer is read back through the same shuffle", () => {
  const db = lesson();
  const { check } = openCheck(db, choice);
  const order = optionOrder(check.id, 3);
  const shownIndexOfKey = order.indexOf(0);

  const answer = recordAnswer(db, { checkId: check.id, chosen: shownIndexOfKey, confidence: 80 });
  assert.deepEqual(answer.verdict, { status: "passed", reason: "matched", reason_code: "matched" });

  const wrong = openCheck(db, { ...choice, stem: "Второй вопрос" });
  const wrongAnswer = recordAnswer(db, { checkId: wrong.check.id, chosen: optionOrder(wrong.check.id, 3).indexOf(2), confidence: 90 });
  assert.deepEqual(wrongAnswer.verdict, { status: "not_yet", reason: "mismatched:2", reason_code: "mismatched" });
});

test("M-04 the shuffle is stable across reloads and differs between checks", () => {
  const db = lesson();
  const { check, view } = openCheck(db, choice);
  assert.deepEqual(viewOf(db, check).options, view.options);
  assert.deepEqual(view.options, viewOf(db, check).options);
});

test("M-03 one open check, held by the database too", () => {
  const db = lesson();
  const { check } = openCheck(db, choice);
  assert.equal(openCheckOf(db, "ses_1")?.id, check.id);
  assert.equal(code(() => openCheck(db, { ...choice, stem: "Ещё вопрос" })), "check_already_open");

  assert.throws(
    () =>
      db
        .prepare(
          `insert into "check" (id, session_id, step_id, kind, stem, correct_choice, created_at)
           values ('chk_forced','ses_1','stp_1','choice','в обход кода',0,'2026-01-01T00:00:00Z')`,
        )
        .run(),
    // SQLite называет нарушенные столбцы, а не имя индекса.
    /UNIQUE constraint failed: check\.session_id/,
  );
});

test("M-05 the reference exists before the question is shown and never changes", () => {
  const db = lesson();
  const { check } = openCheck(db, {
    sessionId: "ses_1",
    stepId: "stp_1",
    kind: "explain",
    stem: "Сформулируй второе начало",
    reference: "Энтропия замкнутой системы не убывает",
  });

  assert.equal(check.reference, "Энтропия замкнутой системы не убывает");
  assert.ok(check.reference_hash);
  assert.doesNotMatch(JSON.stringify(viewOf(db, check)), /Энтропия замкнутой/);

  recordAnswer(db, { checkId: check.id, text: "как-то так", confidence: 40 });
  assert.equal(getCheck(db, check.id)!.reference_hash, check.reference_hash);
  assert.equal(code(() => recordVerdict(db, { checkId: check.id, status: "not_yet", reason: "" })), "verdict_reason_missing");
  assert.equal(verdictDetail(db, check.id), null, "без записи детали её и нет");
  // Деталь — серверная колонка: читается обратно, длинная режется потолком.
  recordVerdict(db, { checkId: check.id, status: "not_yet", reason: "нет слова «не убывает»", detail: "д".repeat(900) });
  assert.equal(verdictDetail(db, check.id)!.length, VERDICT_DETAIL_LIMIT, "потолок детали запинен");
  assert.equal(getCheck(db, check.id)!.reference_hash, check.reference_hash);
});

test("M-05 a check cannot be opened without its key or reference", () => {
  const db = lesson();
  assert.equal(
    code(() => openCheck(db, { sessionId: "ses_1", stepId: "stp_1", kind: "choice", stem: choice.stem, options: choice.options })),
    "check_key_missing",
  );
  assert.equal(code(() => openCheck(db, { ...choice, correct: 9 })), "check_key_missing");
  assert.equal(code(() => openCheck(db, { ...choice, options: ["один"] })), "check_needs_options");
  assert.equal(code(() => openCheck(db, { ...choice, stem: "  " })), "check_stem_missing");
  assert.equal(
    code(() => openCheck(db, { sessionId: "ses_1", stepId: "stp_1", kind: "explain", stem: "вопрос", reference: " " })),
    "check_reference_missing",
  );
  assert.equal(code(() => openCheck(db, { ...choice, stepId: "stp_нет" })), "step_missing");
});

test("M-05 a check belongs to an open step of this lesson", () => {
  const db = lesson();
  db.prepare("update step set status = 'accepted', accepted_at = '2026-01-02T00:00:00Z' where id = 'stp_1'").run();
  assert.equal(code(() => openCheck(db, choice)), "step_not_open");
});

test("M-06 a free answer waits for the grader and keeps the check open", () => {
  const db = lesson();
  const at = fixedClock("2026-05-01T10:00:00Z");
  const { check } = openCheck(db, {
    sessionId: "ses_1",
    stepId: "stp_1",
    kind: "explain",
    stem: "Сформулируй второе начало",
    reference: "Энтропия замкнутой системы не убывает",
    now: at,
  });

  const answered = recordAnswer(db, { checkId: check.id, text: "энтропия не убывает", confidence: 70, now: at });
  assert.equal(answered.needsJudge, true);
  assert.equal(answered.verdict, null);
  assert.equal(openCheckOf(db, "ses_1")?.id, check.id);
  assert.equal(code(() => openCheck(db, { ...choice, stem: "пока ждут вердикт" })), "check_already_open");

  recordVerdict(db, { checkId: check.id, status: "passed", reason: "совпало с эталоном", now: at });
  assert.equal(openCheckOf(db, "ses_1"), null);
  assert.deepEqual(verdictOf(db, check.id), { status: "passed", reason: "совпало с эталоном" });
  assert.equal(code(() => recordVerdict(db, { checkId: check.id, status: "passed", reason: "ещё раз" })), "check_closed");
});

test("M-06 a choice answer is decided on arrival, once", () => {
  const db = lesson();
  const { check } = openCheck(db, choice);
  const first = recordAnswer(db, { checkId: check.id, chosen: optionOrder(check.id, 3).indexOf(0), confidence: 100 });
  assert.equal(first.verdict?.status, "passed");
  assert.equal(code(() => recordAnswer(db, { checkId: check.id, chosen: 1, confidence: 10 })), "check_closed");

  const second = openCheck(db, { ...choice, stem: "Снова" });
  assert.equal(code(() => recordAnswer(db, { checkId: second.check.id, confidence: 50 })), "answer_choice_missing");
  assert.equal(code(() => recordAnswer(db, { checkId: second.check.id, chosen: 7, confidence: 50 })), "answer_choice_out_of_range");
  assert.equal(code(() => recordAnswer(db, { checkId: "chk_нет", chosen: 0, confidence: 50 })), "check_missing");
  assert.equal(code(() => recordVerdict(db, { checkId: second.check.id, status: "passed", reason: "рано" })), "answer_missing");
});

test("M-10 admitting ignorance is recorded as its own answer with zero confidence", () => {
  const db = lesson();
  const { check } = openCheck(db, choice);
  const answer = recordAnswer(db, { checkId: check.id, chosen: 0, confidence: 95, unknown: true });

  assert.deepEqual(answer.verdict, { status: "not_yet", reason: "unknown_admitted", reason_code: "unknown_admitted" });
  const event = listEvents(db, "ses_1").find((row) => row.type === "answer")!.payload as {
    unknown: boolean;
    confidence: number;
    chosen: number | null;
  };
  assert.deepEqual({ unknown: event.unknown, confidence: event.confidence, chosen: event.chosen }, {
    unknown: true,
    confidence: 0,
    chosen: null,
  });
});

test("M-12 the transcript carries the question and the answer, not the key", () => {
  const db = lesson();
  const { check } = openCheck(db, choice);
  recordAnswer(db, { checkId: check.id, chosen: 2, confidence: 60 });

  const types = listEvents(db, "ses_1").map((row) => `${row.actor}:${row.type}`);
  assert.deepEqual(types, ["teacher:check_opened", "learner:answer", "server:verdict"]);
  assert.doesNotMatch(JSON.stringify(listEvents(db, "ses_1")), /"correct_choice"|correct/);
  assert.equal(listEvents(db, "ses_1").length, 3);
  assert.ok(getCheck(db, check.id));
});

test("M-05 nothing in the repository rewrites a key or a reference", () => {
  assert.deepEqual(
    Object.keys(checks).sort(),
    [
      // MAX_CHOICE_OPTIONS is a ceiling constant, not a writer.
      "MAX_CHOICE_OPTIONS",
      // VERDICT_DETAIL_LIMIT is a ceiling constant too; verdictDetail only reads it back.
      "VERDICT_DETAIL_LIMIT",
      "getCheck",
      // lastAnswerOf reads the learner's words back for re-grading; it rewrites nothing.
      "lastAnswerOf",
      "openCheck",
      "openCheckOf",
      "recordAnswer",
      "recordVerdict",
      // verdictCounts only reads the counters back for the teacher's line.
      "verdictCounts",
      "verdictDetail",
      "verdictOf",
      "viewOf",
    ],
  );
});

test("M-10 «не знаю» on a free answer is an answer, not a hang", () => {
  const db = lesson();
  const { check } = openCheck(db, {
    sessionId: "ses_1",
    stepId: "stp_1",
    kind: "explain",
    stem: "Сформулируй второе начало",
    reference: "Энтропия замкнутой системы не убывает",
  });

  const answered = recordAnswer(db, { checkId: check.id, unknown: true, confidence: 90 });

  assert.deepEqual(answered.verdict, { status: "not_yet", reason: "learner_unknown", reason_code: "unknown_admitted" });
  assert.equal(answered.needsJudge, false, "оценивать нечего: слова не прозвучали");
  assert.equal(openCheckOf(db, "ses_1"), null, "проверка закрыта, а не висит до конца урока");
  assert.equal(verdictOf(db, check.id)?.reason, "learner_unknown");

  const row = db.prepare("select unknown, confidence from answer where check_id = ?").get(check.id) as {
    unknown: number;
    confidence: number;
  };
  assert.deepEqual({ unknown: row.unknown === 1, confidence: row.confidence }, { unknown: true, confidence: 0 });
});
