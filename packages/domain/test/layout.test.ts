import test from "node:test";
import assert from "node:assert/strict";
import { clampParams, computeLayout } from "../src/layout.ts";

const nodes = ["a", "b", "c", "d", "e"].map((id) => ({ id }));
const edges: { from: string; to: string }[] = [
  { from: "a", to: "b" },
  { from: "b", to: "c" },
  { from: "c", to: "d" },
  { from: "d", to: "e" },
];

test("the layout is deterministic: the same graph, the same picture", () => {
  const first = computeLayout(nodes, edges);
  const second = computeLayout(nodes, edges);
  assert.deepEqual(first, second);
});

test("no node lands on NaN or on top of its neighbour", () => {
  const points = computeLayout(nodes, edges);
  for (const point of points) {
    assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y), `координаты ${point.id} не числа`);
  }
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      const dx = points[i]!.x - points[j]!.x;
      const dy = points[i]!.y - points[j]!.y;
      assert.ok(dx * dx + dy * dy > 1, "узлы не сливаются в одну точку");
    }
  }
});

test("connected nodes sit closer than strangers", () => {
  const points = new Map(computeLayout(nodes, edges).map((point) => [point.id, point]));
  const distance = (a: string, b: string): number => {
    const pa = points.get(a)!;
    const pb = points.get(b)!;
    return Math.hypot(pa.x - pb.x, pa.y - pb.y);
  };
  assert.ok(distance("a", "b") < distance("a", "e"), "пружина короче дуги");
});

const spread = (points: { x: number; y: number }[]): number => {
  let sum = 0;
  let n = 0;
  for (let i = 0; i < points.length; i += 1)
    for (let j = i + 1; j < points.length; j += 1) {
      sum += Math.hypot(points[i]!.x - points[j]!.x, points[i]!.y - points[j]!.y);
      n += 1;
    }
  return sum / Math.max(1, n);
};

test("the panel dials move the physics: repulsion spreads, attraction tightens", () => {
  const nodes = ["a", "b", "c", "d", "e", "f"].map((id) => ({ id }));
  const edges = [
    { from: "a", to: "b" },
    { from: "b", to: "c" },
    { from: "c", to: "d" },
    { from: "d", to: "e" },
    { from: "e", to: "f" },
  ];
  const base = computeLayout(nodes, edges, {});
  const wide = computeLayout(nodes, edges, { repulsion: -900 });
  assert.ok(spread(wide) > spread(base), "−900 раздвигает сильнее, чем −224");
  const tight = computeLayout(nodes, edges, { attraction: 2 });
  const len = (pts: { x: number; y: number }[]) => Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y);
  const byId = new Map(base.map((p) => [p.id, p]));
  const byIdT = new Map(tight.map((p) => [p.id, p]));
  assert.ok(
    len([byIdT.get("a")!, byIdT.get("b")!]) <= len([byId.get("a")!, byId.get("b")!]) * 1.35,
    "сильная пружина не растягивает ребро",
  );
});

test("cluster pull gathers the nodes of one lesson into a cloud", () => {
  const nodes = [
    { id: "a", cluster: "s1" },
    { id: "b", cluster: "s1" },
    { id: "c", cluster: "s2" },
    { id: "d", cluster: "s2" },
  ];
  const loose = computeLayout(nodes, [], { clusterPull: 0 });
  const bound = computeLayout(nodes, [], { clusterPull: 1 });
  const gap = (pts: { id: string; x: number; y: number }[]) => {
    const m = new Map(pts.map((p) => [p.id, p]));
    return Math.hypot(m.get("a")!.x - m.get("b")!.x, m.get("a")!.y - m.get("b")!.y);
  };
  assert.ok(gap(bound) < gap(loose), "урод одного урока садятся ближе");
});

test("out-of-range dials are clamped, not obeyed", () => {
  assert.deepEqual(clampParams({ repulsion: -100_000, friction: 99 }), {
    repulsion: -900,
    attraction: 0.87,
    edgeLength: 40,
    centerPull: 0.12,
    clusterPull: 0.15,
    friction: 0.95,
  });
});
