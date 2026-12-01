import test from "node:test";
import assert from "node:assert/strict";
import { inBounds, labelCandidates, screenToWorld, visibleBounds, type GraphNode } from "../src/lib/graph-view.ts";

const node = (id: string, x: number, y: number, rating = 0): GraphNode => ({ id, title: id, x, y, rating });

test("the camera sees exactly the world it promises", () => {
  const bounds = visibleBounds({ x: 100, y: -50, zoom: 2 }, 800, 600);
  assert.equal(bounds.minX, 100 - 200);
  assert.equal(bounds.maxY, -50 + 150);
  assert.ok(inBounds({ x: -100, y: -50 }, bounds), "левый край включительно");
  assert.ok(!inBounds({ x: -101, y: -50 }, bounds));
});

test("labels go to the strongest nodes inside the viewport, and only `limit` of them", () => {
  const nodes = [node("a", 0, 0, 1), node("b", 0, 0, 5), node("c", 9999, 0, 3), node("d", 1, 1, 5)];
  const bounds = visibleBounds({ x: 0, y: 0, zoom: 1 }, 100, 100);
  const labels = labelCandidates(nodes, bounds, 2);
  assert.deepEqual(labels.map((l) => l.id), ["b", "d"], "за вьюпортом — без подписи; рейтинг важнее");
});

test("pointer math is a round trip", () => {
  const camera = { x: 30, y: -12, zoom: 1.7 };
  const world = screenToWorld(camera, 800, 600, 331, 274);
  const back = { x: (world.x - camera.x) * camera.zoom + 400, y: (world.y - camera.y) * camera.zoom + 300 };
  assert.ok(Math.abs(back.x - 331) < 1e-9 && Math.abs(back.y - 274) < 1e-9);
});
