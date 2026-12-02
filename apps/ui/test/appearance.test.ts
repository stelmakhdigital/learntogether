import test from "node:test";
import assert from "node:assert/strict";
import { appearanceCss, DEFAULT_APPEARANCE, parseAppearance } from "../src/lib/appearance.ts";

test("the look editor keeps only whitelisted tokens and plain hex colors", () => {
  assert.deepEqual(parseAppearance(null), DEFAULT_APPEARANCE);
  const junk = parseAppearance({
    scale: 999,
    compact: "yes",
    overrides: {
      "--bg": "#101010",
      "--steal": "#000000",
      "--ink": "url(evil)",
      "--accent": "#ff0000",
    },
  });
  assert.equal(junk.scale, 160, "масштаб прижимается к границе, а не улетает");
  assert.equal(junk.compact, false);
  assert.deepEqual(junk.overrides, { "--bg": "#101010", "--accent": "#ff0000" }, "чужие токены и мусор в значениях — в корзину");
});

test("the produced stylesheet says exactly the truth it was given", () => {
  assert.equal(appearanceCss(DEFAULT_APPEARANCE), "");
  const css = appearanceCss({ scale: 110, compact: false, overrides: { "--ok": "#00ff00" } });
  assert.equal(css, "html{zoom:110%}:root{--ok:#00ff00}");
});
