import test from "node:test";
import assert from "node:assert/strict";
import { segmentText, splitEmph } from "../src/lib/math.ts";

test("formulas split out of teacher speech, plain text stays plain", () => {
  assert.deepEqual(segmentText("просто текст"), [{ kind: "text", value: "просто текст" }]);
  assert.deepEqual(segmentText("энергия $E=mc^2$ всем"), [
    { kind: "text", value: "энергия " },
    { kind: "math", value: "E=mc^2" },
    { kind: "text", value: " всем" },
  ]);
  assert.deepEqual(segmentText("$$\\int_0^1 x\\,dx$$"), [{ kind: "math-block", value: "\\int_0^1 x\\,dx" }]);
  assert.deepEqual(segmentText("$a$ и $b$"), [
    { kind: "math", value: "a" },
    { kind: "text", value: " и " },
    { kind: "math", value: "b" },
  ]);
  // A lone dollar is text, not a swallowed sentence.
  assert.deepEqual(segmentText("цена $5 и $6"), [
    { kind: "text", value: "цена $5 и $6" },
  ]);
});

test("code is quoted as code: inline ticks and fenced blocks keep their lines", () => {
  assert.deepEqual(segmentText("запись `res, err := f(x)` важна"), [
    { kind: "text", value: "запись " },
    { kind: "code", value: "res, err := f(x)" },
    { kind: "text", value: " важна" },
  ]);
  assert.deepEqual(segmentText("код:\n```go\nfunc f() {\n  x := 1\n}\n```\nвопрос"), [
    { kind: "text", value: "код:" },
    { kind: "code-block", value: "func f() {\n  x := 1\n}", lang: "go" },
    { kind: "text", value: "вопрос" },
  ]);
  // блок без языка — тот же блок, просто без подписи языка
  assert.deepEqual(segmentText("```\n1 + 1\n```"), [{ kind: "code-block", value: "1 + 1" }]);
});

test("code beats math, and an unclosed fence is not swallowed", () => {
  // внутри костей это имя переменной, а не формула
  assert.deepEqual(segmentText("назовём `$x$`"), [
    { kind: "text", value: "назовём " },
    { kind: "code", value: "$x$" },
  ]);
  // незакрытый забор — текст до конца, а не съеденный абзац
  assert.deepEqual(segmentText("вот ```go код дальше"), [{ kind: "text", value: "вот ```go код дальше" }]);
  // одиночная кость тоже остаётся как напечатана
  assert.deepEqual(segmentText("1`2"), [{ kind: "text", value: "1`2" }]);
});

test("teacher's bold and italics split into marks, never into asterisks", () => {
  const pieces = splitEmph("найди **производную**: это *правило цепи*");
  assert.deepEqual(
    pieces.map((piece) => [piece.mark, piece.text]),
    [
      ["plain", "найди "],
      ["strong", "производную"],
      ["plain", ": это "],
      ["em", "правило цепи"],
    ],
  );
  assert.deepEqual(splitEmph("без разметки"), [{ mark: "plain", text: "без разметки" }]);
});
