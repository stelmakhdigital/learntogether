import test from "node:test";
import assert from "node:assert/strict";
import type { InjectOptions, LightMyRequestResponse } from "fastify";
import { scriptedTransport } from "@lth/models";
import { startServer } from "../src/index.ts";

test("side-chat answers about a fragment without touching the lesson, carry replays it", async () => {
  const s = startServer({
    dbFile: ":memory:",
    token: "t",
    transport: scriptedTransport(["ответ про фрагмент", "это не side-chat"]),
  });
  const call = async (
    method: "GET" | "POST",
    url: string,
    body?: Record<string, unknown>,
  ): Promise<LightMyRequestResponse> => {
    const opts: InjectOptions = { method, url, headers: { authorization: "Bearer t" } };
    if (body !== undefined) opts.payload = body;
    return await s.app.inject(opts);
  };
  const id = (await call("POST", "/v1/sessions", { title: "урок" })).json<{ id: string }>().id;

  const empty = await call("POST", `/v1/sessions/${id}/sidechat`, { quote: "энтропия", question: "" });
  assert.equal(empty.statusCode, 400, "вопрос обязателен");

  const asked = await call("POST", `/v1/sessions/${id}/sidechat`, { quote: "энтропия", question: "почему растёт?" });
  assert.equal(asked.statusCode, 200);
  assert.equal(asked.json<{ answer: string }>().answer, "ответ про фрагмент");

  const feed = (await call("GET", `/v1/sessions/${id}/events`)).json<{
    events: { type: string; seq: number; payload: Record<string, unknown> }[];
  }>();
  const sc = feed.events.find((e) => e.type === "sidechat");
  assert.ok(sc !== undefined, "обмен записан событием");
  assert.equal(feed.events.filter((e) => e.type === "say" || e.type === "check").length, 0, "урок не сдвинулся");

  const carried = await call("POST", `/v1/sessions/${id}/sidechat/carry`, { seq: sc.seq });
  assert.equal(carried.statusCode, 200);
  const after = (await call("GET", `/v1/sessions/${id}/events`)).json<{
    events: { type: string; actor: string; payload: Record<string, unknown> }[];
  }>();
  const say = after.events.filter((e) => e.type === "say" && e.actor === "teacher").at(-1);
  assert.equal(say?.payload["text"], "ответ про фрагмент", "перенос кладёт в ленту тот же текст");
  assert.equal(say?.payload["carried_from"], sc.seq, "перенос называет источник");

  const ghost = await call("POST", `/v1/sessions/${id}/sidechat/carry`, { seq: 9999 });
  assert.equal(ghost.statusCode, 404, "несуществующий ответ не переносится");
  await s.close();
});
