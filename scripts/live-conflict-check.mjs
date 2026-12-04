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
/* Пара берётся такая, у которой открытого конфликта ещё нет: база сравнения
   кадров — это то же состояние сервера, а не правка базы со стороны. Писать в
   sqlite прямо из проверки нельзя: сервер держит своё соединение и своей WAL,
   и его взгляд на файл расходится с тем, что мы в него дописали. */
// Нельзя столкнуть узлы, которые уже чем-то связаны: поддержка и обвинение одной
// пары не живут вместе (M-20), и сервер такую пару отклонит.
const busyPairs = new Set(
  graph.edges.flatMap((e) => [`${e.from_node}|${e.to_node}`, `${e.to_node}|${e.from_node}`]),
);
let a = null;
let b = null;
for (let i = 0; i < graph.nodes.length && b === null; i += 1) {
  for (let j = i + 1; j < graph.nodes.length; j += 1) {
    if (!busyPairs.has(`${graph.nodes[i].id}|${graph.nodes[j].id}`)) {
      a = graph.nodes[i];
      b = graph.nodes[j];
      break;
    }
  }
}
if (a === null || b === null) {
  console.error("каждая пара узлов уже связана — заводить конфликт не между чем");
  process.exit(1);
}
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

async function conflictPixels() {
  await page.goto(`${base}/?token=${token}#graph`, { waitUntil: "load" });
  await page.waitForSelector(".graph-wrap canvas");
  await page.waitForTimeout(900);
  // Камера по умолчанию может не показывать нужную пару: выбираем узел a тем же
  // путём, которым это делает человек, — карта подставляет камеру к выбранному.
  await page.fill(".capsule-search", a.title);
  await page.waitForFunction(() => {
    const el = document.querySelector(".capsule-hits");
    return el !== null && el.textContent !== "";
  }, { timeout: 8000 });
  await page.press(".capsule-search", "Enter");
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
    /* Линия конфликта красится цветом карты (--graph-conflict), а не общим цветом
       отказа: у тёмной карты свой тон, и мерить надо ровно тот цвет, которым её
       рисуют. */
    const bad = parse("--graph-conflict") ?? parse("--bad");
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


// ——— человек заводит конфликт формой в уроке, и строка появляется сама ———
// Карта до конфликта — та же камера, та же пара, тот же путь к узлу. Кадр снимается
// здесь, до формы: позже «до» уже не существует.
const baseline = await conflictPixels();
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
if (enabled && !arrived) {
  // Отказ сервера должен быть назван, а не спрятан за «строки нет»: иначе
  // проверка выглядит сломанной, когда на самом деле она что-то отвергла.
  const why500 = await fetch(`${api}/v1/sessions/${session.id}/contradiction`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ node: a.title, other: b.title, why }),
  });
  console.log("  отказ сервера на эту пару:", why500.status, (await why500.text()).slice(0, 120));
}
if (!enabled) problems.push("форма не разблокировала кнопку при заполненных полях");
const line = arrived ? (await page.locator(".conflict-note").first().innerText()).replace(/\s+/g, " ") : "";
const namesBoth = arrived && line.includes(a.title) && line.includes(b.title) && line.includes(why.slice(0, 20));
console.log("лента:", arrived ? (namesBoth ? `«${line}»` : `НЕ ПОЛНАЯ: «${line}»`) : "строка не появилась");
if (!namesBoth) problems.push("лента не называет обе позиции и причину");

// ——— док узла: конфликт виден с причиной ———
await page.goto(`${base}/?token=${token}#`, { waitUntil: "load" });
await page.waitForSelector(".graph-wrap canvas");
await page.waitForTimeout(900);
// путь пользователя: поиск в капсуле и Enter — камера уходит к сильнейшему
// совпадению и открывает его в доке
await page.fill(".capsule-search", a.title);
await page.waitForFunction(() => {
  const el = document.querySelector(".capsule-hits");
  return el !== null && el.textContent !== "";
}, { timeout: 8000 });
await page.press(".capsule-search", "Enter");
await page.waitForSelector(".node-panel", { timeout: 8000 }).catch(() => {});
await sleep(600);
const dock = (await page.locator(".node-conflicts").count()) > 0 ? await page.locator(".node-conflicts").innerText() : "";
console.log("док узла:", dock.includes(why.slice(0, 20)) ? "называет конфликт и причину" : `конфликта нет (${dock.slice(0, 60) || "панель не открылась"})`);
if (!dock.includes(why.slice(0, 20))) problems.push("док узла молчит об открытом конфликте");

// ——— карта: линия конфликта рисуется цветом отказа, а не цветом опоры ———
// Мерить «сколько на экране пикселей цвета конфликта» одним кадром нельзя: тем же
// тоном помечены маркеры вопросов. Поэтому сравниваем два кадра одной камеры —
// до конфликта и после него.
/* Базовый кадр снят ДО заведения конфликта (пара выбрана свободной), кадр после —
   тем же путём. Уходит линия через вердикт (M-22), и это покрыто тестом сервера;
   здесь мы доказываем только что на карте открытый конфликт виден. */
const withConflict = await conflictPixels();
const rise = withConflict - baseline;
console.log(
  "карта:",
  rise > 40 ? `${baseline} → ${withConflict} пикселей цвета конфликта: линия конфликта появилась` : `${baseline} → ${withConflict}: прирост не показан`,
);
if (rise <= 40) problems.push("открытый конфликт не отличается на карте");

await page.screenshot({ path: "polish/coverage/conflict-map-1440.png" }).catch(() => {});
await browser.close();
if (problems.length > 0) {
  console.log("проблемы:", problems.join("; "));
  process.exit(1);
}
console.log("противоречие — видно");
