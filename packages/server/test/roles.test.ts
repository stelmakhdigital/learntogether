import test from "node:test";
import assert from "node:assert/strict";

import type { ChatRequest, Reply, ScriptedReply, Transport } from "@lth/models";
import { startServer } from "../src/index.ts";

const call_ = (name: string, args: Record<string, unknown>): ScriptedReply => ({
  text: "",
  toolCalls: [{ id: `c_${name}`, name, args }],
  stop: "unknown",
});

/** One queue, one label: which model answers is the fact under test. */
function roleTransport(label: string, queue: (string | ScriptedReply)[]): Transport {
  return {
    label,
    describe: () => ({ endpoint: "script", model: label, keyPresent: false }),
    chat(request: ChatRequest): Promise<Reply> {
      void request;
      const next = queue.shift();
      if (next === undefined) return Promise.reject(new Error(`${label}: очередь пуста`));
      const base: Reply = { text: "", toolCalls: [], usage: null, stop: "stop", model: label };
      return Promise.resolve(typeof next === "string" ? { ...base, text: next } : { ...base, ...next });
    },
  };
}

test("strong carries the lesson, the cheap model grades the answer", async () => {
  const asked: string[] = [];
  const teacher: (string | ScriptedReply)[] = [
    call_("aim_set", { aim: "энтропия", ready_when: "объясню сам" }),
    call_("phase_set", { phase: "probing" }),
    call_("check_ask", {
      prompt: "что такое энтропия",
      kind: "free",
      points: ["мера беспорядка"],
      reference: "энтропия — мера беспорядка",
    }),
    "жду ответ",
  ];
  const cheap: (string | ScriptedReply)[] = ['{"ok": true, "why": "покрыто"}'];
  const s = startServer({
    dbFile: ":memory:",
    token: "t",
    makeTransport: (config) => {
      asked.push(config.model);
      return config.model === "cheap-model" ? roleTransport(config.model, cheap) : roleTransport(config.model, teacher);
    },
  });
  const put = await s.app.inject({
    method: "PUT",
    url: "/v1/settings/provider",
    headers: { authorization: `Bearer ${s.token}` },
    payload: { base: "http://example.test/v1", model: "strong-model", cheap: "cheap-model" },
  });
  assert.equal(put.statusCode, 200);
  const shown = put.json<{ provider: { cheap: string } }>().provider;
  assert.equal(shown.cheap, "cheap-model", "роль оценщика возвращается на экран");

  const id = (
    await s.app.inject({
      method: "POST",
      url: "/v1/sessions",
      headers: { authorization: `Bearer ${s.token}` },
      payload: { title: "урок" },
    })
  ).json<{ id: string }>().id;
  await s.app.inject({ method: "POST", url: `/v1/sessions/${id}/turn`, headers: { authorization: `Bearer ${s.token}` } });
  // проверка — второй ход: переход фазы передал ход ученику
  const turn = await s.app.inject({
    method: "POST",
    url: `/v1/sessions/${id}/turn`,
    headers: { authorization: `Bearer ${s.token}` },
  });
  assert.equal(turn.statusCode, 200);
  const feed = (
    await s.app.inject({
      method: "GET",
      url: `/v1/sessions/${id}/events`,
      headers: { authorization: `Bearer ${s.token}` },
    })
  ).json<{ events: { type: string; payload: { check_id?: string } }[] }>();
  const checkId = feed.events.find((e) => e.type === "check")!.payload.check_id!;
  const answered = await s.app.inject({
    method: "POST",
    url: `/v1/sessions/${id}/answer`,
    headers: { authorization: `Bearer ${s.token}` },
    payload: { check_id: checkId, answer: "это мера беспорядка" },
  });
  assert.equal(answered.statusCode, 200);
  assert.equal(answered.json<{ verdict: string }>().verdict, "correct");

  assert.ok(asked.includes("strong-model"), "урок вёл сильная модель");
  assert.equal(asked.filter((m) => m === "cheap-model").length, 1, "оценила одна дешёвая");
  assert.ok(asked.indexOf("strong-model") < asked.indexOf("cheap-model"), "сначала урок, потом оценка");
  await s.close();
});
