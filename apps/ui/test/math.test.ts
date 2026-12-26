import test from "node:test";
import assert from "node:assert/strict";
import { inlineTree, layoutLines, segmentText, type InlineNode } from "../src/lib/math.ts";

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


/* Lists: the eye needs a column, not a heap. Both ways the teacher writes them
   are lines — on real breaks and on markers squeezed into one line. */
const shape = (text: string): string =>
  layoutLines(segmentText(text))
    .map((line) => {
      const body =
        line.kind === "block"
          ? line.part.kind === "code-block"
            ? `{${line.part.value}}`
            : `{${line.part.kind}}`
          : line.parts
              .map((part) =>
                part.kind === "text" ? part.value : part.kind === "code" ? `\`${part.value}\`` : `$${part.value}$`,
              )
              .join("");
      return line.kind === "item" ? `[${line.mark}] ${body}` : `${line.kind}:${body}`;
    })
    .join(" ⏎ ");

test("a list on separate lines becomes items, markers kept as said", () => {
  assert.equal(shape("- раз\n- два"), "[разметка] раз ⏎ [разметка] два".replace(/разметка/g, "-"));
  assert.equal(shape("1. Раз\n2) Два"), "[1.] Раз ⏎ [2)] Два");
  assert.equal(shape("Список с кодом:\n- `c.n++` правит копию"), "para:Список с кодом: ⏎ [-] `c.n++` правит копию");
  // a marker is a marker only outside a word: bold and italics stay markup
  assert.equal(shape("**Жирный** текст"), "para:**Жирный** текст");
});

test("markers crammed into one line split it — that is how the heap happens", () => {
  // the real lesson turn: dash items after a colon, code right behind the mark
  assert.equal(
    shape("Для ресивера:- `func (c Counter)` → копия - `func (c *Counter)` → адрес"),
    "para:Для ресивера: ⏎ [-] `func (c Counter)` → копия ⏎ [-] `func (c *Counter)` → адрес",
  );
  // and numbered ones
  assert.equal(
    shape("Ещё детали, которые путают: 1. Магия с `*T` 2. У value-ресивера"),
    "para:Ещё детали, которые путают: ⏎ [1.] Магия с `*T` ⏎ [2.] У value-ресивера",
  );
});

test("one marker in a sentence is not a list", () => {
  // subtraction, a reference to a point, and a dash with a lowercase word after
  assert.equal(shape("5 - 3 = 2, а 7 - 4 = 3"), "para:5 - 3 = 2, а 7 - 4 = 3");
  assert.equal(shape("Смотри п. 1. ниже"), "para:Смотри п. 1. ниже");
  assert.equal(shape("Цена 5 . 5 рублей"), "para:Цена 5 . 5 рублей");
  // code blocks and formulas keep their own lines around the list
  assert.equal(
    shape("Код:\n```go\nx := 1\n```\n- раз\n- два"),
    "para:Код: ⏎ block:{x := 1} ⏎ [-] раз ⏎ [-] два",
  );
});

test("оборванный забор читается кодом, а не палками в тексте", () => {
  const parts = segmentText("Текст.\n\n```mermaid\nflowchart TD\n  A[\"x\"] --> B[\"y\"]\n");
  assert.deepEqual(
    parts.map((p) => p.kind),
    ["text", "code-block"],
    "остаток — один блок кода, а не три абзаца прозы",
  );
  const block = parts.find((p) => p.kind === "code-block");
  assert.ok(block !== undefined && block.kind === "code-block", "блок кода найден");
  assert.equal(block.lang, "mermaid", "язык забора сохранён");
  assert.ok(!parts.some((p) => p.value.includes("```")), "трёхкратных палок в тексте не остаётся");
});

test("одиночная палка в строке остаётся как напечатана", () => {
  const parts = segmentText("5 ` 3 = 2");
  assert.deepEqual(
    parts.map((p) => p.kind),
    ["text"],
    "случайная палка не притворяется кодом",
  );
});

/* Parenthesized enumeration — «(1) … (2) … (3) …» — is how a check prompt and a
   reference answer squeeze a list into one line. The words behind the marks are
   ordinary lowercase, so the split rides on the counting rule alone. */
test("enumeration with (1) (2) (3) becomes a list even behind lowercase words", () => {
  assert.equal(
    shape("Три строки: (1) случай, где `*T` нужен; (2) случай, где `T`; (3) случай, где не стоит"),
    "para:Три строки: ⏎ [(1)] случай, где `*T` нужен; ⏎ [(2)] случай, где `T`; ⏎ [(3)] случай, где не стоит",
  );
  // marks that open a line need no rescue at all
  assert.equal(shape("(1) раз\n(2) два"), "[(1)] раз ⏎ [(2)] два");
  // the reference answer of a real lesson: three cases, three criteria
  assert.equal(
    shape("Ожидаются три случая: (1) `Start` — мутация; (2) `Validate` — чтение; (3) `Render` — лишний указатель."),
    "para:Ожидаются три случая: ⏎ [(1)] `Start` — мутация; ⏎ [(2)] `Validate` — чтение; ⏎ [(3)] `Render` — лишний указатель.",
  );
});

test("a numbering that counts nothing stays prose", () => {
  // a number cut in half by a period: a digit behind the mark is never an item
  assert.equal(shape("Обновлено 12. 03 и 13. 04 в реестре"), "para:Обновлено 12. 03 и 13. 04 в реестре");
  // a gap in the count is not a numbering
  assert.equal(shape("Опции (1) первая и (3) третья"), "para:Опции (1) первая и (3) третья");
  // a pair of cross-references does not open with (1), so it is not a list
  assert.equal(
    shape("См. в формуле (2) и далее (3) того же раздела"),
    "para:См. в формуле (2) и далее (3) того же раздела",
  );
  // years are out of the marker shape entirely
  assert.equal(shape("Это было в (1991) году, а не в (1992)"), "para:Это было в (1991) году, а не в (1992)");
});
