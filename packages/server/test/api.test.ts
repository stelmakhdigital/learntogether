import test from "node:test";
import assert from "node:assert/strict";
import type { InjectOptions, LightMyRequestResponse } from "fastify";
import { startServer } from "../src/index.ts";

function server() {
  const s = startServer({ dbFile: ":memory:", token: "тестовый-токен" });
  const call = async (
    method: "GET" | "POST",
    url: string,
    init: { token?: string | null; body?: Record<string, unknown> } = {},
  ): Promise<LightMyRequestResponse> => {
    const opts: InjectOptions = {
      method,
      url,
      headers: init.token === null ? {} : { authorization: `Bearer ${init.token ?? s.token}` },
    };
    if (init.body !== undefined) opts.payload = init.body;
    return await s.app.inject(opts);
  };
  return { ...s, call };
}

test("v1 without a token is refused, the token opens it", async () => {
  const s = server();
  assert.equal((await s.call("GET", "/v1/sessions", { token: null })).statusCode, 401);
  assert.equal((await s.call("GET", "/v1/sessions")).statusCode, 200);
  // health is open on purpose: it only says the process is alive.
  assert.equal((await s.call("GET", "/health", { token: null })).statusCode, 200);
  await s.close();
});

test("a session is created with a title and shows up in the list", async () => {
  const s = server();
  const created = await s.call("POST", "/v1/sessions", { body: { title: "Энтропия" } });
  assert.equal(created.statusCode, 201);
  assert.match(created.json<{ id: string }>().id, /^ses_/);
  assert.equal((await s.call("GET", "/v1/sessions")).json<{ id: string }[]>().length, 1);

  const empty = await s.call("POST", "/v1/sessions", { body: { title: "   " } });
  assert.equal(empty.statusCode, 400);
  await s.close();
});

test("say appends dense events and the feed reads from a known seq", async () => {
  const s = server();
  const { id } = (await s.call("POST", "/v1/sessions", { body: { title: "x" } })).json<{ id: string }>();
  assert.equal((await s.call("POST", `/v1/sessions/${id}/say`, { body: { text: "привет" } })).statusCode, 201);
  assert.equal((await s.call("POST", `/v1/sessions/${id}/say`, { body: { text: "ещё" } })).statusCode, 201);
  assert.equal((await s.call("POST", `/v1/sessions/${id}/say`, { body: { text: "  " } })).statusCode, 400);

  const feed = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{ events: { seq: number }[]; tail: number }>();
  assert.deepEqual(feed.events.map((event) => event.seq), [1, 2]);
  const after = (await s.call("GET", `/v1/sessions/${id}/events?afterSeq=1`)).json<{
    events: { seq: number }[];
  }>();
  assert.deepEqual(after.events.map((event) => event.seq), [2]);

  assert.equal((await s.call("GET", "/v1/sessions/ses_nope/events")).statusCode, 404);
  await s.close();
});
