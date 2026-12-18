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

const t0 = Date.now();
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
const measure = async (label, work, ms = 1500) => {
  await page.evaluate(() => {
    window.__fps = [];
    const tick = () => {
      window.__fps.push(performance.now());
      window.__raf = requestAnimationFrame(tick);
    };
    window.__raf = requestAnimationFrame(tick);
  });
  if (work !== null) await work();
  else await page.waitForTimeout(ms);
  const stat = await page.evaluate(() => {
    cancelAnimationFrame(window.__raf);
    const t = window.__fps;
    const dt = [];
    for (let i = 1; i < t.length; i += 1) dt.push(t[i] - t[i - 1]);
    dt.sort((x, y) => x - y);
    return { frames: t.length, median: dt[Math.floor(dt.length / 2)] ?? 0, p95: dt[Math.floor(dt.length * 0.95)] ?? 0 };
  });
  console.log(`      ${label}: медиана ${stat.median.toFixed(1)} ms, p95 ${stat.p95.toFixed(1)} ms, кадров ${stat.frames}`);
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

await page.screenshot({ path: SHOTS + `big-graph-${graph.nodes.length}.png` });
await b.close();

const ok = (name, pass, note = "") => console.log(`${pass ? "PASS" : "FAIL"}  ${name}${note === "" ? "" : "  — " + note}`);
ok("сервер отдал весь граф", graph.nodes.length === made.nodes && graph.edges.length === made.edges, `${graph.nodes.length}/${made.nodes} узлов`);
const big = Math.max(...groups.map((g) => g.length));
const single = groups.filter((g) => g.length === 1).length;
ok("сфер несколько, крупнейшая держит тему", groups.length >= 3 && big >= 40, `сфер ${groups.length}, крупнейшая ${big} узлов, одиночных ${single} — по замыслу одинокий узел живёт сам`);
ok("раскладка успокаивается", settledMs > 0 && settledMs < 25_000, `${settledMs} ms от открытия до покоя`);
ok("перетаскивание не дрожит", moving.median > 0 && moving.median < 34 && moving.p95 < 60, `медиана ${moving.median.toFixed(1)} ms, p95 ${moving.p95.toFixed(1)} ms`);
ok("кадры в покое не жгут кадр", idle.median < 20, `медиана ${idle.median.toFixed(1)} ms`);
console.log(`      свечение стоит ${(moving.median - noGlow.median).toFixed(1)} ms кадра на ${graph.nodes.length} узлах`);
ok("оградки сфер не налезают (прокси: прямоугольники, не сами оболочки)", overlap.worst < 0.35, `худшее пересечение оградок ${(overlap.worst * 100).toFixed(0)}% (${overlap.pair})`);
ok("страница не роняла скрипт", errors.length === 0, errors.slice(0, 2).join(" | "));
stop();
