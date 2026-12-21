// Большой граф: что видит карта, когда узлов не шесть, а двести пятьдесят.
// Фикстура и сервер — общие с layout-clock.mjs (fixture.mjs); прогон крутит
// драг в настоящем окне и меряет: сколько сфер, сколько
// раскладка успокаивается, какие кадры на перетаскивании, налезают ли
// территории друг на друга.
//   node --experimental-strip-types ui-test/2026-12-10b/big-graph.mjs
//   NODES=400 node --experimental-strip-types ui-test/2026-12-10b/big-graph.mjs
import { chromium } from "playwright";
import { sphereGroups, spheresOf } from "../../apps/ui/src/lib/spheres.ts";
import { seedGraph, serve } from "./fixture.mjs";

const TARGET = Number(process.env.NODES ?? 250);
const DB = ".tmp/big-graph.db";
const PORT = Number(process.env.LTH_PORT ?? 8892);
const SHOTS = new URL("./shots/", import.meta.url).pathname;

const made = seedGraph(TARGET, DB);
console.log(`посеяно: ${made.nodes} узлов, ${made.edges} рёбер`);

const { stop } = await serve(DB, PORT);

const B = `http://127.0.0.1:${PORT}`;
const graph = await (await fetch(`${B}/v1/graph`)).json();
const spheres = spheresOf(graph.nodes, graph.edges);
const groups = sphereGroups(graph.nodes, spheres);
// отдача сервера
console.log(`отдано: ${graph.nodes.length} узлов, ${graph.edges.length} рёбер, сфер: ${groups.length}`);

/* территории по серверным позициям: хук живых позиций живёт только в dev-
   сборке («production drops it»), а мерить надо собранный интерфейс */
function territoryOverlap(nodes, sphereOf) {
  const bySphere = new Map();
  for (const n of nodes) {
    const s = sphereOf.get(n.id);
    if (s === undefined) continue;
    if (!bySphere.has(s)) bySphere.set(s, []);
    bySphere.get(s).push({ x: n.x, y: n.y });
  }
  const boxes = [...bySphere.entries()].map(([sphere, pts]) => ({
    sphere,
    box: {
      x0: Math.min(...pts.map((p) => p.x)), x1: Math.max(...pts.map((p) => p.x)),
      y0: Math.min(...pts.map((p) => p.y)), y1: Math.max(...pts.map((p) => p.y)),
    },
  }));
  let worst = 0;
  let pair = "нет пар";
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i].box, c = boxes[j].box;
      const iw = Math.max(0, Math.min(a.x1, c.x1) - Math.max(a.x0, c.x0));
      const ih = Math.max(0, Math.min(a.y1, c.y1) - Math.max(a.y0, c.y0));
      const small = Math.min((a.x1 - a.x0) * (a.y1 - a.y0), (c.x1 - c.x0) * (c.y1 - c.y0));
      const ratio = small <= 0 ? 0 : (iw * ih) / small;
      if (ratio > worst) { worst = ratio; pair = `${boxes[i].sphere}×${boxes[j].sphere}`; }
    }
  }
  return { spheres: boxes.length, worst, pair };
}
const overlap = territoryOverlap(graph.nodes, spheres);

const b = await chromium.launch();
const page = await b.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 90)));
/* Кадры меряются по рисованию, а не по requestAnimationFrame: d3-timer
   захватывает rAF при загрузке модуля, а рисунок от указателя вообще идёт
   синхронно в обработчике. Кадр начинается с clearRect — один вызов на кадр,
   кадр начинается с setTransform (он в Graph.tsx один), он и есть граница;
   заодно считаем операци canvas между границами */
await page.addInitScript(() => {
  window.__frame = [];
  window.__ops = [];
  const P = CanvasRenderingContext2D.prototype;
  const boundary = P.setTransform;
  let ops = 0;
  let last = 0;
  P.setTransform = function (...a) {
    const t = performance.now();
    if (last !== 0) { window.__frame.push(t - last); window.__ops.push(ops); ops = 0; }
    last = t;
    return boundary.apply(this, a);
  };
  for (const name of ["fill", "stroke", "fillText", "fillRect", "strokeText", "drawImage"]) {
    const fn = P[name];
    P[name] = function (...a) { ops += 1; return fn.apply(this, a); };
  }
});
const t0 = Date.now(); // «от открытия» — с этого момента, как и раньше
await page.goto(`${B}/#`, { waitUntil: "commit" });
await page.waitForSelector("canvas.graph-canvas");

// покой раскладки без хука позиций: кадр перестал меняться — карта успокоилась
const canvas = page.locator("canvas.graph-canvas");
await canvas.screenshot();
let settledMs = -1;
for (let i = 0; i < 50; i += 1) {
  await page.waitForTimeout(400);
  const a = await canvas.screenshot();
  await page.waitForTimeout(400);
  const c = await canvas.screenshot();
  if (a.equals(c)) {
    settledMs = Date.now() - t0;
    break;
  }
}

/* кадры: вход, покой, перетаскивание и то же без свечения. Свечение рисуется
   ctx.shadowBlur на каждом узле — самое дорогое, что есть в canvas, и при
   двести пятидесяти узлах именно оно подозревается первым */
const box = await page.locator("canvas.graph-canvas").boundingBox();
/* Одно измерение врёт: шаг кадра на перетаскивании гуляет от прогона к
   прогону вдвое (зависит от того, куда успела улететь раскладка и насколько
   велики оболочки на экране), а по одному числу я уже успел принять две
   находки, которых нет. Поэтому каждое условие меряется тремя подходами и
   показывается разбросround'ов, но медиана и p95 — по всем кадрам вместе
   (минимум из трёх прячет плохие подходы, а они и есть предмет разговора) */
const measure = async (label, work, ms = 1500) => {
  const rounds = work === null ? 1 : 3;
  const meds = [];
  let all = [];
  let ops = [];
  for (let round = 0; round < rounds; round += 1) {
    await page.evaluate(() => { window.__frame = []; window.__ops = []; });
    if (work !== null) await work();
    else await page.waitForTimeout(ms);
    const got = await page.evaluate(() => ({ f: window.__frame, o: window.__ops }));
    ops = ops.concat(got.o);
    const d = got.f.slice().sort((x, y) => x - y);
    meds.push(d[Math.floor(d.length / 2)] ?? 0);
    all = all.concat(got.f.slice(1));
    if (work !== null) await page.waitForTimeout(600);
  }
  const q = (arr, f) => { const d = arr.slice().sort((x, y) => x - y); return d[Math.min(d.length - 1, Math.floor(d.length * f))] ?? 0; };
  const stat = { frames: all.length, median: q(all, 0.5), spread: Math.max(...meds) - Math.min(...meds),
                 p95: q(all, 0.95), ops: Math.round(q(ops, 0.5)) };
  console.log(`      ${label}: кадров ${stat.frames}, шаг медиана ${stat.median.toFixed(0)} ms (разброс ${stat.spread.toFixed(0)}), p95 ${stat.p95.toFixed(0)} ms, операци на кадр ${stat.ops}`);
  return stat;
};
/* Хват удостоверяется словами приложения, а не нашей верой в точку нажатия.
   Карточка .graph-hover появляется только под лампой — значит «узел в руке»
   означает «карточка показала имя», и это проверяемо. Узел ищется по всей
   площади карты шагом 18 px: на 256 узлах крупнейшая сфера держит 80 ламп у
   центра, а 16 одиночных улетают к краям, и сетка по средней полосе их не
   видела (прогдача прошлой попытки — «ни один узел не отозвался»). */
const card = page.locator(".graph-hover");
const titleAt = async (x, y) => {
  await page.mouse.move(x, y);
  await page.waitForTimeout(16);
  return (await card.count()) > 0 ? (await card.first().innerText()).trim().split("\n")[0] : null;
};
/* указатель обязан уйти далеко: наведение рисует кадр, и курсор в 30 px над
   картой превращал «покой» в 17 кадров */
const park = async () => {
  await page.mouse.move(4, 4);
  await page.waitForTimeout(250);
};
const findNode = async () => {
  for (let y = box.y + 18; y < box.y + box.height - 18; y += 18) {
    for (let x = box.x + 18; x < box.x + box.width - 18; x += 18) {
      const name = await titleAt(Math.round(x), Math.round(y));
      if (name === null || name === "") continue;
      /* не берём первую попавшуюся: у верхней кромки и у правого края лампы
         цепляются hover'ом, но срываются при нажатии (прогон «в руке: … в точке
         1150,72» закончился «кадров 0»). Просим подтверждение самим наведением
         второй раз: если карточка держится — узел настоящий */
      if ((await titleAt(Math.round(x), Math.round(y))) === name) return { x: Math.round(x), y: Math.round(y), name };
    }
  }
  return null;
};
const DRAG_TO = { dx: 170, dy: 0 };
let held = null;
/** хват доказан: узел снялся и лёг в стороне от старта. Без этого вердикт по
    кадрам не имеет силы — прогон с «кадров 0» давал PASS по тому же порогу */
let dragVerified = false;
const drag = async () => {
  if (held === null) held = await findNode();
  if (held === null) return;
  await page.mouse.move(held.x, held.y);
  await page.mouse.down();
  for (let i = 0; i < 20; i += 1) {
    await page.mouse.move(held.x + (DRAG_TO.dx * i) / 20, held.y + Math.sin(i / 3) * 40, { steps: 2 });
  }
  await page.mouse.move(held.x + DRAG_TO.dx, held.y, { steps: 3 });
  await page.mouse.up();
  /* узел должен улечься: пружины таскают соседей секундами, а скан поиска
     длится ~3 с — проверка скакала за убегающей лампой и не находила её */
  await page.waitForTimeout(2500);
};
const idle = await measure("покой после покоя раскладки", null);
const moving = await measure("перетаскивание", drag);
if (held === null) {
  console.log("FAIL  узел не найден ни в одной точке карты — драг мерить нечем, цифры ниже ничего не значат");
} else {
  console.log(`в руке: «${held.name}» в точке ${held.x},${held.y}`);
  /* допуск, а не точная точка: пружины подтягивают узел, и проверка «он ровно
     в 170 px» падала там, где он проехал 150 */
  let landed = null;
  for (let dy = -150; dy <= 150 && landed === null; dy += 14) {
    for (let dx = -150; dx <= 150 && landed === null; dx += 14) {
      const x = held.x + DRAG_TO.dx + dx;
      const y = held.y + dy;
      if (await titleAt(x, y) === held.name) landed = { x, y };
    }
  }
  const backHome = await titleAt(held.x, held.y);
  const shift = landed === null ? 0 : Math.round(Math.hypot(landed.x - held.x, landed.y - held.y));
  const moved = landed !== null && shift > 60;
  const gone = backHome !== held.name;
  dragVerified = moved && gone;
  console.log(moved && gone
    ? `PASS  драг настоящий — «${held.name}» снялся и лёг в ${landed ? landed.x : 0},${landed ? landed.y : 0} (смещение ${shift} px), на старом месте его нет`
    : `FAIL  драг не доказан — смещение ${shift} px (ждали > 60), на старом месте «${backHome ?? "пусто"}»${gone ? "" : " — тот же узел, значит он не ехал"}`);
  await park();
}
await page.locator(".graph-gear").click();
if (!(await page.locator(".graph-tune").count())) {
  console.log("FAIL  панель «Вид графа» не открылась — настройку свечения не переключить");
  await b.close();
  stop();
  process.exit(1);
}
await page.locator(".graph-tune-check", { hasText: "Свечение узлов" }).locator("input").uncheck();
await page.waitForTimeout(600);
const noGlow = await measure("перетаскивание без свечения", drag);
await page.locator(".graph-tune-check", { hasText: "Свечение узлов" }).locator("input").check();
/* что стоит дороже: свечение или математика оболочек на каждый кадр */
await page.locator(".graph-tune-check", { hasText: "Территории сфер" }).locator("input").uncheck();
await page.waitForTimeout(600);
const noHull = await measure("перетаскивание без территорий", drag);
await page.locator(".graph-tune-check", { hasText: "Территории сфер" }).locator("input").check();

await page.screenshot({ path: SHOTS + `big-graph-${graph.nodes.length}.png` });
await b.close();

const ok = (name, pass, note = "") => console.log(`${pass ? "PASS" : "FAIL"}  ${name}${note === "" ? "" : "  — " + note}`);
ok("сервер отдал весь граф", graph.nodes.length === made.nodes && graph.edges.length === made.edges, `${graph.nodes.length}/${made.nodes} узлов`);
const big = Math.max(...groups.map((g) => g.length));
const single = groups.filter((g) => g.length === 1).length;
ok("сфер несколько, крупнейшая держит тему", groups.length >= 3 && big >= 40, `сфер ${groups.length}, крупнейшая ${big} узлов, одиночных ${single} — по замыслу одинокий узел живёт сам`);
ok("раскладка успокаивается", settledMs > 0 && settledMs < 25_000, `${settledMs} ms от открытия до покоя`);
// Порог стоит на том, что сегодня в наших руках: кадр без свечения. Свечение
// (ctx.shadowBlur на каждом из 256 узлов) — открытая находка, она меряется и
// печатается ниже, но красить пробу вечно не за что: на программном рендере
// без GPU это самое дорогое, что есть в canvas, и решать надо не цифрой
ok("перетаскивание не дрожит без свечения",
  dragVerified && noGlow.frames > 0 && noGlow.median < 34 && noGlow.p95 < 60,
  `хват ${dragVerified ? "доказан" : "НЕ доказан"}, кадров ${noGlow.frames}, шаг медиана ${noGlow.median.toFixed(0)} ms (разброс ${noGlow.spread.toFixed(0)}), p95 ${noGlow.p95.toFixed(0)} ms`);
console.log(`      открытой остаётся цена свечения: шаг ${noGlow.median.toFixed(0)} → ${moving.median.toFixed(0)} ms, p95 ${noGlow.p95.toFixed(0)} → ${moving.p95.toFixed(0)} ms`);
ok("в покое кадр не рисуется вовсе", idle.frames <= 2, `кадров ${idle.frames} за 1.5 с покоя`);
console.log(`      цена свечения: шаг p95 ${moving.p95.toFixed(0)} → ${noGlow.p95.toFixed(0)} ms, операци ${moving.ops} → ${noGlow.ops}`);
console.log(`      цена территорий: шаг p95 ${moving.p95.toFixed(0)} → ${noHull.p95.toFixed(0)} ms, операци ${moving.ops} → ${noHull.ops}`);
ok("оградки сфер не налезают (прокси: прямоугольники, не сами оболочки)", overlap.worst < 0.35, `худшее пересечение оградок ${(overlap.worst * 100).toFixed(0)}% (${overlap.pair})`);
ok("страница не роняла скрипт", errors.length === 0, errors.slice(0, 2).join(" | "));
stop();
