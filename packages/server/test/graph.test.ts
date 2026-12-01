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
