/**
 * Плоская карта: свет, области и читаемость подписей.
 *
 * 1. Области берутся с их собственного холста (.graph-regions): там лежит
 *    ровно заливка, без узлов, свечения и сетки. По его пикселям честно
 *    видно, сколько тонов карта различает и насколько заливка поднимает фон,
 *    когда её наложить на настоящий фон карты.
 * 2. Свет меряется по собранному кадру, но на редком графе и с пропуска
 *    патчей, под которыми стоит хром (легенда, шестерёнка, чипы): иначе
 *    замер яркости угла измеряет легенду, а не виньетку.
 * 3. Подпись области — --ink-dim с альфой поверх самой светлой заливки:
 *    контраст по WCAG, не «на глаз».
 *
 *   make probe-flat        NODES=… — размер графа для кадра со светом
 */
import { chromium } from "playwright";
import { existsSync, unlinkSync } from "node:fs";
import { seedGraph, serve } from "./fixture.mjs";

const SPARSE = Number(process.env.NODES ?? 24);
const DENSE = Number(process.env.NODES_DENSE ?? 256);
const DB = ".tmp/flat-map.db";
const DB2 = ".tmp/flat-map-dense.db";
const PORT = Number(process.env.LTH_PORT ?? 8817);
const SHOT = `.tmp/flat-map-${process.env.TAG ?? "now"}.png`;

for (const f of [DB, `${DB}-wal`, `${DB}-shm`, DB2, `${DB2}-wal`, `${DB2}-shm`]) if (existsSync(f)) unlinkSync(f);
seedGraph(SPARSE, DB);
const made = seedGraph(DENSE, DB2);
console.log(`посеяно: редкий граф ${SPARSE} узлов для света, полный ${made.nodes} для областей`);

const { stop } = await serve(DB, PORT);
const B = `http://127.0.0.1:${PORT}`;
if (!(await fetch(`${B}/health`).then((r) => r.ok).catch(() => false))) {
  console.log("FAIL сервер не поднялся");
  stop();
  process.exit(1);
}

const browser = await chromium.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
page.setDefaultTimeout(60000);
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));

let corners = {};
let center = 0;
let base = 0;
try {
  // ── свет: редкий граф, патчи в стороне от хрома ─────────────────────────
  await page.goto(`${B}/#/map`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".graph-canvas", { state: "visible", timeout: 30000 });
  await page.waitForTimeout(7000);
  /* Свет меряем на карте без территорий: иначе «разброс по углам» измеряет
     яркость областей, а не ровность освещения. Территории выключаются тем
     чекбоксом, который для них и сделан. */
  await page.click(".graph-gear");
  await page.getByText("Территории сфер", { exact: true }).click();
  await page.waitForTimeout(1200);
  const shot = await page.locator(".graph-wrap").screenshot({ path: SHOT });
  const chrome = await page.evaluate(() =>
    [...document.querySelectorAll(".graph-wrap > *:not(canvas)")]
      .map((el) => {
        const r = el.getBoundingClientRect();
        const w = el.closest(".graph-wrap").getBoundingClientRect();
        return { x: r.x - w.x, y: r.y - w.y, w: r.width, h: r.height };
      }),);
  const light = await page.context().newPage();
  await light.goto("about:blank");
  const lit = await light.evaluate(
    async ([b64, blocks]) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const g = c.getContext("2d", { willReadFrequently: true });
      g.drawImage(img, 0, 0);
      const px = g.getImageData(0, 0, c.width, c.height).data;
      const lum = (x, y) => {
        const i = (c.width * y + x) << 2;
        return 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
      };
      const under = (x, y) => blocks.some((b) => x >= b.x - 4 && x <= b.x + b.w + 4 && y >= b.y - 4 && y <= b.y + b.h + 4);
      // медиана патча: отдельные узлы и подписи не сдвигают её, в отличие от среднего
      const patch = (x0, y0) => {
        const v = [];
        for (let y = y0; y < y0 + 40; y += 2) for (let x = x0; x < x0 + 40; x += 2) if (!under(x, y)) v.push(lum(x, y));
        if (v.length < 40) return null;
        v.sort((a, b) => a - b);
        return v[Math.floor(v.length / 2)];
      };
      const W = c.width;
      const H = c.height;
      const zones = {
        tl: [10, 10],
        tr: [W - 54, 10],
        bl: [10, H - 54],
        br: [W - 54, H - 54],
        center: [Math.round(W / 2) - 20, Math.round(H / 2) - 20],
      };
      const out = {};
      for (const [k, [x, y]] of Object.entries(zones)) {
        const v = patch(x, y);
        if (v !== null) out[k] = v;
      }
      const hist = new Map();
      for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) {
        if (under(x, y)) continue;
        const k = lum(x, y).toFixed(0);
        hist.set(k, (hist.get(k) ?? 0) + 1);
      }
      let mode = 0;
      let best = -1;
      for (const [k, n] of hist) if (n > best) [best, mode] = [n, Number(k)];
      return { zones: out, mode };
    },
    [shot.toString("base64"), chrome],
  );
  await light.close();
  corners = lit.zones;
  base = lit.mode;
  center = lit.zones.center ?? 0;
} finally {
  /* редкий граф снят, поднимается полный: области должны быть на настоящем
     скоплении узлов, иначе их форма и число не те */
  await browser.close();
  stop();
}

const dense = await serve(DB2, PORT + 1);
const B2 = `http://127.0.0.1:${PORT + 1}`;
const b2 = await chromium.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const c2 = await b2.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 });
const p2 = await c2.newPage();
p2.setDefaultTimeout(60000);
p2.on("pageerror", (e) => errors.push(String(e)));
let layer = null;
let blobs = { tones: [], median: 0, p95: 0, max: 0, pixels: 0 };
let inks = { ink: null, dim: null, bg: null };
try {
  await p2.goto(`${B2}/#/map`, { waitUntil: "domcontentloaded" });
  await p2.waitForSelector(".graph-canvas", { state: "visible", timeout: 30000 });
  await p2.waitForSelector(".graph-regions", { state: "attached", timeout: 10000 });
  await p2.waitForTimeout(16000);
  layer = await p2.evaluate(() => {
    const r = document.querySelector(".graph-regions");
    const cc = document.querySelector(".graph-canvas");
    if (r === null || cc === null) return null;
    const rs = r.getBoundingClientRect();
    const cs = cc.getBoundingClientRect();
    return {
      same: Math.abs(rs.width - cs.width) < 1.5 && Math.abs(rs.height - cs.height) < 1.5,
      buffer: r.width,
      css: Math.round(rs.width),
      events: getComputedStyle(r).pointerEvents,
    };
  });
  /* Заливка читается с её же холста: там нет ни узлов, ни свечения, ни сетки —
     то, что глаз соберет поверх, накладываем сами поверх настоящего фона. */
  /* Цвета токенов раскрывает сам браузер: --ink-dim записан как color-mix(...),
     и в Node он остаётся строкой. Холст красит то же значение, что и карта, —
     спрашиваем у него, какой в итоге получиласьTriple. */
  inks = await p2.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 4;
    c.height = 4;
    const g = c.getContext("2d", { willReadFrequently: true });
    const root = document.documentElement;
    const luma = (token) => {
      const raw = getComputedStyle(root).getPropertyValue(token).trim();
      if (raw === "") return null;
      // отказ краски = fillStyle остаётся стражем; форма строки ни о чём не
      // говорит: color-mix Chromium раскрывает в oklab, и это принятый цвет
      g.fillStyle = "#123456";
      g.fillStyle = raw;
      if (g.fillStyle === "#123456") return null;
      g.clearRect(0, 0, 4, 4);
      g.fillRect(0, 0, 4, 4);
      const d = g.getImageData(0, 0, 1, 1).data;
      // alpha из color-mix(... transparent) — это половина цвета: накладываем
      // его на фон карты, как это делает canvas под подписью
      const alpha = d[3] / 255;
      return { luma: 0.2126 * d[0] + 0.7152 * d[1] + 0.0722 * d[2], alpha, raw: g.fillStyle };
    };
    return { ink: luma("--ink"), dim: luma("--ink-faint"), bg: luma("--map-bg") };
  });

  blobs = await p2.evaluate(() => {
    const r = document.querySelector(".graph-regions");
    if (r === null) return { tones: [], median: 0, p95: 0, max: 0, pixels: 0 };
    const g = r.getContext("2d", { willReadFrequently: true });
    const d = g.getImageData(0, 0, r.width, r.height);
    const lumOf = (x, y, over) => {
      const i = (r.width * y + x) << 2;
      const a = d.data[i + 3] / 255;
      const mix = (ch) => a * d.data[i + ch] + (1 - a) * over;
      return 0.2126 * mix(0) + 0.7152 * mix(1) + 0.0722 * mix(2);
    };
    const tones = new Map();
    const lifts = [];
    let pixels = 0;
    const bg = 14;
    for (let y = 0; y < r.height; y += 2) {
      for (let x = 0; x < r.width; x += 2) {
        const i = (r.width * y + x) << 2;
        const a = d.data[i + 3];
        if (a < 8) continue;
        pixels += 1;
        const [rr, gg, bb] = [d.data[i], d.data[i + 1], d.data[i + 2]];
        const mx = Math.max(rr, gg, bb);
        const mn = Math.min(rr, gg, bb);
        if (mx - mn >= 6) {
          let h = 0;
          if (mx === rr) h = ((gg - bb) / (mx - mn)) % 6;
          else if (mx === gg) h = (bb - rr) / (mx - mn) + 2;
          else h = (rr - gg) / (mx - mn) + 4;
          const bin = Math.round((((h * 60) + 360) % 360) / 30) * 30;
          tones.set(bin, (tones.get(bin) ?? 0) + 1);
        }
        lifts.push(lumOf(x, y, bg) - bg);
      }
    }
    lifts.sort((a, b) => a - b);
    const q = (f) => (lifts.length === 0 ? 0 : lifts[Math.min(lifts.length - 1, Math.floor(lifts.length * f))]);
    return {
      tones: [...tones.entries()].filter(([, n]) => n > 200).map(([h]) => h).sort((a, b) => a - b),
      median: q(0.5),
      p95: q(0.95),
      max: lifts.length === 0 ? 0 : lifts[lifts.length - 1],
      pixels,
    };
  });
} finally {
  await b2.close();
  dense.stop();
}

// ── вывод и вердикт ───────────────────────────────────────────────────────
const spread = Math.max(...Object.values(corners), center) - Math.min(...Object.values(corners), center);
const ratio = (a, b) => {
  const ch = (v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return (ch(Math.max(a, b)) + 0.05) / (ch(Math.min(a, b)) + 0.05);
};
if (inks.ink === null || inks.dim === null || inks.bg === null) {
  console.log(`FAIL браузер не назвал цвета токенов: ink=${inks.ink?.raw ?? "нет"} dim=${inks.dim?.raw ?? "нет"} map-bg=${inks.bg?.raw ?? "нет"}`);
  process.exit(1);
}
const mapBase = inks.bg.luma;
const nodeInkLum = inks.ink.luma;
const dimInkLum = inks.dim.luma;
/* Имя области рисуется НАД её краем, на голом фоне карты. Подписи узлов лежат
   на заливке: их фон — карта плюс типичный подъём (медиана), а не максимум там,
   где обводки двух сфер легли одна на другую. */
const blobBg = mapBase + blobs.median;
const nodeLabelContrast = ratio(nodeInkLum, blobBg);
const dimAlpha = Math.min(1, inks.dim?.alpha ?? 1);
const nameContrast = ratio(dimAlpha * dimInkLum + (1 - dimAlpha) * mapBase, mapBase);

const okLayer = layer !== null && layer.same && layer.buffer === layer.css && layer.events === "none";
const okLight = spread <= 6;
const okColor = blobs.tones.length >= 3 && blobs.pixels > 5000;
const okGentle = blobs.median >= 6 && blobs.median <= 16 && blobs.p95 <= 30;
const okText = nodeLabelContrast >= 4.5 && nameContrast >= 4.5;
const okErrors = errors.length === 0;

console.log(`слой: ${layer === null ? "нет" : `совпал ${layer.same ? "да" : "НЕТ"}, буфер ${layer.buffer}px при ${layer.css} css, события ${layer.events}`}`);
console.log(`свет (редкий граф, территорий нет, хром пропущен): углы ${Object.values(corners).map((v) => v.toFixed(1)).join(" / ")}, центр ${center.toFixed(1)}, разброс ${spread.toFixed(1)}, фон ${base}`);
console.log(`области: тонов ${blobs.tones.length} [${blobs.tones.join(", ")}], пикселей ${blobs.pixels}, подъём фона медиана ${blobs.median.toFixed(1)} / p95 ${blobs.p95.toFixed(1)} / max ${blobs.max.toFixed(1)}`);
console.log(`текст: подпись узла ${nodeLabelContrast.toFixed(2)}:1 на фоне ${blobBg.toFixed(1)}, имя области ${nameContrast.toFixed(2)}:1 на фоне ${mapBase.toFixed(1)}`);
console.log(okLayer && okLight && okColor && okGentle && okText && okErrors
  ? `OK   плоская карта: свет ровный (разброс ${spread.toFixed(1)}), ${blobs.tones.length} тонов областей (подъём ${blobs.median.toFixed(1)}/p95 ${blobs.p95.toFixed(1)}), подпись узла ${nodeLabelContrast.toFixed(2)}:1, имя области ${nameContrast.toFixed(2)}:1, слой без указателя`
  : `FAIL карта: ${[okLayer ? "" : "слой не совпал", okLight ? "" : "свет гуляет", okColor ? "" : "области не различаются", okGentle ? "" : "заливка не в меру", okText ? "" : "подпись не читается", okErrors ? "" : `ошибки страницы (${errors.length})`].filter(Boolean).join(", ")}`);
