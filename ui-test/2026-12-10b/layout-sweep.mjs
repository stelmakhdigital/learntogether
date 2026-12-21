/**
 * Перебор параметров раскладки против наложения областей.
 *
 * Проба большого графа мерит наложение в браузере — минута на прогон. Раскладка
 * считается в домене функцией computeLayout, поэтому здесь тот же граф (тот же
 * seedGraph, тот же /v1/graph) и та же геометрия областей, но перебор
 * параметров стоит миллисекунды, а не минуты. В браузер несут уже выбранное.
 *
 *   node ui-test/2026-12-10b/layout-sweep.mjs
 */
import { existsSync, unlinkSync } from "node:fs";
import { computeLayout, LAYOUT_DEFAULTS } from "../../packages/domain/src/layout.ts";
import { convexHull, inflateHull, spheresOf } from "../../apps/ui/src/lib/spheres.ts";
import { seedGraph, serve } from "./fixture.mjs";

const TARGET = Number(process.env.NODES ?? 256);
const DB = ".tmp/layout-sweep.db";
const PORT = Number(process.env.LTH_PORT ?? 8826);
for (const f of [DB, `${DB}-wal`, `${DB}-shm`]) if (existsSync(f)) unlinkSync(f);
seedGraph(TARGET, DB);
const { stop } = await serve(DB, PORT);

const graph = await (await fetch(`http://127.0.0.1:${PORT}/v1/graph`)).json();
stop();

const nodes = graph.nodes.map((n) => ({ id: n.id, cluster: n.session === "" ? null : n.session }));
const edges = graph.edges.map((e) => ({ from: e.from_node, to: e.to_node }));
const sphereOf = spheresOf(graph.nodes, graph.edges);

const area = (poly) => {
  if (poly.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const q = poly[(i + 1) % poly.length];
    sum += a.x * q.y - q.x * a.y;
  }
  return Math.abs(sum) / 2;
};
const disc = (cx, cy, r, steps = 16) => {
  const out = [];
  for (let i = 0; i < steps; i += 1) {
    const a = (i / steps) * Math.PI * 2;
    out.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
  }
  return out;
};
const regionOf = (pts) => {
  if (pts.length === 1) return disc(pts[0].x, pts[0].y, 52);
  if (pts.length === 2) {
    const cx = (pts[0].x + pts[1].x) / 2;
    const cy = (pts[0].y + pts[1].y) / 2;
    return disc(cx, cy, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) / 2 + 52);
  }
  return inflateHull(convexHull(pts), 52);
};
const clipHull = (subject, clip) => {
  let out = subject;
  const inside = (a, b, p) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) >= 0;
  const line = (a, b, p, q) => {
    const a1 = b.y - a.y;
    const b1 = a.x - b.x;
    const c1 = a1 * a.x + b1 * a.y;
    const a2 = q.y - p.y;
    const b2 = p.x - q.x;
    const c2 = a2 * p.x + b2 * p.y;
    const d = a1 * b2 - a2 * b1;
    if (Math.abs(d) < 1e-9) return p;
    return { x: (b2 * c1 - b1 * c2) / d, y: (a1 * c2 - a2 * c1) / d };
  };
  for (let i = 0; i < clip.length; i += 1) {
    const a = clip[i];
    const b = clip[(i + 1) % clip.length];
    const input = out;
    out = [];
    if (input.length === 0) break;
    let prev = input[input.length - 1];
    for (const cur of input) {
      if (inside(a, b, cur)) {
        if (!inside(a, b, prev)) out.push(line(a, b, prev, cur));
        out.push(cur);
      } else if (inside(a, b, prev)) out.push(line(a, b, prev, cur));
      prev = cur;
    }
  }
  return out;
};

/** тот же verdict, что у probe-graph: доля меньшей области и доля всей площади */
function overlapOf(params, spread) {
  const pos = computeLayout(nodes, edges, { ...params, spread });
  const bySphere = new Map();
  graph.nodes.forEach((n, i) => {
    const s = sphereOf.get(n.id);
    if (s === undefined) return;
    if (!bySphere.has(s)) bySphere.set(s, []);
    bySphere.get(s).push({ x: pos[i].x, y: pos[i].y });
  });
  const regions = [...bySphere.entries()]
    .filter(([, pts]) => pts.length >= 2)
    .map(([sphere, pts]) => ({ sphere, poly: regionOf(pts) }))
    .filter((r) => area(r.poly) > 0);
  let worst = 0;
  let sumOverlap = 0;
  for (let i = 0; i < regions.length; i += 1) {
    for (let j = i + 1; j < regions.length; j += 1) {
      const a = area(clipHull(regions[i].poly, regions[j].poly));
      if (a <= 0) continue;
      sumOverlap += a;
      const small = Math.min(area(regions[i].poly), area(regions[j].poly));
      if (small > 0) worst = Math.max(worst, a / small);
    }
  }
  const totalArea = regions.reduce((s, r) => s + area(r.poly), 0);
  // разлёт: во сколько раз диаметр всех областей больше diametri'ы экрана —
  // «развести» можно только если карте есть куда расти
  let rMax = 0;
  for (const r of regions) for (const p of r.poly) rMax = Math.max(rMax, Math.hypot(p.x, p.y));
  return { worst, paint: totalArea <= 0 ? 0 : sumOverlap / totalArea, regions: regions.length, radius: rMax };
}

/* Сколько узлов в сфере: если их десятки, территория неотличима от «трети
   экрана», и никакие силы её не сделуют областью. */
const sizes = new Map();
for (const n of graph.nodes) sizes.set(sphereOf.get(n.id) ?? 0, (sizes.get(sphereOf.get(n.id) ?? 0) ?? 0) + 1);
const sorted = [...sizes.entries()].sort((a, b) => b[1] - a[1]);
console.log("размеры сфер:", sorted.map(([s, c]) => `${s}:${c}`).join("  "));
console.log("урок — это", new Set(graph.nodes.filter((n) => n.session !== "").map((n) => n.session)).size, "уроков, сфер после склейки:", sorted.length);

const base = { ...LAYOUT_DEFAULTS, spread: 480 };
console.log("граф:", graph.nodes.length, "узлов,", graph.edges.length, "связей");
console.log("дефолт:", JSON.stringify(overlapOf(base, base.spread)));
console.log("\nlever            значение   худшее   занято   областей   радиус");
const rows = [];
for (const [key, values] of Object.entries({
  centerPull: [0.12, 0.06, 0.03, 0.012, 0.0],
  clusterPull: [0.15, 0.3, 0.5, 0.7],
  edgeLength: [40, 80, 140, 220],
  repulsion: [-224, -400, -700, -1100],
  spread: [480, 900, 1600],
})) {
  for (const v of values) {
    const got = overlapOf({ ...LAYOUT_DEFAULTS, [key]: v }, key === "spread" ? v : base.spread);
    rows.push({ key, v, ...got });
    console.log(
      `${key.padEnd(14)} ${String(v).padEnd(11)} ${(got.worst * 100).toFixed(0).padStart(5)}%  ${(got.paint * 100).toFixed(1).padStart(5)}%  ${String(got.regions).padStart(7)}  ${got.radius.toFixed(0).padStart(8)}`,
    );
  }
}
const best = rows.slice().sort((a, b) => a.worst - b.worst).slice(0, 5);
console.log("\nлучшие пять по худшему наложению:");
for (const r of best) console.log(`  ${r.key}=${r.v} → ${(r.worst * 100).toFixed(0)}% / ${(r.paint * 100).toFixed(1)}% (радиус ${r.radius.toFixed(0)})`);
