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
  assert.equal(created.statusCode, 200);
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
