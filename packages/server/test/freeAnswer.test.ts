import test from "node:test";
import assert from "node:assert/strict";
import type { InjectOptions, LightMyRequestResponse } from "fastify";
import { scriptedTransport, type ScriptedReply } from "@lth/models";
import { startServer } from "../src/index.ts";

function server(replies: (string | ScriptedReply)[]) {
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

test("a free answer is graded by the parsed evaluator verdict, unparsable leaves the check open", async () => {
  const s = server([
    call_("aim_set", { aim: "энтропия", ready_when: "объясню сам" }),
    call_("phase_set", { phase: "probing" }),
    call_("check_ask", { prompt: "что такое энтропия", kind: "free", points: ["мера беспорядка", "число микросостояний"], reference: "энтропия — мера беспорядка, число микросостояний" }),
    "это как беспорядок",
    '{"ok": false, "why": "нет про микросостояния"}',
  ]);
  const id = await s.newSession();
  await s.call("POST", `/v1/sessions/${id}/turn`);
  // проверка — следующий ход (переход фазы передал ход ученику)
  const turn = await s.call("POST", `/v1/sessions/${id}/turn`);
  assert.equal(turn.statusCode, 200);
  const feed1 = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{
    events: { type: string; payload: { check_id?: string; free?: boolean } }[];
  }>();
  const checkEvent = feed1.events.find((e) => e.type === "check");
  assert.ok(checkEvent, "проверка задана");
  assert.equal(checkEvent.payload.free, true, "на экран свободная проверка уходит без вариантов");
  const checkId = checkEvent.payload.check_id as string;

  // The evaluator shrugs off prose: no verdict, the check stays open.
  const bad = await s.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: checkId, answer: "как-то так" },
  });
  assert.equal(bad.statusCode, 503);

  const good = await s.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: checkId, answer: "беспорядок, кажется", confidence: 80, reasoning: "вспомнил пример с газом" },
  });
  assert.equal(good.statusCode, 200);
  assert.equal(good.json<{ verdict: string }>().verdict, "incorrect");

  const feed2 = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{
    events: { type: string; actor: string; payload: Record<string, unknown> }[];
  }>();
  const verdict = feed2.events.find((e) => e.type === "verdict");
  assert.equal(verdict?.payload.verdict, "incorrect");
  assert.equal(verdict?.payload.why, "нет про микросостояния");
  assert.equal(verdict?.payload["confidence"], 80, "уверенность в вердикте — тем же процентом");
  const lastSay = feed2.events.filter((e) => e.type === "say").at(-1);
  assert.equal(lastSay?.actor, "learner");
  assert.equal(lastSay?.payload["text"], "вспомнил пример с газом");
  // Закрытая проверка не принимает ответ — какой бы уверенности ни было.
  const wild = await s.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: checkId, answer: "ещё", confidence: 150 },
  });
  assert.equal(wild.statusCode, 409);

  // A closed check answers 409, the key never surfaced anywhere.
  const again = await s.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: checkId, answer: "ещё раз" },
  });
  assert.equal(again.statusCode, 409);
  await s.close();
});

test("a choice check refuses a text answer", async () => {
  const s = server([
    call_("aim_set", { aim: "энтропия", ready_when: "объясню сам" }),
    call_("phase_set", { phase: "probing" }),
    call_("check_ask", { prompt: "сколько", options: ["два", "три"], correct_index: 0, reference: "эталон: мера микросостояний" }),
    "жду",
  ]);
  const id = await s.newSession();
  await s.call("POST", `/v1/sessions/${id}/turn`);
  await s.call("POST", `/v1/sessions/${id}/turn`);
  const feed = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{
    events: { type: string; payload: { check_id?: string } }[];
  }>();
  const checkId = feed.events.find((e) => e.type === "check")?.payload.check_id as string;
  const r = await s.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: checkId, answer: "два" },
  });
  assert.equal(r.statusCode, 400);
  await s.close();
});

test("a check without a reference is refused; the reference arrives only with the verdict", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    call_("check_ask", { prompt: "без эталона" }),
    "жду",
    call_("check_ask", { prompt: "со эталоном", kind: "free", points: ["суть"], reference: "эталон: суть" }),
    '{"ok": true, "why": "суть есть"}',
  ]);
  const id = await s.newSession();
  await s.call("POST", `/v1/sessions/${id}/turn`);
  // переход фазы закрыл ход; попытка проверки без эталона — следующий ход
  await s.call("POST", `/v1/sessions/${id}/turn`);
  let feed = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{
    events: { type: string; payload: Record<string, unknown> }[];
  }>();
  assert.equal(feed.events.filter((e) => e.type === "check").length, 0, "проверка без эталона не задана");
  assert.ok(
    feed.events.some((e) => e.type === "tool_failed" || e.type === "tool_denied") ||
      JSON.stringify(feed.events).includes("эталон"),
    "отказ назван словами, а не молчанием",
  );

  await s.call("POST", `/v1/sessions/${id}/turn`);
  feed = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{
    events: { type: string; payload: Record<string, unknown> }[];
  }>();
  const checkEvent = feed.events.find((e) => e.type === "check")!;
  assert.equal(checkEvent.payload["reference"], undefined, "эталон не едет в провокацию вопроса");
  const checkId = checkEvent.payload["check_id"] as string;
  await s.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: checkId, answer: "вот суть" },
  });
  const after = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{
    events: { type: string; payload: Record<string, unknown> }[];
  }>();
  const verdict = after.events.find((e) => e.type === "verdict");
  assert.equal(verdict?.payload["reference"], "эталон: суть", "эталон показан после ответа");
  await s.close();
});
