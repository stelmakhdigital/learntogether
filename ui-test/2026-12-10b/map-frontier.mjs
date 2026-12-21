// Граница понимания на карте. Проверяется не «видно же», а двумя A/B:
// 1) тусклое поле нетронутых узлов обязано двигать среднюю яркость карты;
// 2) кольцо спотыкания обязано давать красные пиксели, которые уходят, когда
//    противоречие разрешено. Легенда при этом говорит те же числа словами.
//   node ui-test/2026-12-10b/map-frontier.mjs
import { existsSync, rmSync } from "node:fs";
import { chromium } from "playwright";
import { openDb, migrate, freshSession, ensureLesson, upsertNode, linkNodes } from "../../packages/data/src/index.ts";
import { serve } from "./fixture.mjs";

const DB = ".tmp/map-frontier.db";
const PORT = 8813;
const MIGRATIONS = new URL("../../packages/data/migrations", import.meta.url).pathname;

for (const suffix of ["", "-wal", "-shm"]) if (existsSync(DB + suffix)) rmSync(DB + suffix);
let db = openDb(DB);
migrate(db, MIGRATIONS, DB);
const lesson = freshSession(db, "Карта границы");
ensureLesson(db, lesson.id);
const id = {};
const add = (slug, rating) => {
  const node = upsertNode(db, { title: `Узел ${slug}`, summary: "фикстура границы понимания", sessionId: lesson.id });
  if (rating > 0) db.prepare("update node set rating = ?, due_at = datetime('now', '+3 day') where id = ?").run(rating, node.id);
  id[slug] = node.id;
};
add("derzhim-1", 4);
add("derzhim-2", 3);
add("derzhim-3", 5);
add("ne-tronut-1", 0);
add("ne-tronut-2", 0);
add("spotyknul", 3);
linkNodes(db, { from: id.spotyknul, to: id["derzhim-1"], kind: "contradicts", note: "ученик держит одно, подтверждает другое" });
db.close();

const { stop } = await serve(DB, PORT);
const t = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });

const openMap = async () => {
  // goto на тот же hash — переход по документу, данные остались в памяти
  // страницы: только перезагрузка действительно читает базу заново
  await p.goto(`http://127.0.0.1:${PORT}/#`, { waitUntil: "commit" });
  await p.reload({ waitUntil: "commit" });
  await t(2200);
  await p.getByText("Граф", { exact: false }).first().click();
  // камера должна успокоиться: иначе сравниваем пиксели двух разных кадров
  await t(4200);
};
/* Средняя яркость всей карты — плохая мера: два тусклых диска тонут в фоне.
 * Меряем следом: карта режется на ячейки 24×24, сравниваем среднюю яркость
 * ячеек между кадрами. Сетка приезжает в прогон, потому что между замерами
 * страница перезагружается и в памяти страницы хранить нечего. */
const CELL = 24;
const measure = () =>
  p.evaluate(
    (cell) => {
      /* Узлы, кольца и тусклое поле живут на холсте карты. Брать «самый
         большой холст» нельзя: с этого раунда их два одинакового размера
         (карта и слой территорий), а выбор среди равных неустойчив — проба
         читала слой областей и не находила того, чего там от природы нет. */
      const canvas = document.querySelector(".graph-canvas")
        ?? [...document.querySelectorAll("canvas")].sort(
          (a, c) => c.clientWidth * c.clientHeight - a.clientWidth * a.clientHeight,
        )[0];
      if (canvas === undefined) return null;
      const ctx = canvas.getContext("2d");
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const scale = canvas.clientWidth === 0 ? 1 : canvas.width / canvas.clientWidth;
      const cols = Math.max(1, Math.floor(canvas.width / (cell * scale)));
      const rows = Math.max(1, Math.floor(canvas.height / (cell * scale)));
      const grid = new Array(cols * rows).fill(0);
      const count = new Array(cols * rows).fill(0);
      let sum = 0;
      let red = 0;
      for (let y = 0; y < canvas.height; y += 2) {
        for (let x = 0; x < canvas.width; x += 2) {
          const i = (y * canvas.width + x) * 4;
          const l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
          sum += l;
          if (data[i] > 150 && data[i] - data[i + 1] > 45 && data[i] - data[i + 2] > 45) red += 1;
          const c = Math.min(cols - 1, Math.floor(x / (cell * scale)));
          const r = Math.min(rows - 1, Math.floor(y / (cell * scale)));
          grid[r * cols + c] += l;
          count[r * cols + c] += 1;
        }
      }
      return {
        яркость: sum / (Math.ceil(canvas.height / 2) * Math.ceil(canvas.width / 2)),
        красных: red,
        cols,
        rows,
        сетка: grid.map((v, i) => (count[i] === 0 ? 0 : v / count[i])),
        слов: document.querySelector(".graph-frontier-count")?.textContent ?? null,
      };
    },
    CELL,
  );

const след = (before, after) => {
  if (before === null || after === null) return { изменилось: 0, светлее: 0, сдвиг: 0 };
  if (before.cols !== after.cols || before.rows !== after.rows) return { изменилось: -1, светлее: 0, сдвиг: 0 };
  let changed = 0;
  let brighter = 0;
  let delta = 0;
  for (let i = 0; i < after.сетка.length; i += 1) {
    const d = after.сетка[i] - before.сетка[i];
    if (Math.abs(d) > 6) {
      changed += 1;
      if (d > 0) brighter += 1;
      delta += d;
    }
  }
  return { изменилось: changed, светлее: brighter, сдвиг: changed === 0 ? 0 : delta / changed };
};

await openMap();
const a = await measure();
await p.locator(".map-notes summary").click().catch(() => {});
await t(400);
const legend = await p.evaluate(() => document.querySelector(".graph-frontier")?.textContent ?? "");
await p.screenshot({ path: ".tmp/map-frontier.png" });

// все узлы становятся держимыми: тусклое поле обязано посветлеть
db = openDb(DB);
db.prepare("update node set rating = 4, due_at = datetime('now', '+3 day')").run();
db.close();
await openMap();
const bright = await measure();

// спор разрешён: красное кольцо обязано уйти
db = openDb(DB);
db.prepare("update edge set resolved_at = datetime('now'), resolved_seq = 1 where kind = 'contradicts'").run();
db.close();
await openMap();
const settled = await measure();

const heldFootprint = след(a, bright);
const clashFootprint = след(bright, settled);
console.log(JSON.stringify({
  с_пробелом: { ...a, сетка: undefined },
  всё_держится: { ...bright, сетка: undefined },
  спор_решён: { ...settled, сетка: undefined },
  след_тусклости: heldFootprint,
  след_кольца: clashFootprint,
}, null, 1));
console.log("легенда:", JSON.stringify(legend.trim()));
await b.close();
stop();

const fail = [];
if (a === null || bright === null || settled === null) fail.push("холста карты нет");
else {
  /* Пороги взяты из механизма, а не из последнего кадра: два нетронутых узла
     с подписями — это минимум четыре ячейки 24px, и все они обязаны светлеть;
     кольцо спотыкания — минимум восемь ячеек и минус красные пиксели после
     разрешения спора. */
  if (!(heldFootprint.изменилось >= 4)) fail.push(`тусклое поле не оставило следа: ячеек изменилось ${heldFootprint.изменилось}`);
  /* Часть ячеек темнеет по честной причине: у держимого узла радиус растёт с
     рейтингом, и подписи заново делят место. Поэтому проверяем majority и
     общий сдвиг яркости, а не «все ячейки только светлеют». */
  if (!(heldFootprint.светлее / Math.max(heldFootprint.изменилось, 1) >= 0.6))
    fail.push(`нетронутые узлы не тусклее держимых: светлеющих ${heldFootprint.светлее} из ${heldFootprint.изменилось}`);
  if (!(heldFootprint.сдвиг > 5)) fail.push(`карта не светлеет без тусклого поля: средний сдвиг ${heldFootprint.сдвиг.toFixed(1)}`);
  if (!(clashFootprint.изменилось >= 8)) fail.push(`кольцо спотыкания не оставило следа: ячеек ${clashFootprint.изменилось}`);
  if (!(a.красных >= 60)) fail.push(`кольцо спотыкания не нарисовано: ${a.красных} красных пикселей`);
  if (!(settled.красных < a.красных - 30)) fail.push(`разрешённый спор не убрал кольцо: ${a.красных} → ${settled.красных}`);
}
/* Открытый спор помечает обе стороны: узел, который держат карточкой, тоже
   стоит на спорном — значит «тут ошибка» у него честное, а не украденное. */
for (const [word, want] of [["держится", 2], ["с открытым противоречием", 2], ["не тронуто", 2]]) {
  const hit = new RegExp(String(want) + "\\s+" + word).test(legend);
  if (!hit) fail.push(`легенда не называет «${want} ${word}»`);
}
for (const word of ["держу", "тут ошибка", "не тронут"]) if (!legend.includes(word)) fail.push(`легенда молчит про «${word}»`);
if (fail.length > 0) {
  console.log("FAIL\n " + fail.join("\n "));
  process.exit(1);
}
console.log("OK   граница на карте: тусклое поле двигает яркость, кольцо спотыкания рисуется и уходит, числа названы");
