// Список выбора рисовала операционная система: чужой синий, чужая галочка,
// чужой шрифт внутри нашей панели. Проверяем, что раскрывшийся список — наш:
// варианты живут на странице (у нативного всплывающего окна координат нет
// вовсе), отмеченный вариант подсвечен нашим цветом, и у поля у нижнего края
// список раскрывается вверх. `make ui` перед прогоном.
import { chromium } from "playwright";
import { rmSync } from "node:fs";
import { serve } from "./fixture.mjs";

const PORT = 8896;
const DB = ".tmp/select-popup.db";
rmSync(DB, { force: true });
const FAILS = [];
const check = (name, ok, detail) => {
  console.log(`  ${ok ? "OK  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
  if (!ok) FAILS.push(name);
};

const { stop } = await serve(DB, PORT);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(`http://127.0.0.1:${PORT}/#`, { waitUntil: "commit" });
await page.waitForTimeout(3500);
const sel = page.locator(".home-think select, .composer-meta select, select").first();
await sel.waitFor({ timeout: 15000 });
check(
  "раскрывающийся список отдаётся CSS",
  (await sel.evaluate((el) => getComputedStyle(el).appearance)) === "base-select",
  await sel.evaluate((el) => getComputedStyle(el).appearance),
);

await sel.click();
await page.waitForTimeout(400);
const read = await page.evaluate(() => {
  const opts = Array.from(document.querySelectorAll("option"));
  const shown = opts.filter((o) => o.getBoundingClientRect().width > 0);
  if (shown.length === 0) return null;
  const probe = document.createElement("span");
  probe.style.color = "var(--accent-ink)";
  document.body.append(probe);
  const accentInk = getComputedStyle(probe).color;
  probe.remove();
  const on = shown.find((o) => o.selected) ?? shown[0];
  const off = shown.find((o) => o !== on);
  // тёмный текст на подкрашенном тёмном фоне — невидимка; меряем контраст
  // реального фона (подложка списка + под我们的 света), а не верим на слово
  const surface = getComputedStyle(document.documentElement).getPropertyValue("--bg-raised").trim();
  const probeBg = document.createElement("span");
  probeBg.style.backgroundColor = getComputedStyle(on).backgroundColor;
  document.body.append(probeBg);
  const tint = getComputedStyle(probeBg).backgroundColor;
  probeBg.style.backgroundColor = surface;
  const base = getComputedStyle(probeBg).backgroundColor;
  probeBg.remove();
  const chan = (s) => (s.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
  const alpha = (s) => {
    const m = s.match(/\/\s*([\d.]+)\)?$|[,(]\s*([\d.]+)\s*\)$/);
    return m ? Number(m[1] ?? m[2]) : 1;
  };
  const tintRgb = tint.includes("/") ? chan(tint).map((c) => c * 255) : chan(tint);
  const over = tintRgb.map((c, i) => c * alpha(tint) + chan(base)[i] * (1 - alpha(tint)));
  const lin = ([r, g, b]) =>
    0.2126 * (r / 255 <= 0.03928 ? r / 255 / 12.92 : ((r / 255 + 0.055) / 1.055) ** 2.4) +
    0.7152 * (g / 255 <= 0.03928 ? g / 255 / 12.92 : ((g / 255 + 0.055) / 1.055) ** 2.4) +
    0.0722 * (b / 255 <= 0.03928 ? b / 255 / 12.92 : ((b / 255 + 0.055) / 1.055) ** 2.4);
  const ratio = (fg, bg) => {
    const [a, b] = [lin(chan(fg)), lin(bg)].sort((x, y) => y - x);
    return (a + 0.05) / (b + 0.05);
  };
  const contrast = ratio(getComputedStyle(on).color, over);
  const rs = shown.map((o) => o.getBoundingClientRect());
  return {
    count: shown.length,
    bgOn: getComputedStyle(on).backgroundColor,
    bgOff: getComputedStyle(off).backgroundColor,
    colorOn: getComputedStyle(on).color,
    accentInk,
    contrast,
    rect: {
      top: Math.min(...rs.map((r) => r.top)),
      bottom: Math.max(...rs.map((r) => r.bottom)),
      left: Math.min(...rs.map((r) => r.left)),
      right: Math.max(...rs.map((r) => r.right)),
    },
  };
});
check("варианты живут на странице, а не в окне ОС", read !== null, read ? `${read.count} варианта(ов)` : "");
if (read) {
  check(
    "отмеченный вариант читается (контраст ≥ 4.5)",
    read.contrast >= 4.5,
    `контраст ${read.contrast.toFixed(2)}: текст ${read.colorOn} на подложке списка`,
  );
  const selRect = await sel.boundingBox();
  check(
    "у нижнего края экрана раскрывается вверх",
    read.rect.bottom <= selRect.y + 2,
    `низ списка ${Math.round(read.rect.bottom)} против верха поля ${Math.round(selRect.y)}`,
  );
  await page.screenshot({
    path: ".tmp/select-popup.png",
    clip: {
      x: Math.min(read.rect.left, selRect.x) - 10,
      y: read.rect.top - 10,
      width: Math.max(read.rect.right - read.rect.left, selRect.width) + 20,
      height: selRect.y + selRect.height - read.rect.top + 20,
    },
  });
}
await browser.close();
stop();
console.log(FAILS.length === 0 ? "\nСПИСОК СВОЙ" : `\nНЕ В СВОИХ ЦВЕТАХ: ${FAILS.join(", ")}`);
process.exitCode = FAILS.length > 0 ? 1 : 0;
