import test from "node:test";
import assert from "node:assert/strict";
import { parseThemePreset, parseThemePresetList, presetCss } from "../src/themes.ts";

test("a preset names itself and overrides known tokens only", () => {
  const good = parseThemePreset({ name: "nord", tokens: { "--bg": "#2e3440", "--ink": "#eceff4" } });
  assert.ok(good !== null && good.tokens["--bg"] === "#2e3440");
  assert.equal(parseThemePreset({ name: "nord", tokens: { "--bg; body::after": "url(evil)" } }), null);
  assert.equal(parseThemePreset({ name: "нord", tokens: { "--bg": "#000" } }), null, "имя — в безопасное место");
  assert.equal(parseThemePreset({ name: "nord", tokens: {} }), null, "пустой пресет — не пресет");
  assert.equal(parseThemePreset({ name: "nord", tokens: { "--unknown-token": "#000" } }), null);
});

test("a list of presets is all-or-nothing, css is scoped to its theme", () => {
  const list = parseThemePresetList([{ name: "a", tokens: { "--bg": "#111111" } }]);
  assert.equal(list?.length, 1);
  assert.equal(parseThemePresetList([{ name: "a", tokens: { "--bg": "#111111" } }, { name: "bad" }]), null);
  assert.equal(presetCss({ name: "nord", tokens: { "--bg": "#2e3440", "--ink": "#eceff4" } }),
    '[data-theme="custom:nord"]{--bg:#2e3440;--ink:#eceff4}');
});
