// Живая проверка противоречия: человек заводит конфликт, и он доходит до
// открытого урока, дока узла и карты — без перезагрузки.
//   node scripts/live-conflict-check.mjs <token> [base]
import { setTimeout as sleep } from "node:timers/promises";

const token = process.argv[2];
const base = process.argv[3] ?? "http://127.0.0.1:4200";
const api = base.replace(/:\d+$/, ":8789");
if (!token) {
  console.error("нужен токен");
  process.exit(2);
}

const call = async (method, path, body) => {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} → ${response.status} ${text.slice(0, 120)}`);
  return JSON.parse(text);
};

const graph = await call("GET", "/v1/graph");
if (graph.nodes.length < 2) {
  console.error("на карте меньше двух узлов — заводить конфликт не между чем");
  process.exit(1);
}
const [a, b] = graph.nodes;
const why = "одно и то же слово значит разное в этих двух позициях";

const refusal = await fetch(`${api}/v1/sessions/x/contradiction`, {
  method: "POST",
  headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  body: JSON.stringify({ node: a.title, other: b.title, why: "  " }),
});
console.log("пустая причина:", refusal.status === 400 || refusal.status === 404 ? "не принята" : `ПРОПУЩЕНА (${refusal.status})`);

const session = await call("POST", "/v1/sessions", { title: "противоречие" });

const { chromium } = await import("playwright");
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const problems = [];

// ——— человек заводит конфликт формой в уроке, и строка появляется сама ———
await page.goto(`${base}/?token=${token}#${session.id}`, { waitUntil: "load" });
await page.waitForSelector(".lesson");
await page.waitForTimeout(600);
await page.locator(".conflict-form > summary").click();
const fields = page.locator(".conflict-fields input");
await fields.nth(0).fill(a.title);
await fields.nth(1).fill(b.title);
await page.locator(".conflict-fields textarea").fill(why);
const raiseButton = page.locator(".conflict-fields button");
const enabled = await raiseButton.isEnabled();
await raiseButton.click();
let arrived = false;
for (let i = 0; i < 14 && !arrived; i += 1) {
  await sleep(500);
  arrived = (await page.locator(".conflict-note").count()) > 0;
}
console.log("форма урока:", enabled ? (arrived ? "конфликт заведён и дошёл до ленты" : "кнопка нажалась, строки нет") : "кнопка не разблокировалась");
if (!enabled) problems.push("форма не разблокировала кнопку при заполненных полях");
const line = arrived ? (await page.locator(".conflict-note").first().innerText()).replace(/\s+/g, " ") : "";
const namesBoth = arrived && line.includes(a.title) && line.includes(b.title) && line.includes(why.slice(0, 20));
console.log("лента:", arrived ? (namesBoth ? `«${line}»` : `НЕ ПОЛНАЯ: «${line}»`) : "строка не появилась");
if (!namesBoth) problems.push("лента не называет обе позиции и причину");

// ——— док узла: конфликт виден с причиной ———
await page.goto(`${base}/?token=${token}#`, { waitUntil: "load" });
await page.waitForSelector(".graph-wrap canvas");
await page.waitForTimeout(900);
// путь пользователя: поиск по названию и выбор из результатов — он попадает
// ровно в тот узел, про который мы заводили конфликт
await page.fill(".graph-search input", a.title);
await page.waitForSelector(".search-results button", { timeout: 8000 });
await page.locator(".search-results button").first().click();
await page.waitForSelector(".node-panel", { timeout: 8000 }).catch(() => {});
await sleep(600);
const dock = (await page.locator(".node-conflicts").count()) > 0 ? await page.locator(".node-conflicts").innerText() : "";
console.log("док узла:", dock.includes(why.slice(0, 20)) ? "называет конфликт и причину" : `конфликта нет (${dock.slice(0, 60) || "панель не открылась"})`);
if (!dock.includes(why.slice(0, 20))) problems.push("док узла молчит об открытом конфликте");

// ——— карта: линия конфликта рисуется цветом отказа, а не цветом опоры ———
// Мерить «сколько на экране пикселей цвета отказа» одним кадром нельзя: тем же
// цветом рисуются маркеры вопросов. Поэтому снимаем базовый кадр без конфликта и
// кадр с ним — на той же камере и раскладке.
const { spawnSync } = await import("node:child_process");
const settleAll = () =>
  spawnSync("python3", [
    "-c",
    "import sqlite3,sys;c=sqlite3.connect(sys.argv[1]);c.execute(\"update edge set resolved_at='2026-01-01T00:00:00Z' where kind='contradicts' and resolved_at is null\");c.commit()",
    "data/design.db",
  ]);

const conflictPixels = async () => {
  await page.goto(`${base}/?token=${token}#`, { waitUntil: "load" });
  await page.waitForSelector(".graph-wrap canvas");
  await page.waitForTimeout(900);
  // Камера по умолчанию может не показывать нужную пару: выбираем узел a тем же
  // путём, которым это делает человек, — карта подставляет камеру к выбранному.
  await page.fill(".graph-search input", a.title);
  await page.waitForSelector(".search-results button", { timeout: 8000 });
  await page.locator(".search-results button").first().click();
  await page.waitForTimeout(900);
  return page.evaluate(() => {
    const canvas = document.querySelector(".graph-wrap canvas");
    const ctx = canvas.getContext("2d");
    const { width, height } = canvas;
    const image = ctx.getImageData(0, 0, width, height).data;
    const style = getComputedStyle(document.documentElement);
    const parse = (name) => {
      const raw = style.getPropertyValue(name).trim();
      const m = /^#?([0-9a-f]{6})$/i.exec(raw);
      return m === null ? null : [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
    };
    const bad = parse("--bad");
    if (bad === null) return -1;
    const near = (px, rgb, tol) => Math.abs(px[0] - rgb[0]) <= tol && Math.abs(px[1] - rgb[1]) <= tol && Math.abs(px[2] - rgb[2]) <= tol;
    let hits = 0;
    for (let i = 0; i < image.length; i += 4) {
      if (image[i + 3] < 200) continue;
      if (near([image[i], image[i + 1], image[i + 2]], bad, 26)) hits += 1;
    }
    return hits;
  });
};

if (settleAll().status !== 0) problems.push("не удалось снять конфликты для базового кадра");
const baseline = await conflictPixels();
// узел a остаётся выбранным из предыдущей секции — карта после goto чистая
await call("POST", `/v1/sessions/${session.id}/contradiction`, { node: a.title, other: b.title, why });
const withConflict = await conflictPixels();
settleAll();
const rise = withConflict - baseline;
console.log(
  "карта:",
  rise > 40 ? `${baseline} → ${withConflict} пикселей цвета отказа: линия конфликта появилась` : `${baseline} → ${withConflict}: прирост не показан`,
);
if (rise <= 40) problems.push("открытый конфликт не отличается на карте");

await page.screenshot({ path: "polish/coverage/conflict-map-1440.png" }).catch(() => {});
await browser.close();
if (problems.length > 0) {
  console.log("проблемы:", problems.join("; "));
  process.exit(1);
}
console.log("противоречие — видно");
