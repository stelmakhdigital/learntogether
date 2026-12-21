/**
 * Где время при перетаскивании узла.
 *
 * Проба большого графа меряет ШАГ (медиана 1 ms, p95 ~180 ms) и не говорит,
 * что именно ест кадр. Здесь считаются вызовы, которые подозрительно дороги:
 * getComputedStyle (стиль = перечитать каскад), measureText (раскладка текста),
 * getImageData и т.п. — и сколько времени они занимают сами по себе. Счёт
 * ведётся на кадр (граница кадра — setTransform основного холста), поэтому
 * видно не «всего за прогон», а «на кадр при драге».
 *
 *   node --experimental-strip-types ui-test/2026-12-10b/drag-cost.mjs
 */
import { chromium } from "playwright";
import { existsSync, unlinkSync } from "node:fs";
import { seedGraph, serve } from "./fixture.mjs";

const TARGET = Number(process.env.NODES ?? 256);
const DB = ".tmp/drag-cost.db";
const PORT = Number(process.env.LTH_PORT ?? 8824);
for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) if (existsSync(f)) unlinkSync(f);
seedGraph(TARGET, DB);
const { stop } = await serve(DB, PORT);

const b = await chromium.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const page = await b.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(60000);
try {
  await page.addInitScript(() => {
    /* Только счётчик стилей: обёртки над прототипом canvas ломают самое
       рисование, и проба начинает мерить собственное исключение. */
    window.__c = { cs: 0, cs_ms: 0 };
    const gcs = window.getComputedStyle;
    window.getComputedStyle = function (...a) {
      const t0 = performance.now();
      const r = gcs.apply(window, a);
      window.__c.cs_ms += performance.now() - t0;
      window.__c.cs += 1;
      return r;
    };
  });
  await page.goto(`http://127.0.0.1:${PORT}/#/map`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".graph-canvas", { state: "visible", timeout: 30000 });
  await page.waitForTimeout(12000); // раскладка успокаивается

  const box = await (await page.locator(".graph-canvas").boundingBox());
  // узел ищется карточкой наведения: она появляется только под лампой
  const card = page.locator(".graph-hover");
  let grab = null;
  for (let y = box.y + 20; y < box.y + box.height - 20 && grab === null; y += 24) {
    for (let x = box.x + 20; x < box.x + box.width - 20; x += 24) {
      await page.mouse.move(Math.round(x), Math.round(y));
      await page.waitForTimeout(30);
      if ((await card.count()) > 0) {
        grab = { x: Math.round(x), y: Math.round(y) };
        break;
      }
    }
  }
  if (grab === null) {
    const diag = await page.evaluate(() => {
      const c = document.querySelector(".graph-canvas");
      const w = document.querySelector(".graph-wrap");
      const r = c.getBoundingClientRect();
      const hits = {};
      for (let y = r.y + 40; y < r.y + r.height - 40; y += 60) {
        for (let x = r.x + 40; x < r.x + r.width - 40; x += 60) {
          const top = document.elementsFromPoint(x, y)[0];
          const key = top === c ? "canvas" : `${top.tagName.toLowerCase()}.${(top.className || "").toString().split(" ")[0]}`;
          hits[key] = (hits[key] ?? 0) + 1;
        }
      }
      return {
        hits,
        canvas: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
        wrap: w ? { w: Math.round(w.getBoundingClientRect().width), h: Math.round(w.getBoundingClientRect().height) } : null,
        canvases: document.querySelectorAll("canvas").length,
        hoverNodes: document.querySelectorAll(".graph-hover").length,
        sheet: document.querySelectorAll(".sheet").length,
      };
    });
    console.log("FAIL узел не найден. Диагностика:", JSON.stringify(diag, null, 1));
    process.exit(1);
  }
  await page.mouse.move(4, 4);
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    window.__c = { frames: 0, cs: 0, cs_ms: 0, mt: 0, mt_ms: 0, fr: 0, frames_ms: [] };
  });

  /* Профиль процессора: где именно кадр стоит сотни миллисекунд. Снимается
     через CDP и не трогает рисование (в отличие от обёрток над прототипом
     canvas, которые ломали прогон). */
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
  await cdp.send("Profiler.start");
  const t0 = Date.now();
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  for (let i = 0; i < 20; i += 1) {
    await page.mouse.move(grab.x + i * 10, grab.y + Math.sin(i / 3) * 40, { steps: 2 });
  }
  await page.mouse.up();
  const wall = Date.now() - t0;
  const { profile } = await cdp.send("Profiler.stop");
  const self = new Map();
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const total = profile.samples.length;
  for (const id of profile.samples) {
    const n = byId.get(id);
    if (n === undefined) continue;
    const f = n.callFrame;
    const key = `${f.functionName || "(аноним)"} ← ${(f.url || "").split("/").pop()}:${f.lineNumber + 1}`;
    self.set(key, (self.get(key) ?? 0) + 1);
  }
  console.log("где кадр ест время (доля сэмплов):");
  for (const [k, v] of [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)) {
    console.log(`  ${((v / total) * 100).toFixed(1)}%  ${k}`);
  }
  const c = await page.evaluate(() => window.__c);
  console.log(`драг: ${wall} ms стенного времени`);
  console.log(`стилей: getComputedStyle ${c.cs} вызовов за драг (${(c.cs / (wall / 1000)).toFixed(0)} в секунду), ${c.cs_ms.toFixed(0)} ms внутри чтения стилей — ${((c.cs_ms / wall) * 100).toFixed(0)}% стенного времени`);
} finally {
  await b.close();
  stop();
}
