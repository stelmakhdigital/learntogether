/**
 * Клавиатурный фокус на вкладке настроек.
 *
 * Что доказывается:
 *  1. до вкладки можно дойти Tab'ами (она в порядке обхода, не мышью);
 *  2. фокус виден НАМ: приём тот же, что у полей — прозрачный outline плюс
 *     кольцо box-shadow, а не системная рамка вокруг всей плитки;
 *  3. активная вкладка не теряет индикатор: у неё ОБЕ тени (inset-индикатор и
 *     кольцо), иначе фокус прятал бы признак «здесь».
 *
 *   make probe-tabfocus
 */
import { chromium } from "playwright";
import { existsSync, unlinkSync } from "node:fs";
import { seedGraph, serve } from "./fixture.mjs";

const DB = ".tmp/tabfocus.db";
const PORT = Number(process.env.LTH_PORT ?? 8833);
for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) if (existsSync(f)) unlinkSync(f);
seedGraph(24, DB);
const { stop } = await serve(DB, PORT);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 120)));
/* Настройки — не адрес, а поверхность оболочки: открываются пунктом меню.
   Адресом их не проверить, и проба вра бы о том, что вкладки нет. */
await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "domcontentloaded" });
await page.waitForSelector(".graph-canvas", { timeout: 30000 });
await page.getByRole("button", { name: /^(Настройки|Settings)$/ }).first().click();
await page.waitForSelector(".settings-tab", { state: "visible", timeout: 30000 });
/* Где живёт тень ДО всякого фокуса: если у активной вкладки и без курсора
   тень none — вина не в правиле фокуса, а в токене (--accent) в этой области */
const before = await page.evaluate(() => {
  const el = document.querySelector(".settings-tab.active");
  if (el === null) return null;
  const cs = getComputedStyle(el);
  const accent = getComputedStyle(el).getPropertyValue("--accent").trim();
  const host = el.closest("[class]");
  return { shadow: cs.boxShadow, accent, hostClass: host === null ? "" : String(host.className).slice(0, 40) };
});
console.log(
  `до фокуса: тень ${before?.shadow.slice(0, 60)}, --accent «${before?.accent}», носитель ${before?.hostClass}`,
);

/* путь Tab'ами считаем от начала документа, а не от кнопки, по которой мы
     только что кликнули: снять фокус — значит вернуть курсор в начало */
await page.evaluate(() => document.activeElement?.blur());

/* Дойти до вкладки клавиатурой: жмём Tab, пока курсор не окажется на .settings-tab */
let steps = 0;
let here = await page.evaluate(() => document.activeElement?.className ?? "");
while (steps < 40 && !String(here).includes("settings-tab")) {
  await page.keyboard.press("Tab");
  steps += 1;
  here = await page.evaluate(() => document.activeElement?.className ?? "");
}
const reached = String(here).includes("settings-tab");

const style = await page.evaluate(() => {
  const el = document.activeElement;
  if (el === null) return null;
  const cs = getComputedStyle(el);
  return {
    cls: el.className,
    text: (el.textContent ?? "").trim(),
    outlineStyle: cs.outlineStyle,
    outlineWidth: cs.outlineWidth,
    outlineColor: cs.outlineColor,
    shadow: cs.boxShadow,
    color: cs.color,
    borderColor: cs.borderTopColor,
  };
});

await page.locator(".settings-tabs, .settings").first().screenshot({ path: ".tmp/tabfocus.png" }).catch(() => {});
await browser.close();
stop();

const okReached = reached && style !== null;
/* вычисленный style тень пишет в пикселях: «0px 0px 0px 3px», а не «0 0 0 3px»,
   как в исходнике; проверка обязана понимать то, что отдаёт браузер */
const ring = style !== null && /0px 0px 0px 3px|0 0 0 3px/.test(style.shadow);
const transparentOutline = style !== null && style.outlineStyle === "solid" && style.outlineWidth !== "0px";
const active = style !== null && String(style.cls).includes("active");
/* Маркеры активной вкладки — те, что обещает отгружаемый лук v2: акцентный
   цвет текста и акцентная рамка. Прошлая версия проверки требовала inset-тень
   из app.css, а лук v2 переопределяет активную вкладку намеренно (цвет,
   рамка, подложка) и ставит box-shadow: none — то есть проба проверяла
   правило, которое никто не рисует. */
const accentInk = style === null ? false : style.color.toLowerCase() === "rgb(232, 184, 75)";
const accentBorder = style === null ? false : style.borderColor.toLowerCase() === "rgb(232, 184, 75)";
const indicatorKept = style === null || !active || (accentInk && accentBorder);
const okErrors = errors.length === 0;

console.log(`путь Tab'ами: ${steps} нажатий → ${style === null ? "нигде" : `«${style.text}» (${style.cls})`}`);
console.log(
  `фокус: outline ${style?.outlineStyle} ${style?.outlineWidth} ${style?.outlineColor}, тень ${style?.shadow.slice(0, 80)}, цвет ${style?.color}, рамка ${style?.borderColor}`,
);

const reasons = [
  okReached ? "" : "до вкладки настроек не дойти Tab'ами",
  transparentOutline ? "" : "у вкладки нет системного контура, который мы заменяем (проверка не о том)",
  ring ? "" : "нет кольца фокуса (тени 0 0 0 3px)",
  indicatorKept ? "" : "активная вкладка под фокусом потеряла акцентные цвет и рамку",
  okErrors ? "" : `ошибки страницы (${errors.length}): ${errors.slice(0, 2).join(" | ")}`,
].filter(Boolean);

console.log(
  reasons.length === 0
    ? `OK   фокус вкладки — кольцо как у полей${active ? ", индикатор активной вкладки на месте" : ""}`
    : `FAIL фокус вкладки: ${reasons.join("; ")}`,
);
process.exit(reasons.length === 0 ? 0 : 1);
