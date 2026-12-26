import test from "node:test";
import assert from "node:assert/strict";
import {
  allMarks,
  answerGate,
  isMark,
  markNone,
  pickOption,
  toggleOption,
} from "../src/lib/answer.ts";

/* Ловушки ряда ответа: «ни одного варианта», «два варианта», «вариант вне
   списка», «ход идёт», «отправлено ненароком». Кнопка, которая жмётся в
   половине из них, стоит человеку минуты на «почему интерфейс не отвечает». */

const choice = {
  kind: "choice" as const,
  picks: [] as number[],
  none: false,
  words: "",
  status: "open" as const,
  busy: false,
  options: 4,
};

const multi = { ...choice, multi: true };

test("nothing picked: the answer bar has nothing to send", () => {
  assert.equal(answerGate(choice).ready, false, "пустой выбор не отправляется");
  assert.equal(answerGate(choice).locked, false, "а сам вопрос открыт и ждёт");
});

test("one pick makes the button live, the next replaces it", () => {
  assert.equal(answerGate({ ...choice, picks: [0] }).ready, true);
  const first = pickOption(2, 4);
  assert.deepEqual(first, [2]);
  assert.deepEqual(pickOption(0, 4), [0], "второй выбор — новый индекс, а не второй");
  assert.equal(answerGate({ ...choice, picks: first }).ready, true);
});

test("a pick outside the shown list is not a pick", () => {
  assert.deepEqual(pickOption(4, 4), [], "индекс за краем отбрасывается");
  assert.deepEqual(pickOption(-1, 4), []);
  assert.deepEqual(pickOption(1.5, 4), [], "половинка индекса — не позиция");
  assert.equal(isMark(4, 4), false);
  assert.equal(answerGate({ ...choice, picks: [7] }).ready, false, "и не отправляется");
});

test("«отметь все верные» accepts a set, in any order it was clicked", () => {
  let picks: number[] = [];
  for (const next of [2, 0]) {
    const step = toggleOption(next, 4, picks);
    assert.ok(step);
    picks = step.picks;
  }
  assert.deepEqual(picks, [0, 2], "отметки складываются и всегда отсортированы");
  assert.equal(answerGate({ ...multi, picks }).ready, true);
  const step = toggleOption(0, 4, picks);
  assert.ok(step);
  assert.deepEqual(step.picks, [2], "повторный клик снимает отметку");
  assert.equal(answerGate({ ...multi, picks: step.picks }).ready, true);
});

test("«верных нет» — отметка, а не пустота", () => {
  /* Пустой ряд кнопкой не отправляется: иначе Enter с пустой строкой или
     случайный клик по «Ответить» зачли бы провал там, где человек ничего не
     выбирал. Ловушка открывается своим рядом. */
  assert.equal(answerGate(multi).ready, false, "пусто — не ответ");
  assert.equal(answerGate({ ...multi, none: true }).ready, true, "ряд «верных нет» живёт");
  const step = markNone();
  assert.deepEqual(step.picks, [], "он очищает отмеченное: ответ либо набор, либо пуст");
});

test("a mark outside the list poisons the whole set", () => {
  assert.equal(allMarks([0, 2], 4), true);
  assert.equal(allMarks([0, 9], 4), false, "сервер отклонил бы весь ответ");
  assert.equal(allMarks([], 4), true, "пустое множество формально в границах");
  assert.equal(answerGate({ ...multi, picks: [0, 9] }).ready, false);
});

test("mid-turn: marking stays possible, sending waits", () => {
  const gate = answerGate({ ...choice, picks: [1], busy: true });
  assert.equal(gate.locked, false, "варианты не залочены ходом учителя");
  assert.equal(gate.waiting, true, "отправка ждёт");
  assert.equal(gate.ready, false, "и не отправляется");
});

test("a closed question answers to nothing", () => {
  for (const status of ["graded", "history"] as const) {
    const gate = answerGate({ ...choice, picks: [1], status });
    assert.equal(gate.locked, true, status);
    assert.equal(gate.waiting, true, status);
    assert.equal(gate.ready, false, status);
  }
});

test("a free answer needs words, not spaces", () => {
  const free = {
    kind: "free" as const,
    picks: [] as number[],
    none: false,
    words: "   ",
    status: "open" as const,
    busy: false,
    options: 0,
  };
  assert.equal(answerGate(free).ready, false, "пробел — не ответ");
  assert.equal(answerGate({ ...free, words: " указатель " }).ready, true);
  assert.equal(answerGate({ ...free, words: "текст", busy: true }).ready, false);
  assert.equal(answerGate({ ...free, picks: [0] }).ready, false, "отметка свободной проверки не спасает");
});
