import test from "node:test";
import assert from "node:assert/strict";
import type { InjectOptions, LightMyRequestResponse } from "fastify";
import { startServer } from "../src/index.ts";

function server() {
  const s = startServer({ dbFile: ":memory:", token: "t" });
  const call = async (
    method: "GET" | "POST",
    url: string,
    init: { body?: Record<string, unknown> } = {},
  ): Promise<LightMyRequestResponse> => {
    const opts: InjectOptions = { method, url, headers: { authorization: `Bearer ${s.token}` } };
    if (init.body !== undefined) opts.payload = init.body;
    return await s.app.inject(opts);
  };
  return { ...s, call };
}

test("the deck screen lists the standing deck and accepts a new one", async () => {
  const s = server();
  const list = (await s.call("GET", "/v1/decks")).json<{ decks: { id: string; title: string }[] }>();
  assert.equal(list.decks.length, 1, "стоячая колода «Уроки»");
  const created = await s.call("POST", "/v1/decks", { body: { title: "Физика" } });
  // созданный ресурс отвечает 201 — как урок, а не как безобидная правка (m-10)
  assert.equal(created.statusCode, 201);
  const first = created.json<{ deck: { id: string; title: string } }>().deck;
  assert.equal(first.title, "Физика");
  const again = (await s.call("POST", "/v1/decks", { body: { title: "физика" } })).json<{
    deck: { id: string };
  }>().deck;
  assert.equal(again.id, first.id, "тот же титул — та же колода");
  const bad = await s.call("POST", "/v1/decks", { body: { title: "  " } });
  assert.equal(bad.statusCode, 400);
  await s.close();
});

test("a dictionary file becomes cards, a graph, and an honest count", async () => {
  const s = server();
  const deck = (await s.call("POST", "/v1/decks", { body: { title: "словарь" } })).json<{
    deck: { id: string };
  }>().deck;
  const imported = await s.call("POST", `/v1/decks/${deck.id}/cards/import`, {
    body: { text: "энтропия — мера микросостояний\nбез разделителя\nвектор\tвеличина с направлением" },
  });
  assert.deepEqual(imported.json<{ created: number; skipped: number }>(), { created: 2, skipped: 1 });
  const decks = (await s.call("GET", "/v1/decks")).json<{
    decks: { id: string; cards: number; news: number }[];
  }>().decks;
  const mine = decks.find((d) => d.id === deck.id)!;
  assert.deepEqual({ cards: mine.cards, news: mine.news }, { cards: 2, news: 2 }, "карточки не тронуты учеником — новые");
  const graph = (await s.call("GET", "/v1/graph")).json<{ nodes: { title: string }[] }>();
  assert.ok(graph.nodes.some((n) => n.title === "энтропия"), "граф знает, чему учит колода");
  const missing = await s.call("POST", "/v1/decks/dk_net/cards/import", { body: { text: "a\tb" } });
  assert.equal(missing.statusCode, 404);
  await s.close();
});
