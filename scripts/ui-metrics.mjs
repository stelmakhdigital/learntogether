/**
 * UI/UX замер текущего состояния: контраст подписей, состояние кнопок, ширина поля,
 * глубина прокрутки. Нужен, чтобы раунды полировки мерить числами, а не «на глаз».
 * Запуск: node scripts/ui-metrics.mjs [base]   (base = http://127.0.0.1:4200)
 * Токен берётся из /tmp/lth-8789.log (строка LTH_READY); см. docs/design.md про dev-запуск.
 */
import { readFileSync } from "node:fs";

const BASE = process.argv[2] ?? "http://127.0.0.1:4200";
// Second argument: theme to measure (dark-ink by default). A theme is a separate
// contract — a faint token that passes on ink does not pass on paper.
const THEME = process.argv[3] ?? "dark-ink";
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
async function probe(sel, hash, { placeholder = false, openNode = false } = {}) {
  await page.goto(url(hash), { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1300);
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
  }, THEME);
  await page.waitForTimeout(200);
  if (openNode) {
    /* the dock only exists for a selected node: the connections list is the one
       handle a script can trust to select one. It lives inside the notes pill,
       so the pill opens first — a closed disclosure has nothing to click. */
    if (await page.locator(".map-notes > summary").count()) await page.locator(".map-notes > summary").click();
    await page.locator(".graph-list summary").click();
    await page.waitForTimeout(200);
    await page.locator(".graph-list li button").first().click();
    await page.waitForTimeout(700);
  }
  const found = await page.$(sel);
  if (!found) return { missing: sel };
  return page.evaluate(
    async ({ s, ph }) => {
      const el = document.querySelector(s);
      const cs = getComputedStyle(el);
      /* Paint the color over a known ground and read the pixel back: the only honest
         way to resolve color-mix(), color(srgb …) and alpha. Comparing serialised
         strings once gave 1.13:1 for a label that is near-black on near-white. */
      const px = (color, on) => {
        const cv = new OffscreenCanvas(1, 1);
        const g = cv.getContext("2d", { willReadFrequently: true });
        if (on) {
          g.fillStyle = on;
          g.fillRect(0, 0, 1, 1);
        }
        g.fillStyle = color;
        g.fillRect(0, 0, 1, 1);
        const d = g.getImageData(0, 0, 1, 1).data;
        return `rgb(${d[0]}, ${d[1]}, ${d[2]})`;
      };

      let bg = "rgb(255, 255, 255)";
      let paint = null;
      const chain = [];
      for (let n = el; n; n = n.parentElement) chain.unshift(n);
      for (const n of chain) {
        const c = getComputedStyle(n);
        if (c.backgroundImage && c.backgroundImage !== "none") {
          paint = c.backgroundImage.includes("gradient") ? "градиент" : "картинка";
          break;
        }
        const b = c.backgroundColor;
        if (b && b !== "rgba(0, 0, 0, 0)") bg = px(b, bg);
      }
      let color = cs.color;
      if (ph) {
        /* The specified value is the string "var(--ink-faint)" — luminance of that
           string is black, and the round would chase a ratio that never existed. */
        color = getComputedStyle(el, "::placeholder").color;
      }
      const dim = parseFloat(cs.opacity);
      if (dim < 1) color = px(color, bg); // a dimmed control loses contrast against its own ground
      return {
        fg: color, bg, paint, font: cs.fontSize, disabled: el.disabled === true || cs.cursor === "not-allowed",
        w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height),
        /* opacity is part of the perceived ratio: a 0.55 button is not its own color */
        disabledStyle: el.disabled ? `opacity ${cs.opacity} · ${cs.color} на ${cs.backgroundColor}` : null,
      };
    },
    { s: sel, ph: placeholder },
  );
}

/* Hashes speak the shell's language (#graph, #reviews, #settings); the lesson needs a real
   session, which is only known once the drawer has listed them — <lesson> is filled in below. */
const probes = {
  "graph label": [".graph-labels span", "#graph"],
  /* Легенда и список связей ушли под раскрывающуюся пилюлю заметок: за меркой
     нужно было бы её раскрывать, а мерить закрытый блок нельзя. За заголовок
     пилюли держим — он тот же текст, что человек видит на карте. */
  "map notes": [".map-notes > summary", "#graph"],
  "node dock link": [".node-link-kind", "#graph", { openNode: true }],
  "drawer title": [".session-title", ""],
  "drawer meta": [".session-meta", ""],
  "drawer link": [".drawer-link", ""],
  "sheet title": [".sheet-title", "#lessons"],
  "sheet state": ['.seg button[aria-pressed="true"]', "#lessons"],
  "capsule": [".capsule-search", "#graph"],
  "lessons form": [".desk textarea", "#lessons"],
  "review cue": [".review-cue", "#reviews"],
  "review summary": [".reviews-summary", "#reviews"],
  "review submit": [".reviews .btn-primary", "#reviews"],
  "lesson topic": [".lesson-topic", "<lesson>"],
  "lesson phase": [".phase", "<lesson>"],
  "lesson prose": [".feed .doc-block, .feed li", "<lesson>"],
  "settings label": [".settings-pane label", "#settings"],
  "settings input": [".settings-pane input", "#settings"],
  "settings placeholder": [".settings-pane input", "#settings", { placeholder: true }],
  decks: [".deck-table th, .decks th", "#decks"],
};

// the lesson surface is named by a session id, not by a fixed word
await page.goto(url(""), { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1200);
await page.locator(".session-link").first().click();
await page.waitForTimeout(800);
const lesson = await page.evaluate(() => location.hash);

const out = {};
for (const [name, args] of Object.entries(probes)) {
  const [sel, hash, opts] = args;
  out[name] = await probe(sel, hash === "<lesson>" ? lesson : hash, opts);
}
// Does the main screen need scrolling to reach the composer at 900px?
await page.goto(url(""), { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1300);
out.scroll = await page.evaluate(() => ({
  scroll_h: document.documentElement.scrollHeight, viewport: innerHeight,
  desk_bottom: Math.round(document.querySelector(".desk")?.getBoundingClientRect().bottom ?? 0),
}));
await browser.close();

console.log(`\nтема: ${THEME} · 1440×900`);
for (const [k, v] of Object.entries(out)) {
  if (v.missing) { console.log(`${k.padEnd(20)} ОТСУТСТВУЕТ на экране`); continue; }
  if (k === "scroll") { console.log(`scroll              ${v.scroll_h}px при вьюпорте ${v.viewport}px (низ поля: ${v.desk_bottom})`); continue; }
  if (v.paint) {
    console.log(`${k.padEnd(20)} краска: ${v.paint} — контраст числом не считается, смотреть снимок`);
    continue;
  }
  const ratio = v.fg && v.bg ? cr(v.fg, v.bg) : null;
  const px = parseFloat(v.font ?? "16");
  /* WCAG: 4.5:1 for text under 18px (19px is large only when bold) */
  const verdict = ratio === null ? "" : ratio >= 4.5 || px >= 18 ? "" : `  МАЛО (${px}px)`;
  console.log(
    `${k.padEnd(20)} ${String(ratio).padStart(5)}:1  ${v.font ?? ""} ${v.w}x${v.h}` +
    (v.disabled ? `  ОТКЛЮЧЕНА (стиль: ${v.disabledStyle})` : "") + verdict,
  );
}
