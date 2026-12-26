import test from "node:test";
import assert from "node:assert/strict";
import {
  BACKGROUND_CAPABILITIES,
  canMove,
  canRunInBackground,
  canUse,
  gradeChoice,
  normalizeMark,
  nextRating,
  shownOrder,
  type Capability,
} from "../src/method.ts";

test("tools exist for the model only when the phase grants the capability", () => {
  assert.ok(canUse("start", "aim.set"));
  assert.ok(!canUse("start", "check.ask"), "в start проверку не задать");
  assert.ok(canUse("probing", "check.grade"));
  assert.ok(!canUse("planned", "check.ask"), "план без проверок");
  assert.ok(canUse("teaching", "step.open"));
  assert.ok(!canUse("held", "graph.write"), "на удержании граф не пишется");
});

test("phase moves are explicit, jumps are refusals", () => {
  assert.ok(canMove("start", "probing"));
  assert.ok(!canMove("start", "teaching"), "без плана в обучение не прыгают");
  assert.ok(canMove("teaching", "probing"), "вернуться назад можно явным ходом");
  assert.ok(!canMove("start", "held"));
});

test("the verdict counts from the server key, the shown order is seeded but guessable by nobody", () => {
  const key = 2;
  const check = { correctIndices: [key], options: ["a", "b", "c", "d"] };
  assert.equal(gradeChoice(check, 2), "correct");
  assert.equal(gradeChoice(check, 0), "incorrect");
  assert.equal(gradeChoice(check, "unknown"), "unknown_admitted");
  assert.equal(gradeChoice(check, "pass"), "no_answer");

  const order = shownOrder("chk_alpha", 4);
  assert.deepEqual([...order].sort((a, b) => a - b), [0, 1, 2, 3], "порядок — перестановка");
  assert.deepEqual(shownOrder("chk_alpha", 4), order, "тот же id — тот же порядок");
  assert.notDeepEqual(shownOrder("chk_beta", 4), order, "другой id — другой порядок");

  const shownPosition = order.indexOf(key);
  assert.ok(shownPosition >= 0 && shownPosition < 4);
});

test("a multi question is graded as a set, not as the last click", () => {
  const check = { correctIndices: [0, 2], multi: true, options: ["a", "b", "c", "d"] };
  assert.equal(gradeChoice(check, [0, 2]), "correct");
  assert.equal(gradeChoice(check, [2, 0]), "correct", "порядок отметок не важен");
  assert.equal(gradeChoice(check, [0, 2, 2]), "correct", "двойной клик по той же букве — одна отметка");
  assert.equal(gradeChoice(check, [0]), "incorrect", "один из двух верных — не ответ");
  assert.equal(gradeChoice(check, [0, 2, 3]), "incorrect", "захваченный дистрактор стоит зачёта");
  assert.equal(gradeChoice(check, []), "incorrect", "пусто при верных вариантах — не ответ");
});

test("the trap where none of the options is right pays off only for an empty mark", () => {
  const check = { correctIndices: [], multi: true, options: ["a", "b", "c"] };
  assert.equal(gradeChoice(check, []), "correct");
  assert.equal(gradeChoice(check, [1]), "incorrect");
  assert.equal(gradeChoice(check, "unknown"), "unknown_admitted", "честное «не знаю» — не провал ловушки");
});

test("marks are normalized: fractions and repeats cannot hide a position", () => {
  assert.deepEqual(normalizeMark([2, 2, 0]), [0, 2]);
  assert.deepEqual(normalizeMark([1.5, 1, 3]), [1, 3]);
  assert.deepEqual(normalizeMark(2), [2]);
});

test("rating follows verdicts, honest ignorance is its own grade", () => {
  assert.equal(nextRating(2, "correct"), 3);
  assert.equal(nextRating(5, "correct"), 5);
  assert.equal(nextRating(2, "incorrect"), 0);
  assert.equal(nextRating(2, "unknown_admitted"), 1);
  assert.equal(nextRating(2, "no_answer"), 2);
});

test("an evaluator verdict is strict JSON or nothing", async () => {
  const { parseEvaluatorVerdict } = await import("../src/index.ts");
  assert.deepEqual(parseEvaluatorVerdict('{"ok": true, "why": "пункты покрыты"}'), {
    verdict: "correct",
    why: "пункты покрыты",
  });
  assert.equal(parseEvaluatorVerdict('{"ok": false, "why": "нет второго пункта"}')?.verdict, "incorrect");
  assert.equal(parseEvaluatorVerdict("по-моему, хорошо"), undefined);
  assert.equal(parseEvaluatorVerdict('{"ok": "да"}'), undefined);
  assert.equal(parseEvaluatorVerdict('{"ok": true}'), undefined);
});

test("background work has read and speech rights, and nothing of the method", () => {
  assert.deepEqual(
    [...BACKGROUND_CAPABILITIES].sort(),
    ["graph.read", "lesson.read", "say"],
    "расширение списка — правка контракта (docs/architecture.md), а не фича",
  );
  const forbidden: Capability[] = [
    "aim.set",
    "phase.move",
    "check.ask",
    "check.grade",
    "card.create",
    "plan.write",
    "step.open",
    "graph.write",
    "plugin",
  ];
  for (const cap of forbidden) {
    assert.equal(canRunInBackground(cap), false, `${cap} не входит в права фоновой работы`);
  }
  assert.equal(canRunInBackground("say"), true, "результат работы человек видит только через ленту");
});
