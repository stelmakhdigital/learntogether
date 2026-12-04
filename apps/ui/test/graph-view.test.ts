import test from "node:test";
import assert from "node:assert/strict";
import {
  adjacency,
  fitMiniMap,
  hitTest,
  inBounds,
  labelBudget,
  labelCandidates,
  miniToWorld,
  nodeRadius,
  nodeWorldRadius,
  showsLabel,
  nodeShape,
  screenToWorld,
  visibleBounds,
  worldToMini,
  type GraphNode,
} from "../src/lib/graph-view.ts";

const node = (id: string, x: number, y: number, rating = 0, kind = "concept"): GraphNode => ({ id, kind, title: id, x, y, rating });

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

test("a click picks the node under the pointer, empty space picks nothing", () => {
  const camera = { x: 10, y: 5, zoom: 2 };
  const size = { w: 200, h: 100 };
  // b стоит далеко: проба у края a не должна перепрыгнуть на соседний узел,
  // когда радиусы выросли до мировых размеров.
  const nodes = [{ id: "a", kind: "concept", x: 10, y: 5, rating: 3 }, { id: "b", kind: "concept", x: 90, y: 5, rating: 3 }];
  // node a sits at screen center (100, 50).
  assert.equal(hitTest(nodes, { x: 100, y: 50 }, camera, size)?.id, "a");
  assert.equal(hitTest(nodes, { x: 100 + nodeRadius("concept", 3, 2) + 3, y: 50 }, camera, size)?.id, "a", "зазор в 4px прощает неточный тычок");
  assert.equal(hitTest(nodes, { x: 5, y: 95 }, camera, size), null);
});

test("minimap round-trips world through the tiny box", () => {
  const box = { w: 160, h: 120 };
  const world = { minX: -100, maxX: 300, minY: -50, maxY: 150 };
  const m = fitMiniMap(world, box);
  const center = worldToMini(100, 50, m);
  assert.ok(Math.abs(center.x - box.w / 2) < 0.001 && Math.abs(center.y - box.h / 2) < 0.001, "центр мира — центр миниатюры");
  const back = miniToWorld(center.x, center.y, m);
  assert.ok(Math.abs(back.x - 100) < 0.001 && Math.abs(back.y - 50) < 0.001);
  // World y grows up, minimap y grows down: the top of the world stays on top.
  assert.ok(worldToMini(0, 150, m).y < worldToMini(0, -50, m).y);
});

test("labels that collide yield to the stronger node", async () => {
  const { placeLabels } = await import("../src/lib/graph-view.ts");
  const a = { id: "a", title: "сильный узел", sx: 100, sy: 100, rating: 4 };
  const b = { id: "b", title: "слабый узел", sx: 104, sy: 101, rating: 1 };
  const far = { id: "c", title: "далёкий узел", sx: 700, sy: 500, rating: 1 };
  const kept = placeLabels([b, a, far], 1200, 800).map((c) => c.id);
  assert.deepEqual(kept, ["a", "c"]);
});

test("a label pushed off the viewport is not placed", async () => {
  const { placeLabels } = await import("../src/lib/graph-view.ts");
  // Плашка центрируется под узлом, так что «за краем» — это узел, уехавший
  // целиком: узел на 1250 при вьюпорте 1200 не даёт подписи.
  const off = { id: "x", title: "за краем", sx: 1250, sy: 50, rating: 5 };
  assert.deepEqual(placeLabels([off], 1200, 800), []);
});

test("dragging a node moves its chunk; a whole hairball moves one node", async () => {
  const { chunkIds } = await import("../src/lib/graph-view.ts");
  const edges = [
    { from_node: "a", to_node: "b" },
    { from_node: "b", to_node: "c" },
    { from_node: "x", to_node: "y" },
  ];
  assert.deepEqual(chunkIds("b", edges, 5).sort(), ["a", "b", "c"]);
  assert.deepEqual(chunkIds("y", edges, 5).sort(), ["x", "y"]);
  assert.deepEqual(chunkIds("b", edges, 3).sort(), ["a", "b", "c"], "число узлов меньше чанка — тащим чанк целиком");
  const ring = Array.from({ length: 14 }, (_, i) => ({ from_node: `n${i}`, to_node: `n${(i + 1) % 14}` }));
  assert.deepEqual(chunkIds("n3", ring, 14), ["n3"], "один волосок на 14 узлов — тащим один узел, не мир");
});

test("a node's kind decides its shape, and every kind gets its own", () => {
  assert.equal(nodeShape("concept"), "circle");
  assert.equal(nodeShape("aim"), "octagon");
  assert.equal(nodeShape("source"), "square");
  assert.equal(nodeShape("question"), "crossed-octagon");
  assert.equal(nodeShape("что-то-новое"), "circle", "незнакомый род не должен исчезать с карты");
  assert.equal(new Set(["concept", "aim", "source", "question"].map(nodeShape)).size, 4,
    "четыре рода — четыре силуэта, иначе форма ничего не сообщает");
});

test("the label budget grows with the viewport and stays bounded", () => {
  assert.equal(labelBudget(1440, 900), 22);
  assert.ok(labelBudget(640, 480) < labelBudget(2560, 1440), "больше окно — больше подписей");
  assert.equal(labelBudget(320, 240), 6, "в крошечном окне всё равно должно быть видно, где ты");
  assert.equal(labelBudget(8000, 4000), 28, "и на огромном экране карта не должна становиться газетой");
});

test("adjacency names the edges a canvas cannot speak", () => {
  const nodes = [
    { id: "a", title: "Правило переноса" },
    { id: "b", title: "Исключение" },
    { id: "c", title: "Опора" },
    { id: "d", title: "Одинокий" },
  ];
  const edges = [
    { id: "e1", from_node: "a", to_node: "b", kind: "contradicts" },
    { id: "e2", from_node: "c", to_node: "a", kind: "supports" },
  ];
  const rows = adjacency(nodes, edges);
  assert.deepEqual(
    rows.map((r) => [r.id, r.links.map((l) => `${l.kind}.${l.direction}`)]),
    [
      ["a", ["contradicts.out", "supports.in"]],
      ["b", ["contradicts.in"]],
      ["c", ["supports.out"]],
      ["d", []],
    ],
    "связанный узел идёт первым, одинокий — последним",
  );
  const hub = rows.find((r) => r.id === "a");
  assert.ok(hub);
  assert.equal(hub.title, "Правило переноса", "ряд назван, а не подписан идентификатором");
});

test("adjacency caps what a person has to read", () => {
  const nodes = Array.from({ length: 60 }, (_, i) => ({ id: `n${i}`, title: `Узел ${i}` }));
  const edges = Array.from({ length: 50 }, (_, i) => ({
    id: `e${i}`,
    from_node: "n0",
    to_node: `n${i + 1}`,
    kind: "relates",
  }));
  const rows = adjacency(nodes, edges, 10, 3);
  assert.equal(rows.length, 10, "список не вываливает весь граф");
  const hub = rows.find((r) => r.id === "n0");
  assert.ok(hub, "самый связный узел — первым");
  assert.equal(hub.links.length, 3, "на строку — три связи, остальное — счётчиком");
  assert.equal(hub.more, 47);
});

test("size and label visibility are the concept's numbers, not the eye's", () => {
  assert.equal(nodeWorldRadius("aim", 0), 26, "цель — landmark, она не растёт с рейтингом");
  assert.equal(nodeWorldRadius("source", 5), 15, "источник остаётся маленьким квадратом");
  assert.equal(nodeWorldRadius("question", 2), 17);
  assert.equal(nodeWorldRadius("concept", 3), 18.6, "концепт растёт с рейтинтом");
  assert.equal(nodeRadius("aim", 0, 2), 52, "экран = мир × зум, линейно");

  assert.equal(showsLabel("concept", 0, false, 0.5), false, "далеко карта без подписей");
  assert.equal(showsLabel("concept", 2, false, 0.5), true, "удержанное понятие называется всегда");
  assert.equal(showsLabel("aim", 0, false, 0.3), true, "цель называется всегда");
  assert.equal(showsLabel("concept", 0, true, 0.3), true, "выбранный узел называется всегда");
  assert.equal(showsLabel("concept", 0, false, 0.73), true, "подошёл близко — читаем всё");
});
