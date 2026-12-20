import test from "node:test";
import assert from "node:assert/strict";
import { appearanceCss, DEFAULT_APPEARANCE, parseAppearance } from "../src/lib/appearance.ts";

test("the look editor keeps only whitelisted tokens and plain hex colors", () => {
  assert.deepEqual(parseAppearance(null), DEFAULT_APPEARANCE);
  const junk = parseAppearance({
    scale: 999,
    text: -40,
    compact: "yes",
    overrides: {
      "--bg": "#101010",
      "--steal": "#000000",
      "--ink": "url(evil)",
      "--accent": "#ff0000",
    },
  });
  assert.equal(junk.scale, 200, "масштаб прижимается к границе, а не улетает");
  assert.equal(junk.text, 90, "текст — тоже");
  // сохранённый вид прошлых сборок без нового поля живёт дальше как есть
  assert.equal(parseAppearance({ scale: 110 }).text, 100);
  assert.equal(junk.compact, false);
  assert.deepEqual(junk.overrides, { "--bg": "#101010", "--accent": "#ff0000" }, "чужие токены и мусор в значениях — в корзину");
});

test("the produced stylesheet says exactly the truth it was given", () => {
  assert.equal(appearanceCss(DEFAULT_APPEARANCE), "");
  const css = appearanceCss({ scale: 110, text: 125, compact: false, overrides: { "--ok": "#00ff00" } });
  // 125% текстовой шкалы — это токены шрифта, посчитанные от базовых у них
  assert.equal(
    css,
    "html{--zoom:1.1;zoom:110%}:root{--fs-nano:11px;--fs-micro:13px;--fs-cap:14px;--fs-control:15px;--fs-row:16px;--fs-body:18px;--fs-prose:19px;--fs-lead:20px}:root{--ok:#00ff00}",
  );
  assert.equal(appearanceCss({ ...DEFAULT_APPEARANCE, text: 100, scale: 100 }), "");
});
