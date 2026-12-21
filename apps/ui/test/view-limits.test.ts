// Панель физики не имеет права показывать число, по которому сервер не считает.
// Предпросмотр раскладки считает сервер и молча клампит к LAYOUT_LIMITS, так
// что дефолты интерфейса обязаны быть и внутри лимитов, и равны серверным.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LAYOUT_DEFAULTS, LAYOUT_LIMITS } from "../../../packages/domain/src/layout.ts";

const src = readFileSync(new URL("../src/Graph.tsx", import.meta.url), "utf8");
const defaults = Object.fromEntries(
  Object.keys(LAYOUT_DEFAULTS).map((key) => {
    const m = new RegExp(`^  ${key}: (-?[\\d.]+),$`, "m").exec(src);
    assert.notEqual(m, null, `дефолт ${key} не найден в панели`);
    return [key, Number(m![1])];
  }),
) as Record<keyof typeof LAYOUT_DEFAULTS, number>;

test("дефолты панели физики равны серверным", () => {
  for (const key of Object.keys(LAYOUT_DEFAULTS) as (keyof typeof LAYOUT_DEFAULTS)[]) {
    assert.equal(defaults[key], LAYOUT_DEFAULTS[key], `${key}: панель ${defaults[key]} ≠ сервер ${LAYOUT_DEFAULTS[key]}`);
  }
});

test("дефолты панели внутри серверных лимитов", () => {
  for (const key of Object.keys(LAYOUT_LIMITS) as (keyof typeof LAYOUT_LIMITS)[]) {
    const [lo, hi] = LAYOUT_LIMITS[key];
    assert.ok(defaults[key] >= lo && defaults[key] <= hi, `${key}: ${defaults[key]} вне [${lo}, ${hi}]`);
  }
});

// Ползунки сами по себе — второе место, где число может разойтись с сервером.
test("ползунки физики не шире серверных лимитов", () => {
  for (const key of Object.keys(LAYOUT_LIMITS) as (keyof typeof LAYOUT_LIMITS)[]) {
    const [lo, hi] = LAYOUT_LIMITS[key];
    const m = new RegExp(`min="(-?[\\d.]+)" max="(-?[\\d.]+)"[^>]*\\{\\{ *value: view\\.${key} *\\}\\}`).exec(src)
      ?? new RegExp(`min="(-?[\\d.]+)" max="(-?[\\d.]+)"[^>]*value=\\{view\\.${key}\\}`).exec(src);
    assert.notEqual(m, null, `ползунок ${key} не найден`);
    assert.equal(Number(m![1]), lo, `${key}: min ползунка ${m![1]} ≠ серверному ${lo}`);
    assert.equal(Number(m![2]), hi, `${key}: max ползунка ${m![2]} ≠ серверному ${hi}`);
  }
});
