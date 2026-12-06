import test from "node:test";
import assert from "node:assert/strict";
import {
  createCheck,
  ensureLesson,
  freshSession,
  gradeCheck,
  gradeFreeCheck,
  openCheckOf,
  setAim,
  setPhase,
  migrate,
  openDb,
} from "../src/index.ts";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

function migrated() {
  const dir = mkdtempSync(join(tmpdir(), "lth-lesson-"));
  const migrations = join(dir, "migrations");
  mkdirSync(migrations);
  for (const name of readdirSync(MIGRATIONS)) copyFileSync(join(MIGRATIONS, name), join(migrations, name));
  const db = openDb(join(dir, "app.db"));
  migrate(db, migrations, join(dir, "app.db"));
  const { id } = freshSession(db, "тест");
  return { db, sessionId: id };
}

test("the lesson starts in `start` and refuses illegal phase jumps", () => {
  const { db, sessionId } = migrated();
  assert.equal(ensureLesson(db, sessionId).phase, "start");
  assert.throws(() => setPhase(db, sessionId, "teaching"), /запрещён методом/);
  setPhase(db, sessionId, "probing");
  setPhase(db, sessionId, "planned");
  setPhase(db, sessionId, "teaching");
  assert.equal(setPhase(db, sessionId, "teaching").phase, "teaching", "тот же статус — не ход");
});

test("an aim without a readiness criterion is not accepted (M-07)", () => {
  const { db, sessionId } = migrated();
  ensureLesson(db, sessionId);
  assert.throws(() => setAim(db, sessionId, "разобраться", "   "), /критерия готовности/);
  const lesson = setAim(db, sessionId, "  разобрать энтропию  ", "объясню студенту без конспекта");
  assert.equal(lesson.aim, "разобрать энтропию");
  assert.equal(lesson.ready_when, "объясню студенту без конспекта");
});

test("the check key never leaves the repository, the verdict counts on the server (M-02, M-03)", () => {
  const { db, sessionId } = migrated();
  ensureLesson(db, sessionId);
  const created = createCheck(db, {
    sessionId,
    prompt: "Что растёт в замкнутой системе?",
    options: ["энтропия", "порядок", "энергия"],
    correctIndex: 0,
    reference: "энтропия растёт",
  });
  assert.equal("correctIndex" in created, false, "создатель не получает ключ обратно видом");
  assert.equal(created.reference, "энтропия растёт", "эталон переживает запись");
  const open = openCheckOf(db, sessionId);
  assert.equal(open?.correctIndex, 0, "серверный оценщик ключ видит");

  const graded = gradeCheck(db, created.id, 1);
  assert.equal(graded.verdict, "incorrect");
  assert.throws(() => gradeCheck(db, created.id, 0), /уже оценена/);
  assert.equal(openCheckOf(db, sessionId), undefined, "оценённая проверка больше не открыта");
});

test("honest ignorance and silence are their own verdicts (M-05)", () => {
  const { db, sessionId } = migrated();
  ensureLesson(db, sessionId);
  const a = createCheck(db, { sessionId, prompt: "p", options: ["a", "b"], correctIndex: 1, reference: "эталон" });
  assert.equal(gradeCheck(db, a.id, "unknown").verdict, "unknown_admitted");
  const b = createCheck(db, { sessionId, prompt: "p", options: ["a", "b"], correctIndex: 1, reference: "эталон" });
  assert.equal(gradeCheck(db, b.id, "pass").verdict, "no_answer");
});

test("free checks keep points as the key and only the evaluator grades them", () => {
  const { db } = migrated();
  const { id: session } = freshSession(db, "свободная проверка");
  ensureLesson(db, session);
  const check = createCheck(db, { sessionId: session, prompt: "объясни энтропию", kind: "free", points: ["мера", "микросостояния"], reference: "эталон" });
  assert.deepEqual(check.options, ["мера", "микросостояния"]);
  assert.throws(() => createCheck(db, { sessionId: session, prompt: "пусто", kind: "free", points: ["  "], reference: "эталон" }));
  assert.throws(() => gradeCheck(db, check.id, 0), /оценщик/);
  const graded = gradeFreeCheck(db, check.id, "correct");
  assert.equal(graded.verdict, "correct");
  assert.throws(() => gradeFreeCheck(db, check.id, "incorrect"), /уже оценена/);
});

test("the open check is the newest question the learner was shown", () => {
  // Экран включает ответ на последний вопрос (apps/ui/src/lib/feed.ts). Если
  // репозиторий считает открытым старейший, второй вопрос неотвечаем: сервер
  // отказывает «эта проверка не открыта» карточке, которую сам же нарисовал.
  const { db, sessionId } = migrated();
  ensureLesson(db, sessionId);
  const first = createCheck(db, { sessionId, prompt: "первый вопрос", options: ["а", "б"], correctIndex: 0, reference: "эталон" });
  const second = createCheck(db, { sessionId, prompt: "второй вопрос", options: ["а", "б"], correctIndex: 1, reference: "эталон" });
  const open = openCheckOf(db, sessionId);
  assert.equal(open?.id, second.id, "открыт последний по времени вопрос");
  assert.equal(open?.correctIndex, 1, "и ключ именно к нему");
  assert.equal(gradeCheck(db, second.id, 1).verdict, "correct", "отвечается то, что на экране");
  assert.equal(openCheckOf(db, sessionId)?.id, first.id, "старый вопрос остаётся открытым, а не испаряется");
  void first;
});
