import test from "node:test";
import assert from "node:assert/strict";
import { computeLayout } from "../src/layout.ts";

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
