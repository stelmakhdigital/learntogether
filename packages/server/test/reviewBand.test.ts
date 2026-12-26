// Полоса повторения и порядок планов: три числа полосы считаются тем же
// запросом, что и очередь, окно «сегодня/неделя/всё» честно меняет выборку,
// а цель плана принимается словом — путь выводится от названного узла карты.
import test from "node:test";
import assert from "node:assert/strict";
import { createCard, linkNodes, upsertNode } from "@lth/data";
import { startServer } from "../src/index.ts";

const NOW = () => new Date("2026-03-05T12:00:00.000Z");

function fresh() {
  const s = startServer({ dbFile: ":memory:", token: "t", now: NOW });
  return { s, auth: { authorization: `Bearer ${s.token}` } };
}

type Band = { cards: unknown[]; meta: { due: number; closedToday: number; total: number } };

test("reviews band: полоса называет очередь, закрытое сегодня и весь ящик", async () => {
  const { s, auth } = fresh();
  const overdue = upsertNode(s.db, { title: "просрочено" });
  const later = upsertNode(s.db, { title: "на неделю вперёд" });
  const far = upsertNode(s.db, { title: "далеко вперёд" });
  s.db.prepare("update node set due_at = ?, fsrs_state = 'review' where id = ?").run("2026-03-04T09:00:00.000Z", overdue.id);
  s.db.prepare("update node set due_at = ?, fsrs_state = 'review' where id = ?").run("2026-03-09T09:00:00.000Z", later.id);
  s.db.prepare("update node set due_at = ?, fsrs_state = 'review' where id = ?").run("2026-04-01T09:00:00.000Z", far.id);
  for (const node of [overdue, later, far]) {
    createCard(s.db, { nodeId: node.id, cue: node.title, points: ["пункт"] }, NOW);
  }
  // закрытая сегодня карточка: вердикт «верно» и дата сегодняшнего дня
  const closed = s.db.prepare("select id from card where node_id = ?").get(far.id) as { id: string };
  s.db.prepare("update card set last_result = 'correct', last_at = ? where id = ?").run(NOW().toISOString(), closed.id);

  const today = (await s.app.inject({ method: "GET", url: "/v1/reviews/queue", headers: auth })).json<Band>();
  assert.equal(today.meta.total, 3, "всего — все карточки ящика");
  assert.equal(today.meta.closedToday, 1, "закрыто сегодня — верные ответы сегодняшнего дня");
  assert.equal(today.meta.due, 1, "к повтору — только то, чей срок уже наступил");
  assert.equal(today.cards.length, today.meta.due, "полоса и список не расходятся в числах");

  const week = (await s.app.inject({ method: "GET", url: "/v1/reviews/queue?window=week", headers: auth })).json<Band>();
  assert.equal(week.cards.length, 2, "неделя показывает и то, что созреет в ближайшие семь дней");

  const all = (await s.app.inject({ method: "GET", url: "/v1/reviews/queue?window=all", headers: auth })).json<Band>();
  assert.equal(all.cards.length, 3, "всё — весь ящик, окно не прячет карточки");

  // ящик сужает все три числа до своей колоды
  const deck = (await s.app.inject({
    method: "POST",
    url: "/v1/decks",
    headers: auth,
    payload: { title: "словарь" },
  })).json<{ deck: { id: string } }>();
  createCard(s.db, { nodeId: overdue.id, cue: "из колоды", points: ["пункт"], deckId: deck.deck.id }, NOW);
  const scoped = (await s.app.inject({
    method: "GET",
    url: `/v1/reviews/queue?deck=${deck.deck.id}`,
    headers: auth,
  })).json<Band>();
  assert.equal(scoped.meta.total, 1, "счётчики полосы относятся к выбранной колоде");
  await s.close();
});

test("roadmap: цель словом находит узел карты, шаг знает, сколько узлов за собой тянет", async () => {
  const { s, auth } = fresh();
  const base = upsertNode(s.db, { title: "массив" });
  const goal = upsertNode(s.db, { title: "срез", kind: "aim" });
  linkNodes(s.db, { from: goal.id, to: base.id, kind: "requires" });

  type Plan = { goal: string; goalTitle: string; steps: { id: string; nodes: number }[] };
  const byWord = await s.app.inject({
    method: "POST",
    url: "/v1/roadmaps",
    headers: auth,
    payload: { title: "по срезам", goal: "  срез  " },
  });
  // 201: план создан (m-10) — и цель, названная словом, нашла узел карты
  assert.equal(byWord.statusCode, 201, "цель, названная словом, находит узел карты");
  const plan = byWord.json<Plan>();
  assert.equal(plan.goal, goal.id, "план смотрит на найденный узел, а не на новый");
  assert.equal(plan.steps.at(-1)!.nodes, 1, "цель тянет за собой один узел");
  assert.equal(plan.steps[0]!.nodes, 0, "первый шаг ни за что не отвечает");

  // новой фразы на карте нет — она рождает цель, а не остаётся висячим текстом
  const freshGoal = await s.app.inject({
    method: "POST",
    url: "/v1/roadmaps",
    headers: auth,
    payload: { title: "к новой вершине", goal: "Обобщённые срезы в Go" },
  });
  assert.equal(freshGoal.statusCode, 201, "план создан (m-10)");
  const born = freshGoal.json<Plan>();
  assert.equal(born.goalTitle, "Обобщённые срезы в Go");
  const nodes = (await s.app.inject({ method: "GET", url: "/v1/graph", headers: auth })).json<{
    nodes: { id: string; kind: string }[];
  }>();
  assert.equal(nodes.nodes.find((n) => n.id === born.goal)?.kind, "aim", "новая цель — вершина карты");

  // адрес, который ничего не называет, остаётся сломанной ссылкой
  const ghost = await s.app.inject({
    method: "POST",
    url: "/v1/roadmaps",
    headers: auth,
    payload: { title: "к луне", goal: "nd_нет" },
  });
  assert.equal(ghost.statusCode, 404);
  await s.close();
});
