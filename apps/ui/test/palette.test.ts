import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * The palette is a contract with docs/design/graph.md — the table in that
 * file is the source of truth; this test reads it there, never a copy.
 * Tokens live in apps/ui/src/styles/tokens.css since the zone split (rework §A).
 * Every group color must clear AA (4.5:1) against both surfaces of its
 * theme, and the light theme must stay separable under deuteranopia.
 */
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const css = readFileSync(repo + "apps/ui/src/styles/tokens.css", "utf8");
const design = readFileSync(repo + "docs/design/graph.md", "utf8");

const darkBlock = css.slice(css.indexOf(":root {"), css.indexOf("@media (prefers-color-scheme: light)"));
const lightBlock = css.slice(css.indexOf("@media (prefers-color-scheme: light)"));

function token(block: string, name: string): string {
  const m = new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, "i").exec(block);
  if (!m) throw new Error(`токен ${name} не найден`);
  return m[1]!;
}

function designedRow(tokenName: string): { dark: string; light: string } {
  const row = design.split("\n").find((line) => line.includes(`\`${tokenName}\``));
  if (!row) throw new Error(`${tokenName} нет в таблице docs/design/graph.md`);
  const hexes = row.match(/#[0-9a-f]{6}/gi) ?? [];
  if (hexes.length !== 2) throw new Error(`${tokenName}: в таблице Expected 2 hex, найдено ${hexes.length}`);
  return { dark: hexes[0]!.toLowerCase(), light: hexes[1]!.toLowerCase() };
}

function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}

function contrast(a: string, b: string): number {
  return (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
}

/** Machado et al., severity 1.0 — the seam Sentry measures separability on. */
const DEUT = [[0.367322, 0.860646, -0.227968], [0.280085, 0.6725, 0.047413], [-0.01182, 0.04294, 0.968881]];

function simulate(hex: string): number[] {
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return DEUT.map((row) => Math.max(0, Math.min(255, row[0]! * rgb[0]! + row[1]! * rgb[1]! + row[2]! * rgb[2]!)));
}

function deltaRgb(a: string, b: string): number {
  const x = simulate(a);
  const y = simulate(b);
  return x.reduce((sum, v, i) => sum + Math.abs(v - y[i]!), 0);
}

const NAMES = ["--g1", "--g2", "--g3", "--g4", "--g5", "--g6"] as const;

test("tokens.css carries the designed hexes, read from docs/design/graph.md", () => {
  for (const name of NAMES) {
    const want = designedRow(name);
    assert.equal(token(darkBlock, name).toLowerCase(), want.dark, `${name} тёмная разошлась с дизайн-таблицей`);
    assert.equal(token(lightBlock, name).toLowerCase(), want.light, `${name} светлая разошлась с дизайн-таблицей`);
  }
});

test("both palettes clear 4.5:1 against both surfaces of their theme", () => {
  for (const block of [darkBlock, lightBlock]) {
    const surfaces = [token(block, "--bg"), token(block, "--panel")];
    for (const name of NAMES) {
      const g = token(block, name);
      for (const surface of surfaces) {
        const ratio = contrast(g, surface);
        assert.ok(ratio >= 4.5, `${g} на ${surface}: ${ratio.toFixed(2)} < 4.5`);
      }
    }
  }
});

// Планка — все 15 пар обеих тем, не выборка: на ней смотрят карту людьми,
// и «две удобные пары» не дают права на слипшиеся остальные тринадцать.
test("both themes stay separable under deuteranopia (every pair ≥ 40)", () => {
  for (const [label, block] of [["тёмная", darkBlock], ["светлая", lightBlock]] as const) {
    let worst = Infinity;
    let worstPair = "";
    for (let i = 0; i < NAMES.length; i += 1) {
      for (let j = i + 1; j < NAMES.length; j += 1) {
        const d = deltaRgb(token(block, NAMES[i]!), token(block, NAMES[j]!));
        if (d < worst) {
          worst = d;
          worstPair = `${NAMES[i]}/${NAMES[j]}`;
        }
        assert.ok(d >= 40, `${label}: ${NAMES[i]}/${NAMES[j]} под дейтеранопией ΔRGB ${d.toFixed(1)} < 40`);
      }
    }
    assert.ok(worst >= 40, `${label}: худшая пара ${worstPair}`);
  }
});
