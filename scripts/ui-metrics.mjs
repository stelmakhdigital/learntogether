/**
 * UI/UX замер текущего состояния: контраст подписей, состояние кнопок, ширина поля,
 * глубина прокрутки. Нужен, чтобы раунды полировки мерить числами, а не «на глаз».
 * Запуск: node scripts/ui-metrics.mjs [base]   (base = http://127.0.0.1:4200)
 * Токен берётся из /tmp/lth-8789.log (строка LTH_READY); см. docs/design.md про dev-запуск.
 */
import { readFileSync } from "node:fs";

const BASE = process.argv[2] ?? "http://127.0.0.1:4200";
const log = readFileSync("/tmp/lth-8789.log", "utf8").split("\n").filter((l) => l.includes("LTH_READY")).pop() ?? "";
const token = log.split("token=")[1]?.trim();
if (!token) {
  console.error("токен не найден в /tmp/lth-8789.log — подними API на 8789");
  process.exit(2);
}

const { chromium } = await import("playwright");
const lum = (c) => {
  const v = (c.match(/[\d.]+/g) ?? ["0", "0", "0"]).slice(0, 3).map(Number)
    .map((x) => { const s = x / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
};
const cr = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return +((x + 0.05) / (y + 0.05)).toFixed(2);
};

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const url = (hash) => `${BASE}/?token=${token}${hash}`;

/**Foreground + the first opaque background under it, and the real placeholder color. */
async function probe(sel, hash, { placeholder = false } = {}) {
  await page.goto(url(hash), { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1300);
  const found = await page.$(sel);
  if (!found) return { missing: sel };
  return page.evaluate(
    async ({ s, ph }) => {
      const el = document.querySelector(s);
      const cs = getComputedStyle(el);
      let bg = "rgba(0, 0, 0, 0)";
      for (let n = el; n; n = n.parentElement) {
        const c = getComputedStyle(n).backgroundColor;
        if (c && !c.startsWith("rgba(0, 0, 0, 0")) { bg = c; break; }
      }
      let color = cs.color;
      if (ph) {
        const st = [...document.styleSheets].flatMap((ss) => { try { return [...ss.cssRules]; } catch { return []; } });
        const rule = st.find((r) => /::?-moz-placeholder|::-webkit-input-placeholder|::placeholder/.test(r.selectorText ?? "") && r.style?.color);
        if (rule) color = rule.style.color;
      }
      return {
        fg: color, bg, font: cs.fontSize, disabled: el.disabled === true || cs.cursor === "not-allowed",
        w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height),
        disabledStyle: el.disabled ? cs.opacity + " " + cs.color : null,
      };
    },
    { s: sel, ph: placeholder },
  );
}

const probes = {
  "graph label": [".graph-labels span", "#/graph"],
  "graph legend": [".graph-legend", "#/graph"],
  "graph hint": [".graph-hint", "#/graph"],
  "rail title": [".session-title", ""],
  "rail meta": [".session-meta", ""],
  tab: [".tabs .tab", ""],
  caption: [".empty-caption", ""],
  "review cue": [".review-cue", "#/reviews"],
  "review submit": [".reviews .btn-primary", "#/reviews", { placeholder: false }],
  "settings label": [".settings-pane label", "#/settings"],
  "settings input": [".settings-pane input", "#/settings"],
  "settings placeholder": [".settings-pane input", "#/settings", { placeholder: true }],
};

const out = {};
for (const [name, args] of Object.entries(probes)) out[name] = await probe(...args);
// Does the main screen need scrolling to reach the composer at 900px?
await page.goto(url(""), { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1300);
out.scroll = await page.evaluate(() => ({
  scroll_h: document.documentElement.scrollHeight, viewport: innerHeight,
  desk_bottom: Math.round(document.querySelector(".desk")?.getBoundingClientRect().bottom ?? 0),
}));
await browser.close();

for (const [k, v] of Object.entries(out)) {
  if (v.missing) { console.log(`${k.padEnd(20)} ОТСУТСТВУЕТ на экране`); continue; }
  if (k === "scroll") { console.log(`scroll              ${v.scroll_h}px при вьюпорте ${v.viewport}px (низ поля: ${v.desk_bottom})`); continue; }
  const ratio = v.fg && v.bg ? cr(v.fg, v.bg) : null;
  console.log(
    `${k.padEnd(20)} ${String(ratio).padStart(5)}:1  ${v.font ?? ""} ${v.w}x${v.h}` +
    (v.disabled ? `  ОТКЛЮЧЕНА (стиль: ${v.disabledStyle})` : ""),
  );
}
