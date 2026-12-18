// Большой граф: что видит карта, когда узлов не шесть, а двести пятьдесят.
// Фикстура сеется продуктами (upsertNode/linkNodes), сервер поднимается на своё
// базе, прогон крутит драг в настоящем окне и меряет: сколько сфер, сколько
// раскладка успокаивается, какие кадры на перетаскивании, налезают ли
// территории друг на друга.
//   node --experimental-strip-types ui-test/2026-12-10b/big-graph.mjs
//   NODES=400 node --experimental-strip-types ui-test/2026-12-10b/big-graph.mjs
import { spawn } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { chromium } from "playwright";
import { openDb, migrate, freshSession, upsertNode, linkNodes, linkContradiction } from "../../packages/data/src/index.ts";
import { sphereGroups, spheresOf } from "../../apps/ui/src/lib/spheres.ts";

const TARGET = Number(process.env.NODES ?? 250);
const DB = ".tmp/big-graph.db";
const PORT = Number(process.env.LTH_PORT ?? 8892);
const SHOTS = new URL("./shots/", import.meta.url).pathname;
const MIGRATIONS = new URL("../../packages/data/migrations", import.meta.url).pathname;

/* ── фикстура: уроки, которые действительно склеиваются в сферы ────────── */
function seed() {
  // следы прежнего прогона (сервер убит сигкиллом) — wal/shm переживают файл
  // базы и на свежей базе превращаются в SQLITE_IOERR
  for (const suffix of ["", "-wal", "-shm"]) {
    if (existsSync(DB + suffix)) rmSync(DB + suffix);
  }
  const db = openDb(DB);
  migrate(db, MIGRATIONS, DB);
  let t = Date.parse("2026-01-01T00:00:00Z");
  const clock = () => new Date((t += 1000));

  const words = ["алгоритмы", "структуры", "потоки", "память", "индексы", "кэш"];
  const lessons = 12;
  const perLesson = Math.max(4, Math.round((TARGET - 16) / lessons));
  const ids = [];
  for (let l = 0; l < lessons; l += 1) {
    const lesson = freshSession(db, `Урок ${l}`, clock); // узел ссылается на урок — без урока узла не бывает
    const row = [];
    for (let k = 0; k < perLesson; k += 1) {
      row.push(
        upsertNode(
          db,
          {
            title: `Тема ${l}-${k} — ${words[l % words.length]}`,
            summary: "короткое описание узла для big-graph",
            sessionId: lesson.id,
          },
          clock,
        ).id,
      );
    }
    // внутри урока — цепочка «требует»: она и рисует ядро сферы
    for (let k = 1; k < row.length; k += 1) {
      linkNodes(db, { from: row[k], to: row[k - 1], kind: "requires" }, clock);
    }
    ids.push(row);
  }
  // склейка соседних уроков: две и более сильных связи — одна территория;
  // на каждом четвёртом граница группы, чтобы сфер было несколько
  for (let l = 1; l < lessons; l += 1) {
    if (l % 4 === 0) continue;
    const a = ids[l - 1];
    const b = ids[l];
    linkNodes(db, { from: a[1], to: b[0], kind: "requires" }, clock);
    linkNodes(db, { from: a[2] ?? a[0], to: b[1], kind: "supports" }, clock);
  }
  const lonely = [];
  for (let k = 0; k < 10; k += 1) lonely.push(upsertNode(db, { title: `Одинокий узел ${k}` }, clock).id);
  for (let k = 0; k < 6; k += 1) {
    const aim = upsertNode(db, { title: `Цель ${k}`, kind: "aim" }, clock);
    linkNodes(db, { from: aim.id, to: ids[k][0], kind: "requires" }, clock);
  }
  for (let k = 0; k + 1 < lonely.length; k += 2) {
    linkContradiction(db, { from: lonely[k], to: lonely[k + 1], note: "спор фикстуры" }, clock);
  }
  const nodes = db.prepare("select count(*) as n from node").get().n;
  const edges = db.prepare("select count(*) as n from edge").get().n;
  db.close();
  return { nodes, edges };
}

const made = seed();
console.log(`посеяно: ${made.nodes} узлов, ${made.edges} рёбер`);

/* ── сервер на своей базе ─────────────────────────────────────────────── */
const server = spawn("node", ["--experimental-strip-types", "packages/server/src/dev.ts"], {
  // собранный интерфейс, не vite: мерить надо то, что уезжает в пакет
  env: { ...process.env, LTH_DB: DB, LTH_PORT: String(PORT), LTH_UI_DIST: "apps/ui/dist" },
  stdio: ["ignore", "ignore", "ignore"],
});
const stop = () => server.kill("SIGKILL");
process.on("exit", stop);
const up = async (ms) => {
  for (let i = 0; i < ms / 400; i += 1) {
    try {
      if ((await fetch(`http://127.0.0.1:${PORT}/health`)).ok) return true;
    } catch {
      /* окно ещё поднимает сервер */
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
};
if (!(await up(60_000))) {
  console.log("FAIL  сервер с большим графом не поднялся");
  process.exit(1);
}

const B = `http://127.0.0.1:${PORT}`;
const graph = await (await fetch(`${B}/v1/graph`)).json();
const spheres = spheresOf(graph.nodes, graph.edges);
const groups = sphereGroups(graph.nodes, spheres);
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
  const rounds = work === null ? [null] : [null, null, null];
  const meds = [];
  let all = [];
  let ops = [];
  for (const _r of rounds) {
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
const drag = async () => {
  await page.mouse.move(box.x + 400, box.y + 400);
  await page.mouse.down();
  for (let i = 0; i < 24; i += 1) {
    await page.mouse.move(box.x + 400 + i * 22, box.y + 400 + Math.sin(i / 3) * 70, { steps: 2 });
  }
  await page.mouse.up();
};
const idle = await measure("покой после покоя раскладки", null);
const moving = await measure("перетаскивание", drag);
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
ok("перетаскивание не дрожит без свечения", noGlow.median < 34 && noGlow.p95 < 60,
  `шаг медиана ${noGlow.median.toFixed(0)} ms (разброс ${noGlow.spread.toFixed(0)}), p95 ${noGlow.p95.toFixed(0)} ms`);
console.log(`      открытой остаётся цена свечения: шаг ${noGlow.median.toFixed(0)} → ${moving.median.toFixed(0)} ms, p95 ${noGlow.p95.toFixed(0)} → ${moving.p95.toFixed(0)} ms`);
ok("в покое кадр не рисуется вовсе", idle.frames <= 2, `кадров ${idle.frames} за 1.5 с покоя`);
console.log(`      цена свечения: шаг p95 ${moving.p95.toFixed(0)} → ${noGlow.p95.toFixed(0)} ms, операци ${moving.ops} → ${noGlow.ops}`);
console.log(`      цена территорий: шаг p95 ${moving.p95.toFixed(0)} → ${noHull.p95.toFixed(0)} ms, операци ${moving.ops} → ${noHull.ops}`);
ok("оградки сфер не налезают (прокси: прямоугольники, не сами оболочки)", overlap.worst < 0.35, `худшее пересечение оградок ${(overlap.worst * 100).toFixed(0)}% (${overlap.pair})`);
ok("страница не роняла скрипт", errors.length === 0, errors.slice(0, 2).join(" | "));
stop();
