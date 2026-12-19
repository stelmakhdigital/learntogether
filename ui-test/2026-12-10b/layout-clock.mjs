// Из чего складываются секунды, пока карта замрёт. Вход карты — первое, что
// видит человек на большой базе, а объяснения у него нет: big-graph.mjs мерит
// только «20 с до покоя» одним числом. Здесь те же фикстура и сервер, но
// меряются фазы: сколько ждёт граф, когда приходит первый кадр, сколько идёт
// плотная фаза (симуляция), сколько тянется разреженный хвост и когда
// наступает тишина.
//   node --experimental-strip-types ui-test/2026-12-10b/layout-clock.mjs
//   NODES=400 LTH_UI_DIST=apps/ui/dist-dev node ... # dev-сборка отдаёт sim-хук
import { chromium } from "playwright";
import { seedGraph, serve } from "./fixture.mjs";

const TARGET = Number(process.env.NODES ?? 250);
const DB = ".tmp/layout-clock.db";
const PORT = Number(process.env.LTH_PORT ?? 8894);
const DIST = process.env.LTH_UI_DIST ?? "apps/ui/dist";

const made = seedGraph(TARGET, DB);
console.log(`посеяно: ${made.nodes} узлов, ${made.edges} рёбер · интерфейс ${DIST}`);

const { stop } = serve(DB, PORT);
const up = async () => {
  for (let i = 0; i < 150; i += 1) {
    try {
      if ((await fetch(`http://127.0.0.1:${PORT}/health`)).ok) return true;
    } catch {
      /* окно ещё поднимает сервер */
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
};
if (!(await up())) {
  console.log("FAIL  сервер не поднялся");
  stop();
  process.exit(1);
}

const b = await chromium.launch();
const page = await b.newPage({ viewport: { width: 1440, height: 900 } });
await page.addInitScript(() => {
  window.__t0 = performance.now();
  window.__frame = [];
  window.__size = [];
  window.__net = [];
  const P = CanvasRenderingContext2D.prototype;
  const boundary = P.setTransform;
  P.setTransform = function (...a) {
    // за кадром пишем размер канваса: если он гуляет, хвост кадров — это
    // перетасовка раскладки, а не дорисовка мира
    window.__frame.push(performance.now());
    window.__size.push(`${this.canvas.width}×${this.canvas.height}`);
    return boundary.apply(this, a);
  };
  const fetchOld = window.fetch.bind(window);
  window.fetch = async (u, o) => {
    const url = String(u);
    if (!url.includes("/v1/")) return fetchOld(u, o);
    const from = performance.now();
    const r = await fetchOld(u, o);
    window.__net.push({ url: url.split("?")[0], from, to: performance.now() });
    return r;
  };
});
await page.goto(`http://127.0.0.1:${PORT}/#`, { waitUntil: "commit" });
await page.waitForSelector("canvas.graph-canvas");

// ждём тишины: последний кадр старше 2.5 с
const until = Date.now() + 90_000;
const samples = [];
for (;;) {
  const tick = await page.evaluate(() => {
    const f = window.__frame;
    const hook = window.__lthGraphDebug;
    return {
      quiet: f.length > 0 && performance.now() - f[f.length - 1] > 2500,
      at: Math.round(performance.now() - window.__t0),
      alpha: hook ? (hook.sim.current?.alpha?.() ?? null) : null,
    };
  });
  samples.push(tick);
  if (tick.quiet || Date.now() > until) break;
  await page.waitForTimeout(500);
}

const clock = await page.evaluate(() => {
  const f = window.__frame.map((t) => t - window.__t0);
  const sizes = [...new Set(window.__size)].sort();
  const gaps = [];
  for (let i = 1; i < f.length; i += 1) gaps.push({ at: f[i], gap: f[i] - f[i - 1] });
  const dense = gaps.filter((g) => g.gap < 80);
  const sparse = gaps.filter((g) => g.gap >= 80);
  const graph = window.__net.find((n) => n.url.endsWith("/v1/graph")) ?? null;
  const hook = window.__lthGraphDebug;
  return {
    кадров: f.length,
    запрос: graph === null ? null : { от: Math.round(graph.from - window.__t0), шло: Math.round(graph.to - graph.from) },
    первыйКадр: Math.round(f[0] ?? 0),
    плотнаядо: Math.round(dense.length === 0 ? 0 : dense[dense.length - 1].at),
    плотных: dense.length,
    разреженных: sparse.length,
    последний: Math.round(f[f.length - 1] ?? 0),
    // чем кончается: кадры в последние три секунды есть или нет
    последнихТриСекунды: f.filter((t) => t > (f[f.length - 1] ?? 0) - 3000).length,
    размеры: sizes,
    причины: window.__why ?? [],
    сети: window.__net.map((n) => `${n.url.split("/v1/")[1]}@${Math.round(n.from - window.__t0)}`),
    sim: hook ? { alpha: hook.sim.current?.alpha?.() ?? null } : null,
  };
});

const ok = (name, pass, note = "") => console.log(`${pass ? "PASS" : "FAIL"}  ${name}${note === "" ? "" : "  — " + note}`);
console.log(`
часы входа, ${made.nodes} узлов:`);
if (clock.запрос !== null) console.log(`  граф запрошен на ${clock.запрос.от} ms, ответ шёл ${clock.запрос.шло} ms`);
console.log(`  первый кадр      ${clock.первыйКадр} ms`);
console.log(`  вход мира        ${(made.nodes * 14 + 300).toFixed(0)} ms — столько обещает формула ступенчатого появления`);
console.log(`  плотная фаза     до ${clock.плотнаядо} ms, кадров ${clock.плотных}`);
console.log(`  разреженный хвост кадров ${clock.разреженных}, последний на ${clock.последний} ms`);
console.log(`  кадров в последние 3 с перед тишиной: ${clock.последнихТриСекунды}`);
console.log(`  размеров канваса за вход: ${clock.размеры.length} — ${clock.размеры.join(", ")}`);
const tail = clock.причины.filter((c) => Number(c.split("ms")[0]) > 5000);
console.log(`  почему рисовалось после 5 с (${tail.length} кадров):`);
for (const line of tail.slice(0, 8)) console.log(`    ${line}`);
console.log("    …");
for (const line of tail.slice(-4)) console.log(`    ${line}`);
const byUrl = new Map();
for (const line of clock.сети) {
  const url = line.split("@")[0];
  byUrl.set(url, [...(byUrl.get(url) ?? []), Number(line.split("@")[1])]);
}
console.log("  запросы за время входа:");
for (const [url, times] of [...byUrl.entries()].sort((a, b) => b[1].length - a[1].length)) {
  console.log(`    ${url}: ${times.length} шт, последний на ${Math.max(...times)} ms`);
}
if (clock.sim !== null) {
  const hot = samples.filter((s) => s.alpha !== null && s.alpha > 0.0011);
  console.log(`  симуляция (dev-сборка): alpha ${clock.sim.alpha === null ? "?" : clock.sim.alpha.toFixed(5)} в конце${hot.length > 0 ? `, горячая до ${hot[hot.length - 1].at} ms` : ", не грелась"}`);
  console.log(`  кадров после остывания симуляции: ${clock.кадров}`);
}

ok("карта доживает до тишины", clock.последний > 0 && clock.кадров > 0, `кадров ${clock.кадров}, тишина с ${clock.последний} ms`);
ok("тишина наступает не позже 10 с", clock.последний <= 10_000, `последний кадр ${clock.последний} ms`);
ok("после плотной фазы карта доканчивает за пару кадров", clock.разреженных <= 5, `разреженных кадров после плотной фазы: ${clock.разреженных}`);
// тишина не должна прерываться: опросы очереди и заданий не имеют права
// будить карту, где нечего рисовать
await page.waitForTimeout(12_000);
const later = await page.evaluate(() => ({
  кадров: window.__frame.length,
  причин: (window.__why ?? []).length,
}));
ok("в тишине карту не будят опросы", later.кадров === clock.кадров,
  `кадров было ${clock.кадров}, стало ${later.кадров} за 12 с тишины`);
await b.close();
stop();
