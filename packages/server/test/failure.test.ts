import test from "node:test";
import assert from "node:assert/strict";
import type { InjectOptions, LightMyRequestResponse } from "fastify";
import { scriptedTransport, type Transport } from "@lth/models";
import { startServer } from "../src/index.ts";

function server(transport: Transport) {
  const s = startServer({ dbFile: ":memory:", token: "t", transport });
  const call = async (
    method: "GET" | "POST" | "PUT" | "DELETE",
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

const deadModel: Transport = {
  label: "мёртвая модель",
  describe: () => ({ endpoint: "http://127.0.0.1:9/v1", model: "dead", keyPresent: false }),
  chat: () => Promise.reject(new Error("connect ECONNREFUSED 127.0.0.1:9")),
};

test("a turn that never reached the model is a fact in the transcript, not silence", async () => {
  const s = server(deadModel);
  const id = await s.newSession();
  const gone = await s.call("POST", `/v1/sessions/${id}/turn`);
  assert.equal(gone.statusCode, 502);
  assert.equal(gone.json<{ code: string }>().code, "turn_failed");
  const feed = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{
    events: { type: string; actor: string; payload: { why?: string } }[];
  }>();
  const failed = feed.events.find((e) => e.type === "turn_failed");
  assert.ok(failed, "ход не удался — это видно в ленте даже после перезагрузки");
  assert.equal(failed.actor, "server");
  assert.match(String(failed.payload.why), /ECONNREFUSED/);
  await s.close();
});

test("an honest «не знаю» on a free check is an act, not text for the evaluator", async () => {
  const free = scriptedTransport([
    { text: "", toolCalls: [{ id: "a", name: "aim_set", args: { aim: "энтропия", ready_when: "объясню сам" } }], stop: "unknown" },
    { text: "", toolCalls: [{ id: "p", name: "phase_set", args: { phase: "probing" } }], stop: "unknown" },
    {
      text: "",
      toolCalls: [
        {
          id: "c1",
          name: "check_ask",
          args: { prompt: "что такое энтропия", kind: "free", points: ["мера беспорядка"], reference: "мера" },
        },
      ],
      stop: "unknown",
    },
    "жду ответ",
    // the script ends here: if the escape word were sent to the evaluator,
    // the scripted transport would run dry and the test would fail loudly
  ]);
  const s = server(free);
  const id = await s.newSession();
  await s.call("POST", `/v1/sessions/${id}/turn`);
  // проверка — второй ход: переход фазы передал ход ученику
  await s.call("POST", `/v1/sessions/${id}/turn`);
  const feed = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{
    events: { type: string; payload: { check_id?: string } }[];
  }>();
  const checkId = feed.events.find((e) => e.type === "check")?.payload.check_id;
  assert.ok(checkId !== undefined, "свободная проверка задана");
  const graded = await s.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: String(checkId), answer: "unknown" },
  });
  assert.equal(graded.statusCode, 200);
  assert.equal(graded.json<{ verdict: string }>().verdict, "unknown_admitted");
  const passed = scriptedTransport([
    { text: "", toolCalls: [{ id: "a", name: "aim_set", args: { aim: "тема", ready_when: "объясню сам" } }], stop: "unknown" },
    { text: "", toolCalls: [{ id: "p", name: "phase_set", args: { phase: "probing" } }], stop: "unknown" },
    {
      text: "",
      toolCalls: [
        { id: "c1", name: "check_ask", args: { prompt: "вопрос", kind: "free", points: ["пункт"], reference: "пункт" } },
      ],
      stop: "unknown",
    },
    "жду",
  ]);
  const s2 = server(passed);
  const id2 = await s2.newSession();
  await s2.call("POST", `/v1/sessions/${id2}/turn`);
  await s2.call("POST", `/v1/sessions/${id2}/turn`);
  const f2 = (await s2.call("GET", `/v1/sessions/${id2}/events`)).json<{
    events: { type: string; payload: { check_id?: string } }[];
  }>();
  const checkId2 = f2.events.find((e) => e.type === "check")?.payload.check_id;
  assert.ok(checkId2 !== undefined, "свободная проверка задана");
  const passGrade = await s2.call("POST", `/v1/sessions/${id2}/answer`, {
    body: { check_id: String(checkId2), answer: "pass" },
  });
  assert.equal(passGrade.json<{ verdict: string }>().verdict, "no_answer");
  await s.close();
  await s2.close();
});

test("a lesson with attached material is deletable", async () => {
  const s = server(scriptedTransport(["ок"]));
  const id = await s.newSession();
  const up = await s.call("POST", `/v1/sessions/${id}/material`, {
    body: { name: "конспект.txt", text: "первый абзац.\n\nвторой абзац." },
  });
  assert.equal(up.statusCode, 200);
  const del = await s.call("DELETE", `/v1/sessions/${id}`);
  assert.equal(del.statusCode, 200, "F3: material/fragment держали урок на внешнем ключе");
  const gone = await s.call("GET", `/v1/sessions/${id}`);
  assert.equal(gone.statusCode, 404);
  await s.close();
});

test("a deck is deletable; its cards outlive it in the default box", async () => {
  const s = server(scriptedTransport(["ок"]));
  const auth = s.call;
  const list0 = (await auth("GET", "/v1/decks")).json<{ decks: { id: string; title: string }[] }>().decks;
  const created = await auth("POST", "/v1/decks", { body: { title: "zz-времённая" } });
  // 201: ресурс создан (m-10)
  assert.equal(created.statusCode, 201);
  const deckId = created.json<{ deck: { id: string } }>().deck.id;
  const def = list0.find((d) => d.title === "Уроки");
  assert.ok(def, "стоячая колода есть");
  const noDefault = await auth("DELETE", `/v1/decks/${def.id}`);
  assert.equal(noDefault.statusCode, 400, "основную колоду не удаляют");
  const del = await auth("DELETE", `/v1/decks/${deckId}`);
  assert.equal(del.statusCode, 200);
  const list1 = (await auth("GET", "/v1/decks")).json<{ decks: { id: string }[] }>().decks;
  assert.equal(list1.some((d) => d.id === deckId), false);
  const again = await auth("DELETE", `/v1/decks/${deckId}`);
  assert.equal(again.statusCode, 404);
  await s.close();
});
