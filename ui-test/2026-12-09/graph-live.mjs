// Живой граф: узлы дрейфуют, узел тянется мышью, камеру крутит колесом,
// слайдер физики перестраивает мир, клик открывает панель узла.
// Запуск: node ui-test/2026-12-09/graph-live.mjs [baseUrl]  (нужен dev-хук __lthGraphDebug)
import { chromium } from "playwright";

const BASE = process.argv[2] ?? "http://127.0.0.1:4200";
const fails = [];
const check = (name, ok) => { if (!ok) fails.push(name); console.log((ok ? "ok  " : "FAIL") + " " + name); };

const b = await chromium.launch();
const page = await b.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(BASE + "/#", { waitUntil: "networkidle" });
await page.waitForTimeout(2200);

const dump = () =>
  page.evaluate(() => {
    const g = window.__lthGraphDebug;
    return g === undefined ? null : {
      nodes: g.nodes.current.map((n) => ({ id: n.id, x: n.x, y: n.y })),
      t: [g.transform.current.x, g.transform.current.y, g.transform.current.k],
    };
  });

const a = await dump();
check("карта загрузилась с узлами", a !== null && a.nodes.length > 0);

// пассивного дрейфа на загрузке нет by design: мир стартует с серверных
// координат и не перезапускается — живость симуляции проверяем после
// отпускания узла (см. ниже «мир до settles после отпускания»)
await page.waitForTimeout(600);
const bstate = await dump();

// мир горячий после драга: ждём, пока узлы улягутся, прежде чем целиться в них
async function settle() {
  let prev = await dump();
  /* под параллельной нагрузкой RAF режут тики физики — считаем не стены,
     а попытки, и даём им больший бюджет */
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(400);
    const now = await dump();
    if (prev.nodes.every((n, j) => Math.hypot(n.x - now.nodes[j].x, n.y - now.nodes[j].y) < 0.6)) return now;
    prev = now;
  }
  return prev;
}

// состояние после события доходит до DOM не мгновенно: мир горячий, тикает.
// спрашиваем саму страницу — page.$$ иногда отвечает пусто без ошибки
const appears = (selector, ms = 6000) =>
  page.waitForFunction((sel) => document.querySelectorAll(sel).length > 0, selector, { timeout: ms })
    .then(() => true)
    .catch(() => false);

const rect = await (await page.$(".graph-canvas")).boundingBox();
const toScreen = (t, n) => [rect.x + t[0] + n.x * t[2], rect.y + t[1] + n.y * t[2]];

// тянем самый правый узел влево на 120px
const victim = bstate.nodes.reduce((best, n) => (n.x > best.x ? n : best), bstate.nodes[0]);
const [sx, sy] = toScreen(bstate.t, victim);
const before = { ...victim };
const neighbours = bstate.nodes.filter((n) => n.id !== victim.id);
await page.mouse.move(sx, sy);
await page.mouse.down();
await page.mouse.move(sx - 60, sy + 20, { steps: 6 });
await page.mouse.move(sx - 120, sy + 30, { steps: 6 });
const dragged = await dump();
const movedNode = dragged.nodes.find((n) => n.id === victim.id);
const dx = before.x - movedNode.x;
check("узел тянется за мышью", dx > 40);
const nShift = neighbours.reduce((s, n) => {
  const m = dragged.nodes.find((x) => x.id === n.id);
  return s + Math.hypot(m.x - n.x, m.y - n.y);
}, 0);
check("соседи тянутся за ним", nShift > 2);
await page.mouse.up();
// сразу после отпускания мир ещё тёплый: узлы продолжают до settling —
// это и есть «симуляция идёт» в физике, которая не стартует с нуля
const r0 = await dump();
await page.waitForTimeout(400);
const r1 = await dump();
check("симуляция идёт: мир дооседает после отпускания",
  r0.nodes.some((n, i) => Math.hypot(n.x - r1.nodes[i].x, n.y - r1.nodes[i].y) > 0.5));
await page.waitForTimeout(500);
// позиция записана на сервер
const saved = await page.request.get(BASE + "/v1/graph");
const world = await saved.json();
const row = world.nodes.find((n) => n.id === victim.id);
const after = (await dump()).nodes.find((n) => n.id === victim.id);
check("позиция узла сохранена сервером", Math.hypot(row.x - after.x, row.y - after.y) < 60);

// клик по узлу открывает панель (ждём, пока мир уляжется под курсором)
const d2 = await settle();
const [nx, ny] = toScreen(d2.t, d2.nodes[0]);
await page.mouse.click(nx, ny);
check("клик открывает панель узла", await appears(".node-panel"));
const close = await page.$(".node-panel button");
if (close !== null) await close.click();
await page.waitForTimeout(300);

// панель физики: слайдер отталкивания меняет мир, apply пишет серверу
await page.click(".graph-gear");
await page.waitForTimeout(300);
check("панель настроек открыта", await appears(".graph-tune"));
const repulsion = (await page.$$(".graph-tune input[type=range]"))[5]; // отталкивание — первый физический
const box = await repulsion.boundingBox();
const rBefore = await dump();
await page.mouse.move(box.x + 4, box.y + box.height / 2);
await page.mouse.down();
await page.mouse.move(box.x + box.width * 0.9, box.y + box.height / 2, { steps: 6 });
await page.mouse.up();
await page.waitForTimeout(1200);
const rAfter = await dump();
const spreadChange = rAfter.nodes.reduce((s, n, i) => s + Math.hypot(n.x - rBefore.nodes[i].x, n.y - rBefore.nodes[i].y), 0);
check("слайдер физики двигает мир", spreadChange > 20);
await page.click(".graph-tune .btn-primary"); // применить
await page.waitForTimeout(900);

// колесо = зум, тяга фона = пан
const z0 = (await dump()).t[2];
await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
await page.mouse.wheel(0, -400);
await page.waitForTimeout(300);
const z1 = (await dump()).t[2];
check("колесо масштабирует", Math.abs(z1 - z0) > 0.05);
const panFrom = (await dump()).t[0];
await page.mouse.move(rect.x + rect.width * 0.5, rect.y + rect.height * 0.5);
await page.mouse.down();
await page.mouse.move(rect.x + rect.width * 0.5 - 140, rect.y + rect.height * 0.5, { steps: 6 });
await page.mouse.up();
const t2 = (await dump()).t;
check("фон тянет камеру", Math.abs(t2[0] - panFrom + 140) < 40);

// наведение даёт карточку
let hoverSeen = await appears(".graph-hover", 1500);
for (let i = 0; i < 5 && !hoverSeen; i++) {
  const d3b = await dump();
  if (d3b === null || d3b.nodes.length === 0) break;
  const [hx2, hy2] = toScreen(d3b.t, d3b.nodes[1] ?? d3b.nodes[0]);
  await page.mouse.move(hx2, hy2);
  hoverSeen = await appears(".graph-hover", 1500);
}
check("наведение даёт карточку", hoverSeen);

check("нет ошибок страницы", errors.length === 0);
await page.screenshot({ path: "/tmp/live-graph.png" });
await b.close();
console.log(fails.length === 0 ? "ЖИВОЙ ГРАФ ЧИСТ" : "поломки:\n" + fails.join("\n"));
process.exit(fails.length === 0 ? 0 : 1);
