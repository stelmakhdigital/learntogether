import test from "node:test";
import assert from "node:assert/strict";
import { resolveLook, resolveTheme, LOCK_LOOK } from "../src/lib/look.ts";

/* Адрес не имеет права уводить окно с продукта, пока визуал зафиксирован.
   Ссылка ?look=modern, сохранённая в закладках, отдавала человеку другой
   слой CSS — и все правки полосы ответа проходили мимо его экрана. */

test("a locked look ignores the address and the stored choice", () => {
  assert.equal(resolveLook("modern", "ref").look, LOCK_LOOK);
  assert.equal(resolveLook(null, "modern").look, LOCK_LOOK);
});

test("a lying address gets cleaned, a clean one is left alone", () => {
  assert.equal(resolveLook("modern", null).clearParam, true);
  assert.equal(resolveLook(null, "v2").clearParam, false);
});

test("the palette follows the same lock", () => {
  assert.equal(resolveTheme("sepia", "light-paper").look, "dark-ink");
  assert.equal(resolveTheme("sepia", null).clearParam, true);
  assert.equal(resolveTheme(null, null).clearParam, false);
});
