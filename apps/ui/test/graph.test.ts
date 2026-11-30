import test from "node:test";
import assert from "node:assert/strict";
import { centerOn, colorOf, fitView, parseNode, parseWindow, reviewLines, viewportBox, zoomAround, LABELS_MIN_ZOOM } from "../src/graph.ts";
import { translate } from "../src/i18n.ts";
import { when } from "../src/time.ts";

test("parseWindow keeps honest rows and names the cut", () => {
  const parsed = parseWindow({
    nodes: [
      { id: "a", text: "есть", session_id: "s", session_title: "Урок", x: 0, y: 0, layer: 0, status: "ok" },
      { id: "b", text: "нет координат", session_id: "s", session_title: "Урок", layer: 1 },
      { id: "c", text: "кривой x", session_id: "s", session_title: "Урок", x: "нет", y: 0, layer: 1, status: "question" },
    ],
    edges: [
      { from: "a", to: "a", kind: "hold" },
      { from: "a", to: "нет-такого", kind: "hold" },
      { from: "a", to: "живой", kind: "дубовый" },
    ],
    truncated: true,
    total: 42,
  });
  assert.deepEqual(parsed.nodes.map((n) => n.id), ["a"], "строка без координат не выходит на карту");
  assert.deepEqual(parsed.edges, [], "ребро к невидимому или мнимого рода — не ребро");
  assert.equal(parsed.truncated, true);
  assert.equal(parsed.total, 42);
});

test("parseWindow survives a body that is not a window at all", () => {
  for (const junk of [null, undefined, [], "карета", { nodes: "не список" }]) {
    const parsed = parseWindow(junk);
    assert.deepEqual(parsed.nodes, []);
    assert.equal(parsed.truncated, false);
  }
});

test("parseWindow keeps question marks and drops ghost edges only", () => {
  const parsed = parseWindow({
    nodes: [
      { id: "a", text: "у", session_id: "s", session_title: "Урок", x: 1, y: 2, layer: 0, status: "question" },
      { id: "b", text: "держит", session_id: "s", session_title: "Урок", x: 3, y: 4, layer: 1, status: "ok" },
    ],
    edges: [{ from: "a", to: "b", kind: "doubt" }],
    truncated: false,
  });
  assert.equal(parsed.nodes[0]!.status, "question", "форма узла под вопросом не должна терялась в парсере");
  assert.deepEqual(parsed.edges, [{ from: "a", to: "b", kind: "doubt" }]);
  assert.equal(parsed.total, 2, "без total счётчик считает хотя бы видимое");
});

test("parseNode reads the screen or says nothing", () => {
  assert.equal(parseNode({}), null);
  assert.equal(parseNode({ node: { id: "a" } }), null);
  const full = parseNode({
    node: {
      id: "a", text: "держу", group: 2, status: "question", session_id: "s", session_title: "Энтропия",
      origin_step_accepted: true,
      supports: [{ id: "x", text: "опора" }, { text: "неполный" }],
      supported_by: [],
      doubts: [{ id: "y", text: "шатает" }],
      doubted_by: [{ id: "z", text: "сомневается", evidence: "в ответах: …" }],
      review_at: "2026-12-04T09:00:00Z",
      stability: 4.2,
    },
  });
  assert.ok(full);
  assert.deepEqual(full.supports.map((b) => b.id), ["x"]);
  assert.equal(full.doubted_by[0]!.evidence, "в ответах: …");
  assert.equal(full.review_at, "2026-12-04T09:00:00Z", "срок повтора приезжает с сервера, а не подставляется пустым");
  assert.equal(full.stability, 4.2);
});

const PLAIN_NODE = {
  id: "a", text: "держу", group: 1, status: "ok", session_id: "s", session_title: "Энтропия",
  origin_step_accepted: true, supports: [], supported_by: [], doubts: [], doubted_by: [],
};

test("parseNode: no date is no date, and a date we cannot read is not a fake date either", () => {
  for (const junk of [undefined, null, "", "не дата", 1700000000000, "1970-13-45"]) {
    const parsed = parseNode({ node: { ...PLAIN_NODE, ...(junk === undefined ? {} : { review_at: junk }) } });
    assert.equal(parsed?.review_at, null, `review_at=${JSON.stringify(junk)} не должен притворяться сроком`);
  }
  for (const junk of [undefined, null, "много", Number.NaN, -3]) {
    const parsed = parseNode({ node: { ...PLAIN_NODE, ...(junk === undefined ? {} : { stability: junk }) } });
    assert.equal(parsed?.stability, 0, `stability=${JSON.stringify(junk)} читается как «ещё не измерялось», а не как выученное`);
  }
});

test("the node panel names the date, admits nothing was measured, and drops the rest", () => {
  const words = (node: { review_at: string | null; stability: number }): string[] =>
    reviewLines(node, "ru").map((line) => translate("ru", line.key, line.params));
  const due = "2026-12-04T09:00:00Z";
  const date = when(due, "ru");
  assert.deepEqual(words({ review_at: due, stability: 4.2 }), [`повтор — ${date}`], "срок назван датой, а не заглушкой");
  assert.deepEqual(words({ review_at: due, stability: 0 }), [`повтор — ${date}`, "память ещё не измерялась"]);
  assert.deepEqual(words({ review_at: null, stability: 0 }), ["срок не назначен"], "без срока не выдумываем и вторую строку");
  assert.equal(translate("en", "map.node.review.none").match(/[\u0400-\u04FF]/), null, "английская версия не русская");
});

test("group rides the window: numbers stay numbers, absence stays absence", () => {
  const parsed = parseWindow({
    nodes: [
      { id: "a", text: "с группой", session_id: "s", session_title: "Урок", x: 0, y: 0, layer: 0, status: "ok", group: 3 },
      { id: "b", text: "без группы", session_id: "s", session_title: "Урок", x: 1, y: 1, layer: 0, status: "ok", group: null },
    ],
    edges: [], truncated: false, total: 2,
  });
  assert.equal(parsed.nodes[0]!.group, 3, "группа — факт, она не теряется в парсере");
  assert.equal(parsed.nodes[1]!.group, null, "«без группы» — только когда NULL, а не когда парсер растерялся");
});

test("viewport geometry: cursor stays under the zoom, fit honours the narrow floor", () => {
  const box = viewportBox({ x: 100, y: 50, k: 2 }, 800, 600, 0);
  assert.deepEqual(box, { x0: -50, y0: -25, x1: 350, y1: 275 });

  const view = { x: 0, y: 0, k: 1 };
  const zoomed = zoomAround(view, 2, 400, 300);
  // world point under (400,300) before and after must be the same
  const before = (400 - view.x) / view.k;
  const after = (400 - zoomed.x) / zoomed.k;
  assert.ok(Math.abs(before - after) < 1e-9, "зум обязан держаться за точку под курсором");
  assert.equal(zoomAround(view, 99, 0, 0).k, 3, "потолок зума");
  assert.equal(zoomAround(view, 0.01, 0, 0).k, 0.25, "пол зума");

  const nodes = [
    { id: "a", text: "", session_id: "s", session_title: "Урок", x: 0, y: 0, layer: 0, status: "ok", group: null },
    { id: "b", text: "", session_id: "s", session_title: "Урок", x: 10000, y: 4000, layer: 1, status: "ok", group: null },
  ];
  const phone = fitView(nodes, 375, 640);
  assert.ok(phone.k >= 0.55, "телефон входит в граф не дальше 0.55× — птичий полёт это шум");
  const desk = fitView(nodes, 1280, 800);
  assert.ok(desk.k < phone.k, "на широком экране видно больше");
  assert.ok(fitView([], 1280, 800).k === 1, "пустой граф не делит на ноль");

  const tall = Array.from({ length: 300 }, (_, i) => ({ id: `n${i}`, text: "", session_id: "s", session_title: "Урок", x: (i % 8) * 320, y: i * 36, layer: i % 8, status: "ok", group: null }));
  for (const [vw, vh] of [[1280, 800], [375, 640]] as const) {
    const f = fitView(tall, vw, vh);
    assert.ok(f.x + 0 * f.k >= 0 && f.y + 0 * f.k >= 0, `в полу ${f.k} корень прижат к углу, а не уехал за край (${vw}px)`);
  }

  const centered = centerOn({ x: 0, y: 0, k: 0.5 }, { x: 100, y: 100 }, 800, 600);
  assert.equal(centered.k, 1, "переход к узлу приближает хотя бы до 1×");
  assert.equal(centered.x + 100 * centered.k, 400);
  assert.ok(LABELS_MIN_ZOOM === 0.55);
});

test("color is the lesson: six freshest are painted, elders stay neutral", () => {
  const lessons = [3, 4, 5, 6, 7, 8].map((rank) => ({ rank, title: `Урок ${rank}` }));
  assert.equal(colorOf(3, lessons), 3, "rank 3 → тон (3−1) mod 6 + 1 = 3");
  assert.equal(colorOf(8, lessons), 2, "rank 8 сворачивается в тот же тон, что 2 — но шестёрка свежих разноцветна всегда");
  assert.equal(colorOf(2, lessons), null, "вне шести последних — нейтральный, не «группа 2»");
  assert.equal(colorOf(null, lessons), null);
  // Шесть последовательных рангов всегда дают шесть разных тонов.
  const tones = new Set([3, 4, 5, 6, 7, 8].map((rank) => colorOf(rank, lessons)));
  assert.equal(tones.size, 6);
});

test("window lessons ride the response and junk rows drop", () => {
  const parsed = parseWindow({
    nodes: [{ id: "a", text: "т", session_id: "s", x: 0, y: 0, layer: 0, status: "ok", group: 4 }],
    edges: [], truncated: false, total: 1,
    lessons: [{ rank: 4, title: "Рычаги" }, { rank: "нет", title: "сломан" }, { rank: 5, title: null }],
  });
  assert.deepEqual(parsed.lessons, [{ rank: 4, title: "Рычаги" }]);
  // Узел без названия урока не выходит: цвет без имени — это половина правды.
  const noTitle = parseWindow({ nodes: [{ id: "a", text: "т", session_id: "s", x: 0, y: 0, layer: 0, status: "ok", group: 1 }], edges: [], truncated: false });
  assert.deepEqual(noTitle.nodes, []);
});
