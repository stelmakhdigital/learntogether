import test from "node:test";
import assert from "node:assert/strict";
import { capField, MODEL_FIELD_LIMITS, newId } from "../src/index.ts";

test("an id names its kind and does not repeat", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 1000; i += 1) {
    const id = newId("ses");
    assert.match(id, /^ses_[0-9a-z]{24}$/);
    seen.add(id);
  }
  assert.equal(seen.size, 1000);
});

test("a capped field keeps its head and shows the cut", () => {
  const long = "д".repeat(MODEL_FIELD_LIMITS.stem + 100);
  const cut = capField(long, MODEL_FIELD_LIMITS.stem);
  assert.equal(cut.length, MODEL_FIELD_LIMITS.stem + 1);
  assert.ok(cut.endsWith("…"), "срез обозначен знаком, а не молча проглочен");
  assert.equal(capField("коротко", MODEL_FIELD_LIMITS.stem), "коротко");
});

test("say has its own ceiling: a lesson paragraph must not die mid-word at 1500", () => {
  // реплики учителя резались полем reference (1500) — объяснение обрывалось
  // на середине предложения; у высказывания своя планка длины абзаца
  assert.equal(MODEL_FIELD_LIMITS.say, 4000);
});

test("cost names itself or stays a dash: no price, no number", async () => {
  const { costFor } = await import("../src/index.ts");
  assert.equal(costFor({ input: 1000, output: 500 }, 0, 0), null);
  const cost = costFor({ input: 1_000_000, output: 500_000 }, 2, 4);
  assert.deepEqual(cost, { in: 2, out: 2 });
  const tiny = costFor({ input: 3, output: 7 }, 0.5, 1);
  assert.ok(tiny !== null && tiny.in > 0 && tiny.in < 1e-5 + 1e-9);
});
