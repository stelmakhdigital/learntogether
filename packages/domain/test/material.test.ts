import test from "node:test";
import assert from "node:assert/strict";
import { EXCERPT_MAX, FRAGMENT_CAP, FRAGMENT_MAX, splitMaterial } from "../src/material.ts";

test("the same bytes produce the same fragments, tomorrow too", () => {
  const text = "# Введение\n\nО entropy. ".repeat(200) + "\n\n# Законы\n\nТермодинамика. ".repeat(200);
  const first = splitMaterial(text);
  const second = splitMaterial(text);
  assert.deepEqual(first, second, "разбиение детерминированно: id фрагмента обязаны пережить перезапуск (M-15)");
  assert.ok(first.fragments.length > 1, "длинный документ режется, а не становится одним фрагментом");
  assert.deepEqual(
    first.fragments.map((f) => f.idx),
    first.fragments.map((_, i) => i + 1),
    "номера плотные и начинаются с 1",
  );
});

test("a fragment never grows past the cap, and a single long block is cut, not dropped", () => {
  const long = "Предложение, которое не кончается. ".repeat(600);
  const { fragments } = splitMaterial(long);
  assert.ok(fragments.length > 1);
  assert.ok(fragments.every((f) => f.chars <= FRAGMENT_MAX), "потолок фрагмента держится и на одном блоке");
  assert.ok(fragments.reduce((sum, f) => sum + f.chars, 0) > long.length * 0.9, "текст не теряется при резке");
});

test("the cap stops the split and says so", () => {
  const many = Array.from({ length: FRAGMENT_CAP + 40 }, (_, i) => `Кусок ${i}. ${"слова ".repeat(300)}`).join("\n\n");
  const { fragments, capped } = splitMaterial(many);
  assert.equal(fragments.length, FRAGMENT_CAP);
  assert.equal(capped, true, "хвост за пределами бюджета назван, а не притворяется покрытием");
});

test("a heading names its fragment, an excerpt is short and flat", () => {
  const { fragments } = splitMaterial("## Термодинамика\n\nПервый   абзац\nв две строки.\n\nВторой абзац.");
  assert.equal(fragments.length, 1, "короткие куски под одним заголовком едут одним фрагментом");
  assert.equal(fragments[0]?.heading, "Термодинамика", "заголовок называет фрагмент — человек читает его, а не смещения");
  assert.equal(fragments[0]?.excerpt, "Первый абзац в две строки. Второй абзац.", "excerpt плоский: переносы и лишние пробелы сжатые");
  const huge = splitMaterial("А".repeat(1000));
  assert.ok((huge.fragments[0]?.excerpt.length ?? 0) <= EXCERPT_MAX, "excerpt под потолком");
});
