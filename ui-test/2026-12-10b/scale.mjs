// Увеличенный интерфейс не имеет права разъезжаться с картой.
//
// Масштаб — это `html{zoom}`, и он множит визуальные пиксели: координаты
// указателя и getBoundingClientRect приходят умноженными, а карта рисуется и
// раскладывается в CSS-пикселях элемента. Graph переводит указатель обратно,
// и проба меряет именно этот перевод — по DOM, которыйProduction-сборке виден:
//
//   • `.graph-hover` — подсказка узла под курсором. Её координаты Graph берёт
//     из того же пересчёта; без него подсказка уезжает от курсора на
//     (масштаб − 1) × расстояние до начала координат;
//   • клик туда же обязан открыть панель того же узла.
//
// Где лампа нарисована — проба не угадывает по пикселям: подпись узла белее
// самой лампы, и по яркости лампа не находится (проверяли). Замер идёт от
// указателя: приложение само говорит, что под ним, и показывает, где оно
// думает. Движение узла за пальцем (тот же пересчёт в pointermove) проба не
// меряет — во время перетаскивания подсказка не обновляется, в проде смотреть
// не на что.
//
//   make ui && node ui-test/2026-12-10b/scale.mjs

import { chromium } from "playwright";
import { seedGraph, serve } from "./fixture.mjs";

const PORT = Number(process.env.PORT ?? 8895);
const DB = process.env.DB ?? ".tmp/scale.db";
const B = `http://127.0.0.1:${PORT}`;

seedGraph(40, DB);
const { stop } = await serve(DB, PORT);

const b = await chromium.launch();
const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === "" ? "" : `  — ${detail}`}`);
};

/** Что приложение говорит под курсором: подсказка узла и её адрес в DOM. */
const underCursor = () => {
  const tip = document.querySelector(".graph-hover");
  if (tip === null) return null;
  const r = tip.getBoundingClientRect();
  return { title: (tip.textContent ?? "").trim().slice(0, 40), left: r.left, top: r.top, width: r.width };
};

/** Спираль от середины карты: первая точка, где приложение признало узел. */
async function findNode(page, box) {
  const cx = box.left + box.width / 2;
  const cy = box.top + box.height / 2;
  for (let r = Math.round(Math.min(box.width, box.height) / 4); r <= Math.min(box.width, box.height) / 2; r += 18) {
    const steps = Math.max(8, Math.round((2 * Math.PI * r) / 18));
    for (let a = 0; a < steps; a += 1) {
      const x = cx + r * Math.cos((a / steps) * 2 * Math.PI);
      const y = cy + r * Math.sin((a / steps) * 2 * Math.PI);
      if (x < box.left + 60 || x > box.left + box.width - 60 || y < box.top + 60 || y > box.top + box.height - 60) {
        continue;
      }
      await page.mouse.move(x, y);
      const seen = await page.evaluate(underCursor);
      if (seen !== null) return { x, y, seen };
    }
  }
  return null;
}

for (const cfg of [
  { scale: 100, text: 100, expectBody: "14px" },
  { scale: 140, text: 125, expectBody: "18px" },
]) {
  const page = await b.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(
    (a) => window.localStorage.setItem("lth.appearance", JSON.stringify({ ...a, compact: false, overrides: {} })),
    cfg,
  );
  await page.goto(`${B}/#`, { waitUntil: "commit" });
  await page.waitForSelector("canvas.graph-canvas");
  // карта молчит, когда мир остыл: два одинаковых снимка подряд = тишина
  let shot = 0;
  for (let i = 0; i < 70; i += 1) {
    await page.waitForTimeout(500);
    const now = await page.evaluate(() => {
      const c = /** @type {HTMLCanvasElement} */ (document.querySelector("canvas.graph-canvas"));
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      let sum = 0;
      for (let k = 0; k < d.length; k += 4001) sum += d[k];
      return sum;
    });
    if (now === shot && now !== 0) break;
    shot = now;
  }

  const geo = await page.evaluate(() => {
    const c = /** @type {HTMLCanvasElement} */ (document.querySelector("canvas.graph-canvas"));
    const r = c.getBoundingClientRect();
    return {
      z: r.width / c.clientWidth,
      body: getComputedStyle(document.documentElement).getPropertyValue("--fs-body").trim(),
      box: { left: r.left, top: r.top, width: r.width, height: r.height },
    };
  });
  check(
    `${cfg.scale}%: интерфейс множится`,
    Math.abs(geo.z - cfg.scale / 100) < 0.02,
    `множитель canvas ${geo.z.toFixed(3)}, ждали ${cfg.scale / 100}`,
  );
  check(`${cfg.scale}%: текст урока вырос`, geo.body === cfg.expectBody, `--fs-body ${geo.body}, ждали ${cfg.expectBody}`);

  const found = await findNode(page, geo.box);
  if (found === null) {
    check(`${cfg.scale}%: на карте найден узел под указателем`, false, "спираль ничего не дала");
    await page.close();
    continue;
  }
  // Graph вешает подсказку в 12 собственных пикселях от указателя: на экране
  // это 12 × масштаб. Расхождение — и есть ошибка пересчёта.
  const dx = found.seen.left - (found.x + 12 * geo.z);
  const dy = found.seen.top - (found.y + 12 * geo.z);
  const drift = Math.hypot(dx, dy);
  check(
    `${cfg.scale}%: подсказка узла сидит под указателем`,
    drift <= 4,
    `съехала на ${drift.toFixed(1)} px (указатель в ${Math.round(found.x)},${Math.round(found.y)}, подсказка в ${Math.round(found.seen.left)},${Math.round(found.seen.top)}, узел «${found.seen.title}»)`,
  );

  await page.mouse.click(found.x, found.y);
  await page.waitForSelector(".node-panel", { timeout: 2500 }).catch(() => {});
  const open = await page.locator(".node-panel").count();
  const title = open > 0 ? (await page.locator(".node-panel-head").first().innerText()).split("\n")[0] : "";
  check(
    `${cfg.scale}%: клик туда же открывает панель того же узла`,
    open > 0 && title.includes(found.seen.title.split(" ")[0]),
    `подсказка «${found.seen.title}», панель «${title}»`,
  );
  await page.close();
}

await b.close();
stop();
const failed = results.filter((r) => !r.ok);
console.log(failed.length === 0 ? "\nитог: масштаб не разъезжается с картой" : `\nитог: ${failed.length} провал(а)`);
process.exit(failed.length === 0 ? 0 : 1);
