import test from "node:test";
import assert from "node:assert/strict";
import { inlineTree, segmentText, type InlineNode } from "../src/lib/math.ts";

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

test("teacher's bold and italics become marks, never asterisks", () => {
  const shape = (list: readonly InlineNode[]): string =>
    list
      .map((node) =>
        node.kind === "part"
          ? `${node.part.kind}:${node.part.value}`
          : node.kind === "plain"
            ? node.text
            : `${node.kind}(${shape(node.nodes)})`,
      )
      .join("|");
  const read = (text: string): string => shape(inlineTree(segmentText(text)));
  assert.equal(read("найди **производную**: это *правило цепи*"), "найди |strong(производную)|: это |em(правило цепи)");
  assert.equal(read("без разметки"), "без разметки");
  // Жирное, держащее формулу или имя: marks stand on both sides of the atom, and
  // splitting every text run on its own left «**» printed on screen.
  assert.equal(read("даёт **формулу $x^2$** верно"), "даёт |strong(формулу |math:x^2)| верно");
  assert.equal(read("**даёт `T`** потом"), "strong(даёт |code:T)| потом");
  // A mark that never met its pair is a typo: it stays as typed, and no closing
  // pair is invented for it — the screen shows what the teacher actually said.
  assert.equal(read("незакрытый **жирный"), "незакрытый |**|жирный");
  assert.equal(read("пусто **** и"), "пусто |****| и");
  // A line break ends a run: bold does not eat the next paragraph.
  assert.equal(read("**первый\nвторой**"), "**|первый\nвторой|**");
});

