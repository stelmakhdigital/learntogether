import test from "node:test";
import assert from "node:assert/strict";
import { parseInline, parseMarkdown, parseMath, previewText } from "../src/markdown.ts";

test("headings, lists, quote and paragraphs become blocks, not markup text", () => {
  const blocks = parseMarkdown(
    ["# Заголовок", "", "абзац один", "продолжение абзаца", "", "- пункт", "- ещё пункт", "1. раз", "2. два", "> цитата"].join("\n"),
  );
  assert.deepEqual(
    blocks.map((b) => b.t),
    ["h", "p", "ul", "ol", "quote"],
  );
});

test("nothing from the source becomes HTML: a tag is the author's characters", () => {
  const blocks = parseMarkdown("<b>жирный</b> и <img src=x onerror=1>");
  const json = JSON.stringify(blocks);
  assert.ok(json.includes("<b>жирный</b>"), "тег уехал наружу текстом");
  assert.equal(json.includes('"html"'), false, "в AST нет типа для HTML");
  // Единственные узлы — перечисленные; ни один не несёт размеченный HTML.
  for (const block of blocks) {
    assert.ok(["p"].includes(block.t));
  }
});

test("bold, italic and inline code become runs; a lone marker stays", () => {
  assert.deepEqual(parseInline("**важно** и *акцент* и `код`"), [
    { t: "strong", s: "важно" },
    { t: "text", s: " и " },
    { t: "em", s: "акцент" },
    { t: "text", s: " и " },
    { t: "code", s: "код" },
  ]);
  assert.deepEqual(parseInline("звёздочка * одна остаётся"), [{ t: "text", s: "звёздочка * одна остаётся" }]);
  assert.deepEqual(parseInline("итог **готов**"), [
    { t: "text", s: "итог " },
    { t: "strong", s: "готов" },
  ]);
});

test("a six-column table keeps its grid; the divider row is not a row", () => {
  const blocks = parseMarkdown("| а | б | в | г | д | е |\n|---|---|---|---|---|---|\n| 1 | 2 | 3 | 4 | 5 | 6 |");
  assert.equal(blocks.length, 1);
  const table = blocks[0] as { t: "table"; head: unknown[]; rows: { length: number }[] };
  assert.equal(table.head.length, 6);
  assert.equal(table.rows.length, 1);
  assert.equal(table.rows[0]!.length, 6);
});

test("a fenced code block keeps its lines whole", () => {
  const blocks = parseMarkdown("```python\nx = 1\ny = 2\n```");
  assert.deepEqual(blocks, [{ t: "code", lines: ["x = 1", "y = 2"] }]);
});

test("identifiers and money are not markup", () => {
  assert.deepEqual(parseInline("Сравни check_ask и step_open"), [
    { t: "text", s: "Сравни check_ask и step_open" },
  ]);
  assert.deepEqual(parseInline("цена $5 и $10"), [{ t: "text", s: "цена $5 и $10" }]);
  // Tight span and a signal still open math.
  assert.deepEqual(parseInline("$x$"), [
    { t: "math", atoms: [{ t: "txt", s: "x" }] },
  ]);
  assert.deepEqual(parseInline("a_1"), [{ t: "text", s: "a_1" }]);
});

test("math: sub, sup, frac and known glyphs compose", () => {
  const word = (s: string) => ({ t: "txt", s });
  assert.deepEqual(parseMath("x_1 + y^{12}"), [
    word("x"),
    { t: "sub", atoms: [word("1")] },
    word(" + y"),
    { t: "sup", atoms: [word("12")] },
  ]);
  assert.deepEqual(parseMath("\\frac{dS}{dt}"), [{ t: "frac", num: [word("dS")], den: [word("dt")] }]);
  assert.deepEqual(parseMath("e^{\\infty}"), [word("e"), { t: "sup", atoms: [word("∞")] }]);
  assert.equal(parseMath("e^{\\warp}"), null);
  assert.deepEqual(parseMath("\\Delta S \\geq 0"), [{ t: "txt", s: "Δ S ≥ 0" }]);
  // The classic aliases are what models actually write: «$dS \ge 0$» must not refuse.
  assert.deepEqual(parseMath("dS \\ge 0"), [{ t: "txt", s: "dS ≥ 0" }]);
  assert.deepEqual(parseMath("dS \\le 0"), [{ t: "txt", s: "dS ≤ 0" }]);
});

test("math refusal: the author's source stays readable, never a square", () => {
  assert.equal(parseMath("\\relativity{x}"), null);
  assert.equal(parseMath("\\frac{dS}"), null);
  assert.equal(parseMath("x_{12"), null);
  const inline = parseInline("энтропия $\\frac{dS}{dt} \\warp$ растёт");
  assert.deepEqual(inline[1], { t: "mathfail", s: "\\frac{dS}{dt} \\warp" });
  assert.deepEqual(inline[2], { t: "text", s: " растёт" });
});

test("a block formula that composes and one that does not", () => {
  const ok = parseMarkdown("$$\\int_0^\\infty \\frac{dS}{dt} dt \\geq 0$$");
  assert.equal(ok[0]!.t, "mathblock");
  const bad = parseMarkdown("$$\\schrödinger{x}$$");
  assert.deepEqual(bad[0], { t: "mathblockfail", s: "\\schrödinger{x}" });
});

test("the fold preview carries words, never literal stars or dollars", () => {
  const preview = previewText("**Кипятильник.** Формула $\\frac{dS}{dt}$ и `код` тут.\n\n| а | б |\n|---|---|\n| 1 | 2 |");
  assert.ok(!preview.includes("**"), `в предпросмотре остались звёздочки: ${preview}`);
  assert.ok(!preview.includes("$"), `в предпросмотре остались доллары: ${preview}`);
  assert.ok(preview.includes("Кипятильник"), preview);
  assert.ok(preview.includes("dS/dt"), preview);
});
