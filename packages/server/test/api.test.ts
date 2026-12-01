import test from "node:test";
import assert from "node:assert/strict";
import type { InjectOptions, LightMyRequestResponse } from "fastify";
import { scriptedTransport } from "@lth/models";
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

test("the export carries the learner's data and never the key", async () => {
  const s = startServer({ dbFile: ":memory:", token: "t" });
  const auth = { authorization: `Bearer ${s.token}` };
  await s.app.inject({
    method: "PUT",
    url: "/v1/settings/provider",
    headers: auth,
    payload: { base: "http://example.test/v1", model: "m", apiKey: "sekret-naruto" },
  });
  const id = (
    await s.app.inject({ method: "POST", url: "/v1/sessions", headers: auth, payload: { title: "урок" } })
  ).json<{ id: string }>().id;
  const out = (await s.app.inject({ method: "GET", url: "/v1/export", headers: auth })).json<
    Record<string, unknown[]>
  >();
  assert.equal((out["session"] as { id: string }[]).length, 1);
  assert.equal((out["session"] as { id: string }[])[0]!.id, id);
  assert.ok(Array.isArray(out["event"]) && Array.isArray(out["node"]) && Array.isArray(out["deck"]));
  const settings = out["setting"] as { key: string; value: string }[];
  assert.ok(!settings.some((row) => row.key === "provider"), "провайдер с ключом не уезжает");
  assert.ok(!(await s.app.inject({ method: "GET", url: "/v1/export", headers: auth })).body.includes("sekret-naruto"));
  await s.close();
});

test("theme presets are stored only when they pass the token gate", async () => {
  const s = startServer({ dbFile: ":memory:", token: "t" });
  const auth = { authorization: `Bearer ${s.token}` };
  const empty = (await s.app.inject({ method: "GET", url: "/v1/settings/themes", headers: auth })).json<{
    presets: unknown[];
  }>();
  assert.deepEqual(empty.presets, []);
  const good = await s.app.inject({
    method: "PUT",
    url: "/v1/settings/themes",
    headers: auth,
    payload: { presets: [{ name: "nord", tokens: { "--bg": "#2e3440", "--ink": "#eceff4" } }] },
  });
  assert.equal(good.statusCode, 200);
  const bad = await s.app.inject({
    method: "PUT",
    url: "/v1/settings/themes",
    headers: auth,
    payload: { presets: [{ name: "evil", tokens: { "--bg": "#000; } body { display:none" } }] },
  });
  assert.equal(bad.statusCode, 400);
  const kept = (await s.app.inject({ method: "GET", url: "/v1/settings/themes", headers: auth })).json<{
    presets: { name: string }[];
  }>();
  assert.deepEqual(kept.presets.map((p) => p.name), ["nord"], "плохой PUT не затер хороший");
  await s.close();
});

test("a priced model puts a number on the line, an unpriced one keeps the dash", async () => {
  const s = startServer({
    dbFile: ":memory:",
    token: "t",
    transport: scriptedTransport([
      { text: "ок", toolCalls: [], usage: { input: 1234, output: 567 }, stop: "stop" },
      { text: "ок", toolCalls: [], usage: { input: 1234, output: 567 }, stop: "stop" },
    ]),
  });
  const auth = { authorization: `Bearer ${s.token}` };
  const id = (
    await s.app.inject({ method: "POST", url: "/v1/sessions", headers: auth, payload: { title: "урок" } })
  ).json<{ id: string }>().id;
  const free = (
    await s.app.inject({ method: "POST", url: `/v1/sessions/${id}/turn`, headers: auth })
  ).json<{ cost: unknown }>();
  assert.equal(free.cost, null, "без цены — прочерк, не ноль");
  await s.app.inject({
    method: "PUT",
    url: "/v1/settings/provider",
    headers: auth,
    payload: { base: "http://example.test/v1", model: "m", priceIn: 1.5, priceOut: 3 },
  });
  const priced = (
    await s.app.inject({ method: "POST", url: `/v1/sessions/${id}/turn`, headers: auth })
  ).json<{ cost: { in: number; out: number } | null }>();
  assert.deepEqual(priced.cost, { in: 0.001851, out: 0.001701 });
  await s.close();
});
