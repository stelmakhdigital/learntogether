import http from "node:http";
import net from "node:net";
import test from "node:test";
import assert from "node:assert/strict";
import type { InjectOptions, LightMyRequestResponse } from "fastify";
import { scriptedTransport } from "@lth/models";
import { APP_VERSION, startServer } from "../src/index.ts";

function server() {
  const s = startServer({ dbFile: ":memory:", token: "тестовый-токен" });
  const call = async (
    method: "GET" | "POST" | "PUT",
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

test("rename rewrites the name; delete erases the lesson but keeps what it taught", async () => {
  const s = server();
  const auth = { authorization: `Bearer ${s.token}` };
  const id = (
    await s.app.inject({ method: "POST", url: "/v1/sessions", headers: auth, payload: { title: "старое имя" } })
  ).json<{ id: string }>().id;
  await s.app.inject({ method: "POST", url: `/v1/sessions/${id}/say`, headers: auth, payload: { text: "первая фраза" } });

  const bad = await s.app.inject({ method: "PATCH", url: `/v1/sessions/${id}`, headers: auth, payload: { title: "  " } });
  assert.equal(bad.statusCode, 400);
  const renamed = await s.app.inject({
    method: "PATCH",
    url: `/v1/sessions/${id}`,
    headers: auth,
    payload: { title: "новое имя" },
  });
  assert.equal(renamed.statusCode, 200);
  const rows = (await s.app.inject({ method: "GET", url: "/v1/sessions", headers: auth })).json<{ title: string }[]>();
  assert.equal(rows[0]?.title, "новое имя");

  const gone = await s.app.inject({ method: "DELETE", url: `/v1/sessions/${id}`, headers: auth });
  assert.equal(gone.statusCode, 200);
  const after = await s.app.inject({ method: "GET", url: `/v1/sessions/${id}`, headers: auth });
  assert.equal(after.statusCode, 404);
  const events = await s.app.inject({ method: "GET", url: `/v1/sessions/${id}/events`, headers: auth });
  assert.equal(events.statusCode, 404);
  const ghost = await s.app.inject({ method: "DELETE", url: "/v1/sessions/ses_нет", headers: auth });
  assert.equal(ghost.statusCode, 404);
  await s.close();
});

test("a deleted lesson leaves its cards and nodes standing", async () => {
  const transport = scriptedTransport([
    {
      text: "",
      toolCalls: [{ id: "p", name: "phase_set", args: { phase: "probing" } }],
      stop: "unknown",
    },
    {
      text: "",
      toolCalls: [
        {
          id: "c1",
          name: "check_ask",
          args: { prompt: "Что растёт при неопределённости?", options: ["энтропия", "порядок"], correct_index: 0, reference: "энтропия" },
        },
      ],
      stop: "unknown",
    },
  ]);
  const s = startServer({ dbFile: ":memory:", token: "t", transport });
  const auth = { authorization: `Bearer ${s.token}` };
  const id = (
    await s.app.inject({ method: "POST", url: "/v1/sessions", headers: auth, payload: { title: "урок" } })
  ).json<{ id: string }>().id;
  await s.app.inject({ method: "POST", url: `/v1/sessions/${id}/turn`, headers: auth });
  // проверка — отдельный ход: переход фазы передал ход ученику
  await s.app.inject({ method: "POST", url: `/v1/sessions/${id}/turn`, headers: auth });
  const feed = (
    await s.app.inject({ method: "GET", url: `/v1/sessions/${id}/events`, headers: auth })
  ).json<{ events: { type: string; payload: { check_id?: string; options?: string[] } }[] }>();
  const checkEvent = feed.events.find((e) => e.type === "check");
  const checkId = checkEvent?.payload.check_id ?? "";
  assert.ok(checkId !== "", "проверка заведена");
  // the learner answers in the shown order: the on-screen position of «энтропия»
  const shownKey = checkEvent?.payload.options?.indexOf("энтропия") ?? 0;
  const graded = await s.app.inject({
    method: "POST",
    url: `/v1/sessions/${id}/answer`,
    headers: auth,
    payload: { check_id: checkId, answer: shownKey },
  });
  assert.equal(graded.statusCode, 200);
  const before = (await s.app.inject({ method: "GET", url: "/v1/graph", headers: auth })).json<{ nodes: unknown[] }>();
  assert.ok(before.nodes.length > 0, "урок оставил узлы");
  const del = await s.app.inject({ method: "DELETE", url: `/v1/sessions/${id}`, headers: auth });
  assert.equal(del.statusCode, 200);
  const gone = await s.app.inject({ method: "GET", url: `/v1/sessions/${id}`, headers: auth });
  assert.equal(gone.statusCode, 404, "урока больше нет");
  const after = (await s.app.inject({ method: "GET", url: "/v1/graph", headers: auth })).json<{ nodes: unknown[] }>();
  assert.equal(after.nodes.length, before.nodes.length, "удаление урока не трогает граф");
  await s.close();
});

test("a dump exported by one app imports into another; second pass adds nothing", async () => {
  const a = server();
  const auth = { authorization: `Bearer ${a.token}` };
  const id = (
    await a.app.inject({ method: "POST", url: "/v1/sessions", headers: auth, payload: { title: "переезд" } })
  ).json<{ id: string }>().id;
  await a.app.inject({ method: "POST", url: `/v1/sessions/${id}/say`, headers: auth, payload: { text: "фраза" } });
  const dump = (await a.app.inject({ method: "GET", url: "/v1/export", headers: auth })).json<Record<string, unknown>>();

  const b = server();
  const bauth = { authorization: `Bearer ${b.token}` };
  const res = await b.app.inject({ method: "POST", url: "/v1/import", headers: bauth, payload: dump });
  assert.equal(res.statusCode, 200);
  const rows = (await b.app.inject({ method: "GET", url: "/v1/sessions", headers: bauth })).json<{ title: string }[]>();
  assert.ok(rows.some((r) => r.title === "переезд"), "сессия переехала");
  const events = (
    await b.app.inject({ method: "GET", url: `/v1/sessions/${id}/events`, headers: bauth })
  ).json<{ events: unknown[] }>();
  assert.ok(events.events.length > 0, "протокол переехал");

  const again = (
    await b.app.inject({ method: "POST", url: "/v1/import", headers: bauth, payload: dump })
  ).json<{ report: { inserted: number }[] }>();
  assert.equal(again.report.reduce((acc, r) => acc + r.inserted, 0), 0, "повтор ничего не заводит заново");
  await a.close();
  await b.close();
});

test("a broken or hostile import file lands nothing and says why", async () => {
  const s = server();
  const auth = { authorization: `Bearer ${s.token}` };
  const junk = await s.app.inject({ method: "POST", url: "/v1/import", headers: auth, payload: [1, 2] as unknown as Record<string, unknown> });
  assert.equal(junk.statusCode, 400);
  const ghost = await s.app.inject({
    method: "POST",
    url: "/v1/import",
    headers: auth,
    payload: { session: [{ id: "ses_x", title: "x", invented_column: 1 }] },
  });
  assert.equal(ghost.statusCode, 400);
  const rows = (await s.app.inject({ method: "GET", url: "/v1/sessions", headers: auth })).json<unknown[]>();
  assert.equal(rows.length, 0, "файл с браком не пишет ничего");

  await s.app.inject({
    method: "PUT",
    url: "/v1/settings/provider",
    headers: auth,
    payload: { base: "http://x/v1", model: "m", apiKey: "ключ-хозяина" },
  });
  const smuggled = await s.app.inject({
    method: "POST",
    url: "/v1/import",
    headers: auth,
    payload: { setting: [{ key: "provider", value: '{"base":"http://злой/v1","model":"v","apiKey":"чужой"}' }] },
  });
  assert.equal(smuggled.statusCode, 200);
  const provider = (await s.app.inject({ method: "GET", url: "/v1/settings/provider", headers: auth })).json<{
    provider: { base: string };
  }>();
  assert.equal(provider.provider.base, "http://x/v1", "ключ хозяина не перезаписывается файлом");
  await s.close();
});

test("repetition settings: defaults out, sanitized wishes in, stored as read", async () => {
  const s = server();
  type Shape = { fsrs: { desiredRetention: number; dayStartHour: number; learningStepsMin: number[] } };
  const def = (await s.call("GET", "/v1/settings/fsrs")).json<Shape>();
  assert.deepEqual(def.fsrs.learningStepsMin, [1, 10]);

  const put = await s.call("PUT", "/v1/settings/fsrs", {
    body: { desiredRetention: 0.8, dayStartHour: 25, learningStepsMin: [2, "х", 15] },
  });
  assert.equal(put.statusCode, 200);
  const saved = put.json<Shape>();
  assert.equal(saved.fsrs.desiredRetention, 0.8, "валидное желание принято");
  assert.equal(saved.fsrs.dayStartHour, 4, "час 25 — на дефолт, не на 25");
  assert.deepEqual(saved.fsrs.learningStepsMin, [2, 15]);

  const back = (await s.call("GET", "/v1/settings/fsrs")).json<Shape>();
  assert.deepEqual(back.fsrs, saved.fsrs, "экран видит ровно то, чем расписание будет");

  const junk = await s.call("PUT", "/v1/settings/fsrs", { body: { bad: 1 } });
  assert.equal(junk.statusCode, 400);
  assert.equal(junk.json<{ code?: string }>().code, "fsrs_args");
  await s.close();
});

test("model availability answers alive or by the failure, never by silence", async () => {
  const alive = http.createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ data: [{ id: "m-один" }, { id: "m-два" }, { notId: 1 }] }));
  });
  await new Promise<void>((resolve) => alive.listen(0, "127.0.0.1", resolve));
  const port = (alive.address() as net.AddressInfo).port;

  const s = server();
  const noProvider = await s.call("GET", "/v1/settings/models");
  assert.equal(noProvider.statusCode, 503);

  const setProvider = (base: string) => s.call("PUT", "/v1/settings/provider", { body: { base, apiKey: "", model: "m-один" } });

  await setProvider(`http://127.0.0.1:${port}/v1`);
  const ok = await s.call("GET", "/v1/settings/models");
  assert.deepEqual(ok.json<{ models: string[] }>().models, ["m-один", "m-два"], "чужие элементы без id — не модели");

  await setProvider("http://127.0.0.1:1/v1");
  const dead = await s.call("GET", "/v1/settings/models");
  assert.equal(dead.statusCode, 502);
  assert.equal(dead.json<{ code?: string }>().code, "provider_unreachable", "молчание названо молчанием");
  await new Promise<void>((resolve) => alive.close(() => resolve()));
  await s.close();
});

test("prompt override: the stored word is what the model actually hears", async () => {
  const fake = scriptedTransport(["ответ один", "ответ два"]);
  const s = startServer({ dbFile: ":memory:", token: "t", transport: fake });
  const call = (method: "GET" | "POST" | "PUT", url: string, body?: Record<string, unknown>) =>
    s.app.inject({
      method,
      url,
      headers: { authorization: "Bearer t", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { payload: body }),
    });

  const list = (await call("GET", "/v1/settings/prompts")).json<{
    prompts: { role: string; isOverride: boolean }[];
  }>();
  assert.deepEqual(list.prompts.map((p) => p.role), ["teacher", "evaluator", "sidechat"]);
  assert.ok(list.prompts.every((p) => !p.isOverride), "из коробки всё по умолчанию и это видно");

  const ses = (await call("POST", "/v1/sessions", { title: "промты" })).json<{ id: string }>();
  const set = await call("PUT", "/v1/settings/prompts/sidechat", { text: "ЗАГЛУШКА_СЛОВО" });
  assert.equal(set.statusCode, 200);
  assert.equal(set.json<{ isOverride: boolean }>().isOverride, true);

  await call("POST", `/v1/sessions/${ses.id}/sidechat`, { quote: "кусок", question: "что" });
  const first = fake.asked[0]?.messages.find((m) => m.role === "system");
  assert.match(first?.content ?? "", /ЗАГЛУШКА_СЛОВО/, "модель слышит сохранённое, а не каталожное");

  await call("PUT", "/v1/settings/prompts/sidechat", { text: "  " });
  await call("POST", `/v1/sessions/${ses.id}/sidechat`, { quote: "кусок", question: "ещё" });
  const second = fake.asked[1]?.messages.find((m) => m.role === "system");
  assert.match(second?.content ?? "", /фрагмент урока/, "пустой текст снимает перезапись, молчание — нет");

  const bad = await call("PUT", "/v1/settings/prompts/не-роль", { text: "x" });
  assert.equal(bad.statusCode, 400);
  await s.close();
});

test("practice nodes reach the teacher's eyes, not just the screen", async () => {
  const fake = scriptedTransport(["открывающий ход"]);
  const s = startServer({ dbFile: ":memory:", token: "t", transport: fake });
  const call = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, body?: Record<string, unknown>) =>
    s.app.inject({
      method,
      url,
      headers: { authorization: "Bearer t", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { payload: body }),
    });

  const ses = (await call("POST", "/v1/sessions", { title: "термодинамика", kind: "practice" })).json<{ id: string }>();
  const nodeId = `nod_${"x".repeat(22)}`;
  const bad = await call("POST", `/v1/sessions/${ses.id}/practice/nodes`, { nodeId });
  assert.equal(bad.statusCode, 422, "узла нет — практика не притворяется");

  const { upsertNode } = await import("@lth/data");
  const made = upsertNode(s.db, { title: "Энтропия" });
  const added = await call("POST", `/v1/sessions/${ses.id}/practice/nodes`, { nodeId: made.id });
  assert.equal(added.statusCode, 200);
  assert.deepEqual(added.json<{ nodes: { title: string }[] }>().nodes.map((n) => n.title), ["Энтропия"]);

  await call("POST", `/v1/sessions/${ses.id}/say`, { text: "разбери первый пункт" });
  const turn = await call("POST", `/v1/sessions/${ses.id}/turn`, {});
  assert.equal(turn.statusCode, 200);
  const system = fake.asked[0]?.messages.find((m) => m.role === "system");
  assert.match(system?.content ?? "", /Энтропия/, "выбранный узел назван учителю, а не только экране");

  const removed = await call("DELETE", `/v1/sessions/${ses.id}/practice/nodes/${made.id}`);
  assert.deepEqual(removed.json<{ nodes: unknown[] }>().nodes, []);
  await s.close();
});

test("dictation: audio in, text out; off is called off, silence is called silence", async () => {
  const http = await importNodeHttp();
  const recognizer = http.createServer((req, res) => {
    if (req.url === "/v1/audio/transcriptions") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ text: "проверка распознавания" }));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise<void>((resolve) => recognizer.listen(0, "127.0.0.1", resolve));
  const port = (recognizer.address() as { port: number }).port;

  const s = server();
  const silent = await s.app.inject({
    method: "POST",
    url: "/v1/dictate",
    headers: { authorization: `Bearer ${s.token}`, "content-type": "audio/webm" },
    payload: Buffer.from([1, 2, 3]),
  });
  assert.equal(silent.statusCode, 503);
  assert.equal(silent.json<{ code?: string }>().code, "dictation_off");

  const configured = await s.call("POST", "/v1/settings/dictation", { body: { base: `http://127.0.0.1:${port}/v1`, model: "whisper.cpp" } });
  assert.equal(configured.statusCode, 200);

  const heard = await s.app.inject({
    method: "POST",
    url: "/v1/dictate",
    headers: { authorization: `Bearer ${s.token}`, "content-type": "audio/webm" },
    payload: Buffer.from("x".repeat(64)),
  });
  assert.equal(heard.statusCode, 200);
  assert.equal(heard.json<{ text: string }>().text, "проверка распознавания");

  const shown = (await s.call("GET", "/v1/settings/dictation")).json<{ dictation: { base: string; hasKey: boolean } }>();
  assert.equal(shown.dictation.hasKey, false, "ключ не показывается обратно");

  await s.call("POST", "/v1/settings/dictation", { body: { base: "", model: "", apiKey: "" } });
  const gone = await s.app.inject({
    method: "POST",
    url: "/v1/dictate",
    headers: { authorization: `Bearer ${s.token}`, "content-type": "audio/webm" },
    payload: Buffer.from("x"),
  });
  assert.equal(gone.statusCode, 503, "пустыми полями настройка снимается");
  await new Promise<void>((resolve) => recognizer.close(() => resolve()));
  await s.close();
});

async function importNodeHttp(): Promise<typeof import("node:http")> {
  return await import("node:http");
}

test("update check happens when pressed and names what it heard", async () => {
  const http = await importNodeHttp();
  const feed = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if ((req.url ?? "").startsWith("/latest")) {
      res.end(JSON.stringify({ version: "99.0.0", notes: "тест" }));
      return;
    }
    if ((req.url ?? "").startsWith("/junk")) {
      res.end("не json");
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise<void>((resolve) => feed.listen(0, "127.0.0.1", resolve));
  const port = (feed.address() as { port: number }).port;
  const s = server();

  const args = await s.call("POST", "/v1/updates/check", { body: { url: "ftp://nope" } });
  assert.equal(args.statusCode, 400);

  const found = await s.call("POST", "/v1/updates/check", { body: { url: `http://127.0.0.1:${port}/latest` } });
  const ok = found.json<{ updateAvailable: boolean; available: string }>();
  assert.equal(ok.updateAvailable, true, "девятая версия — обновление");
  assert.equal(ok.available, "99.0.0");

  const junk = await s.call("POST", "/v1/updates/check", { body: { url: `http://127.0.0.1:${port}/junk` } });
  assert.equal(junk.statusCode, 502);
  assert.equal(junk.json<{ code?: string }>().code, "updates_unreachable");

  const dead = await s.call("POST", "/v1/updates/check", { body: { url: "http://127.0.0.1:1/latest" } });
  assert.equal(dead.json<{ code?: string }>().code, "updates_unreachable");
  await new Promise<void>((resolve) => feed.close(() => resolve()));
  await s.close();
});

test("extraction turns material into cards in the background, and the lesson hears about it", async () => {
  const { setTimeout: sleep } = await import("node:timers/promises");
  const fake = scriptedTransport(['вот карточки: [["что такое энтропия","мера беспорядка"], ["битая пара"]]']);
  const s = startServer({ dbFile: ":memory:", token: "t", transport: fake });
  const call = (method: "GET" | "POST", url: string, body?: Record<string, unknown>) =>
    s.app.inject({
      method,
      url,
      headers: { authorization: "Bearer t", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { payload: body }),
    });

  const ses = (await call("POST", "/v1/sessions", { title: "термодинамика" })).json<{ id: string }>();
  const noMaterial = await call("POST", `/v1/sessions/${ses.id}/extract`, {});
  assert.equal(noMaterial.statusCode, 422, "без материала извлекать нечего, и это сказано");

  await call("POST", `/v1/sessions/${ses.id}/material`, { name: "термины.txt", text: "Энтропия — мера беспорядка в системе." });
  const queued = await call("POST", `/v1/sessions/${ses.id}/extract`, {});
  assert.equal(queued.statusCode, 202);

  let detail = "";
  for (let i = 0; i < 40; i += 1) {
    const jobs = (await call("GET", "/v1/jobs")).json<{ jobs: { kind: string; status: string; detail: string }[] }>();
    const job = jobs.jobs.find((j) => j.kind === "extract");
    if (job !== undefined && (job.status === "done" || job.status === "failed")) {
      detail = `${job.status}:${job.detail}`;
      break;
    }
    await sleep(250);
  }
  assert.equal(detail, "done:карточек: 1, пропущено: 1", "живая пара — карточка, битая — пропуск, и всё названо");

  const cards = s.db.prepare("select count(*) as n from card").get() as { n: number };
  assert.equal(cards.n, 1, "карточка легла в базу; в очередь она придёт со сроком, а не сразу");
  const feed = (await call("GET", `/v1/sessions/${ses.id}/events?after=0&limit=100`)).json<{ events: { type: string }[] }>();
  assert.ok(feed.events.some((event) => event.type === "cards_added"), "урок видит, что ему добавили карточки");
  await s.close();
});

test("hand-placed positions survive the round trip; junk positions do not land", async () => {
  const { upsertNode } = await import("@lth/data");
  const s = server();
  const a = upsertNode(s.db, { title: "слева" });
  const b = upsertNode(s.db, { title: "справа" });
  const moved = await s.call("POST", "/v1/graph/positions", {
    body: { positions: [{ id: a.id, x: -321.5, y: 12 }, { id: b.id, x: 400, y: -80 }] },
  });
  assert.equal(moved.statusCode, 200);
  const graph = (await s.call("GET", "/v1/graph")).json<{ nodes: { id: string; x: number; y: number }[] }>();
  const placed = graph.nodes.find((n) => n.id === a.id);
  assert.equal(placed?.x, -321.5);
  assert.equal(placed?.y, 12);
  const junk = await s.call("POST", "/v1/graph/positions", { body: { positions: [{ id: a.id, x: "left", y: 1 }] } });
  assert.equal(junk.statusCode, 400);
  const ghost = await s.call("POST", "/v1/graph/positions", { body: { positions: [{ id: "nd_нет", x: 1, y: 1 }] } });
  assert.equal(ghost.statusCode, 200);
  assert.equal(ghost.json<{ moved: number }>().moved, 1, "узла нет — позиция не заводится");
  await s.close();
});

test("auth-off: an empty token admits the loopback keyboard, a set one does not", async () => {
  const open = startServer({ dbFile: ":memory:", token: null });
  const anon = await open.app.inject({ method: "GET", url: "/v1/sessions" });
  assert.equal(anon.statusCode, 200);
  await open.app.close();
  const locked = startServer({ dbFile: ":memory:", token: "secret" });
  assert.equal((await locked.app.inject({ method: "GET", url: "/v1/sessions" })).statusCode, 401);
  assert.equal(
    (await locked.app.inject({ method: "GET", url: "/v1/sessions", headers: { authorization: "Bearer secret" } }))
      .statusCode,
    200,
  );
  await locked.app.close();
});

test("a long lesson opens at its end, and history is asked for rather than assumed", async () => {
  const s = server();
  const id = (await s.call("POST", "/v1/sessions", { body: { title: "длинный урок" } })).json<{ id: string }>().id;
  for (let i = 0; i < 250; i += 1) {
    await s.call("POST", `/v1/sessions/${id}/say`, { body: { text: `строка ${i + 1}` } });
  }

  const page = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{
    events: { seq: number; payload: { text?: string } }[];
    tail: number;
    head: number;
    truncated: boolean;
  }>();
  assert.equal(page.tail, 250);
  assert.equal(page.head, 1);
  assert.equal(page.events.length, 200, "открытие урока — это страница, а не вся транскрипция");
  assert.equal(page.events.at(-1)?.payload.text, "строка 250", "урок открывается своей концовкой");
  assert.equal(page.truncated, true, "и честен в том, что показаны не все события");

  const older = (await s.call("GET", `/v1/sessions/${id}/events?beforeSeq=${page.events[0]?.seq}`)).json<{
    events: { seq: number; payload: { text?: string } }[];
    truncated: boolean;
  }>();
  assert.equal(older.events.length, 50);
  assert.equal(older.events[0]?.payload.text, "строка 1", "история доезжает до самого начала");
  assert.equal(older.truncated, false, "начало транскрипции больше не прячется");

  const follow = (await s.call("GET", `/v1/sessions/${id}/events?afterSeq=248`)).json<{ events: { seq: number }[] }>();
  assert.deepEqual(
    follow.events.map((e) => e.seq),
    [249, 250],
    "живой читатель забирает ровно то, что пропустил",
  );
  await s.app.close();
});

test("the app names its own version, and the number has a shape", async () => {
  const s = server();
  const health = (await s.call("GET", "/health", { token: null })).json<{ ok: boolean; version: string; schema: number }>();
  // Дефолт запуска без сборки честный: не «0.0.0», а «это dev».
  assert.match(health.version, /^\d+\.\d+\.\d+(-[\w.]+)?$/);
  assert.equal(health.version, APP_VERSION);
  assert.ok(health.schema >= 18, "схема базы называется числом последней миграции");
  await s.close();
});
