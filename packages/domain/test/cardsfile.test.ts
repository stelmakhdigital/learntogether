import test from "node:test";
import assert from "node:assert/strict";
import { parseCardPairs } from "../src/cardsfile.ts";

test("separators: tab wins, dash and comma are understood, garbage is counted", () => {
  const { pairs, skipped } = parseCardPairs(
    "энтропия — мера микросостояний\nвектор\tвеличина со направлением\nлинейка, прибор для длины\nбез разделителя\nодна часть=\n",
  );
  assert.deepEqual(pairs.map((p) => p.cue), ["энтропия", "вектор", "линейка"]);
  assert.equal(pairs[0]!.answer, "мера микросостояний");
  assert.equal(pairs[2]!.answer, "прибор для длины");
  assert.equal(skipped, 2, "строка без двух частей не карточка, но и не молчание");
});

test("the file is capped: five hundred cards is a deck, the rest can wait", () => {
  const text = Array.from({ length: 600 }, (_, i) => `вопрос ${i}\tответ ${i}`).join("\n");
  const { pairs } = parseCardPairs(text);
  assert.equal(pairs.length, 500);
});
