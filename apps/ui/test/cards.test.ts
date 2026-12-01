import test from "node:test";
import assert from "node:assert/strict";
import { pickCue } from "../src/lib/cards.ts";

test("wordings rotate by the round count, no variants — always the cue", () => {
  assert.equal(pickCue("Что такое энтропия?", [], 0), "Что такое энтропия?");
  assert.equal(pickCue("Что такое энтропия?", ["Мера чего?", "Что растёт в закрытой системе?"], 0), "Что такое энтропия?");
  assert.equal(pickCue("Что такое энтропия?", ["Мера чего?"], 1), "Мера чего?");
  assert.equal(pickCue("Что такое энтропия?", ["Мера чего?"], 2), "Что такое энтропия?");
});
