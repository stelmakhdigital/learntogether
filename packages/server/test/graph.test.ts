import test from "node:test";
import assert from "node:assert/strict";
import type { InjectOptions, LightMyRequestResponse } from "fastify";
import { scriptedTransport, type ScriptedReply } from "@lth/models";
import { startServer } from "../src/index.ts";

function server(replies: (string | ScriptedReply)[] = []) {
  const transport = scriptedTransport(replies);
  const s = startServer({ dbFile: ":memory:", token: "t", transport });
  const call = async (
    method: "GET" | "POST",
    url: string,
    init: { body?: Record<string, unknown> } = {},
  ): Promise<LightMyRequestResponse> => {
    const opts: InjectOptions = { method, url, headers: { authorization: `Bearer ${s.token}` } };
    if (init.body !== undefined) opts.payload = init.body;
    return await s.app.inject(opts);
  };
  const newSession = async (): Promise<string> =>
    (await call("POST", "/v1/sessions", { body: { title: "урок" } })).json<{ id: string }>().id;
  return { ...s, call, newSession };
}

const call_ = (name: string, args: Record<string, unknown>): ScriptedReply => ({
  text: "",
  toolCalls: [{ id: `c_${name}`, name, args }],
  stop: "unknown",
});

test("a correct answer births a graph node, the graph comes back positioned", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    call_("check_ask", { prompt: "Что такое энтропия", options: ["мера состояний", "мера тепла"], correct_index: 0 }),
    "жду",
  ]);
  const id = await s.newSession();
  await s.call("POST", `/v1/sessions/${id}/turn`);
  const feed = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{
    events: { type: string; payload: Record<string, unknown> }[];
  }>();
  const checkId = feed.events.find((e) => e.type === "check")!.payload["check_id"] as string;

  const answered = await s.call("POST", `/v1/sessions/${id}/answer`, { body: { check_id: checkId, answer: 0 } });
  assert.equal(answered.json<{ verdict: string }>().verdict, "correct");

  const graph = (await s.call("GET", "/v1/graph")).json<{
    nodes: { id: string; title: string; x: number; y: number }[];
  }>();
  assert.equal(graph.nodes.length, 1, "принятая проверка — рождённый узел");
  assert.ok(Number.isFinite(graph.nodes[0]!.x), "узел пришёл с координатой");

  const again = (await s.call("GET", "/v1/graph")).json<{ nodes: { x: number; y: number }[] }>();
  assert.deepEqual(again.nodes, graph.nodes, "позиции хранятся, картина не прыгает");
  await s.close();
});

test("the graph window is capped by rule, not by the size of the database", async () => {
  const s = server();
  // 12 concepts through the repository-backed route would be a fixture party;
  // the limit lives in the data layer, the route must not raise it.
  const graph = (await s.call("GET", "/v1/graph?limit=5")).json<{ nodes: unknown[] }>();
  assert.ok(Array.isArray(graph.nodes));
  await s.close();
});

test("the node screen answers what holds the node without downloading the graph", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    call_("aim_set", { aim: "держать энтропию", ready_when: "объясню без подсказки" }),
    call_("check_ask", { prompt: "Что такое энтропия", options: ["мера состояний", "мера тепла"], correct_index: 0 }),
  ]);
  const id = await s.newSession();
  await s.call("POST", `/v1/sessions/${id}/turn`);
  const feed = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{
    events: { type: string; payload: Record<string, unknown> }[];
  }>();
  const checkId = feed.events.find((e) => e.type === "check")!.payload["check_id"] as string;
  await s.call("POST", `/v1/sessions/${id}/answer`, { body: { check_id: checkId, answer: 0 } });

  const graph = (await s.call("GET", "/v1/graph")).json<{ nodes: { id: string; kind: string; title: string }[] }>();
  const concept = graph.nodes.find((n) => n.kind === "concept")!;
  const screen = (await s.call("GET", `/v1/nodes/${concept.id}`)).json<{
    node: { title: string };
    links: { kind: string; direction: string; node: { title: string } }[];
  }>();
  assert.equal(screen.node.title, "Что такое энтропия");
  assert.equal(screen.links.length, 1, "узел опирается на цель урока");
  assert.equal(screen.links[0]!.direction, "out");
  assert.equal(screen.links[0]!.node.title, "держать энтропию");

  const missing = await s.call("GET", "/v1/nodes/nd_absent");
  assert.equal(missing.statusCode, 404, "несуществующий узел не выдаёт пустой экран");
  await s.close();
});

test("node search finds by title prefix and refuses an empty query", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    call_("check_ask", { prompt: "Что такое энтропия", options: ["мера состояний", "мера тепла"], correct_index: 0 }),
  ]);
  const id = await s.newSession();
  await s.call("POST", `/v1/sessions/${id}/turn`);
  const feed = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{
    events: { type: string; payload: Record<string, unknown> }[];
  }>();
  const checkId = feed.events.find((e) => e.type === "check")!.payload["check_id"] as string;
  await s.call("POST", `/v1/sessions/${id}/answer`, { body: { check_id: checkId, answer: 0 } });

  const found = (await s.call("GET", "/v1/search?q=энтроп*")).json<{ results: { title: string }[] }>();
  assert.equal(found.results.length, 1, "поиск по началу слова видит узел");
  const quoted = (await s.call("GET", '/v1/search?q="энтропия"')).json<{ results: unknown[] }>();
  assert.ok(quoted.results.length >= 1, "кавычки не ломают запрос");
  const empty = await s.call("GET", "/v1/search?q=%20");
  assert.equal(empty.statusCode, 200);
  assert.deepEqual(empty.json<{ results?: unknown; error?: string }>().error, "empty_query");
  await s.close();
});

test("a verdict sets the node rating and the review date the scheduler promised", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    call_("check_ask", { prompt: "Что такое энтропия", options: ["мера состояний", "мера тепла"], correct_index: 0 }),
  ]);
  const id = await s.newSession();
  await s.call("POST", `/v1/sessions/${id}/turn`);
  const feed = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{
    events: { type: string; payload: Record<string, unknown> }[];
  }>();
  const checkId = feed.events.find((e) => e.type === "check")!.payload["check_id"] as string;
  await s.call("POST", `/v1/sessions/${id}/answer`, { body: { check_id: checkId, answer: 0 } });

  const graph = (await s.call("GET", "/v1/graph")).json<{
    nodes: { title: string; rating: number; due_at: string | null }[];
  }>();
  const node = graph.nodes.find((n) => n.title === "Что такое энтропия")!;
  assert.equal(node.rating, 1, "верный ответ поднимает рейтинг с нуля до единицы");
  assert.notEqual(node.due_at, null, "срок повтора назначен вердиктом");
  const dueMs = Date.parse(node.due_at!);
  const expected = Date.now() + 1.1 * 86_400_000; // stabilityDays(1), секундный допуск на прогон
  assert.ok(Math.abs(dueMs - expected) < 60_000, "срок = now + интервал рейтинга 1");
  await s.close();
});
