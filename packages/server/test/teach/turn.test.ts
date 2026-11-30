import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createSession, getSession, listEvents, migrate, openDb, type Db } from "@lth/data";
import { scriptedTransport, type ToolCall } from "@lth/models";
import { clearRatesForTests, rateOf, setRate } from "../../src/teach/rates.ts";
import { runTurn } from "../../src/teach/turn.ts";
import { toolJournal } from "../../src/teach/tools.ts";

const MIGRATIONS = fileURLToPath(new URL("../../../../packages/data/migrations", import.meta.url));

function lesson(): { db: Db; sessionId: string } {
  const db = openDb(":memory:");
  migrate(db, { dir: MIGRATIONS, file: ":memory:" });
  const session = createSession(db, { title: "Энтропия" });
  return { db, sessionId: session.id };
}

function call(id: string, name: string, args: unknown): ToolCall {
  return { id, name, args };
}

const START = [{ role: "user" as const, content: "начинаем урок" }];

test("a turn that only talks records what was said and reports no work", async () => {
  const { db, sessionId } = lesson();
  const transport = scriptedTransport([{ text: "С чего начнём?", usage: { input: 400, output: 8, cacheRead: 0 } }]);

  const outcome = await runTurn(db, { sessionId, transport, messages: START });

  assert.equal(outcome.stopped, "model_finished");
  assert.equal(outcome.text, "С чего начнём?");
  assert.deepEqual(outcome.calls, []);
  assert.deepEqual(outcome.usage, { input: 400, output: 8, cacheRead: 0 });
  assert.deepEqual(
    listEvents(db, sessionId).map((row) => `${row.actor}:${row.type}`),
    ["teacher:teacher_text"],
  );
});

test("the offered tools are the phase's tools", async () => {
  const { db, sessionId } = lesson();
  const transport = scriptedTransport(["ок"]);

  await runTurn(db, { sessionId, transport, messages: START });

  assert.deepEqual(transport.asked[0]!.tools?.map((tool) => tool.name), ["set_phase", "probe_record", "graph_lookup", "graph_search", "review_due"]);
  assert.match(JSON.stringify(transport.asked[0]!.tools?.[0]?.parameters), /probing/);
  assert.equal(transport.asked[0]!.tools?.[0]?.description, "перевести урок в другую фазу; вперёд — на одну фазу с выполненным условием");
});

test("a call runs, the answer comes back to the model, and the effect is a fact", async () => {
  const { db, sessionId } = lesson();
  const transport = scriptedTransport([
    { text: "", toolCalls: [call("c1", "set_phase", { to: "probing", reason: "надо узнать, что держится" })] },
    "Смотрим, что уже держится.",
  ]);

  const outcome = await runTurn(db, { sessionId, transport, messages: START });

  assert.equal(getSession(db, sessionId)?.phase, "probing");
  assert.deepEqual(outcome.calls, [{ name: "set_phase", ok: true, code: null }]);
  assert.equal(outcome.text, "Смотрим, что уже держится.");

  const second = transport.asked[1]!.messages;
  assert.deepEqual(second[1], {
    role: "assistant",
    content: "",
    toolCalls: [{ id: "c1", name: "set_phase", args: { to: "probing", reason: "надо узнать, что держится" } }],
  });
  assert.deepEqual(second[2], {
    role: "tool",
    toolCallId: "c1",
    content: JSON.stringify({ ok: true, tool: "set_phase", effect: { from: "start", phase: "probing", capabilities: ["phase.write", "probe.write", "plan.write", "graph.read"] } }),
  });
});

test("M-01 a refusal is handed to the model as an answer, not as an exception", async () => {
  const { db, sessionId } = lesson();
  const transport = scriptedTransport([
    { text: "", toolCalls: [call("c1", "goal_set", { aim: "энтропия", readyWhen: "сформулирует" })] },
    "Сначала посмотрим, что держится.",
  ]);

  const outcome = await runTurn(db, { sessionId, transport, messages: START });

  assert.equal(outcome.calls[0]?.ok, false);
  assert.equal(outcome.calls[0]?.code, "no_capability");
  assert.match(transport.asked[1]!.messages[2]!.content, /no_capability/);
  assert.equal(outcome.text, "Сначала посмотрим, что держится.");
});

test("M-13 the ninth call is stopped, named, and never reaches the rules", async () => {
  const { db, sessionId } = lesson();
  const nine = Array.from({ length: 9 }, (_, i) => call(`c${i}`, "set_phase", { to: "probing", reason: `ход ${i}` }));
  const transport = scriptedTransport([{ text: "", toolCalls: nine }]);

  const outcome = await runTurn(db, { sessionId, transport, messages: START });

  assert.equal(outcome.stopped, "limit");
  assert.equal(outcome.limit, "tool_calls");
  assert.equal(outcome.calls.length, 8);
  assert.equal(toolJournal(db, sessionId).length, 8, "девятый вызов не дошёл до исполнения");

  const event = listEvents(db, sessionId).find((row) => row.type === "limit_hit");
  assert.deepEqual(event?.payload, { limit: "tool_calls", tool_calls: 8, context_tokens: null });
});

test("M-13 an oversized context stops the turn with the endpoint's own number", async () => {
  const { db, sessionId } = lesson();
  const transport = scriptedTransport([
    {
      text: "",
      toolCalls: [call("c1", "set_phase", { to: "probing", reason: "дальше" })],
      usage: { input: 21000, output: 5, cacheRead: 0 },
    },
  ]);

  const outcome = await runTurn(db, { sessionId, transport, messages: START });

  assert.equal(outcome.limit, "context");
  assert.deepEqual(outcome.calls, []);
  assert.deepEqual(toolJournal(db, sessionId), []);
  assert.deepEqual((listEvents(db, sessionId).find((row) => row.type === "limit_hit")?.payload as { context_tokens: number }).context_tokens, 21000);
});

test("M-13 tokens are summed as reported, and an endpoint that says nothing says nothing", async () => {
  const { db, sessionId } = lesson();
  const silent = scriptedTransport([
    { text: "", toolCalls: [call("c1", "set_phase", { to: "probing", reason: "дальше" })] },
    { text: "дальше" },
  ]);
  const first = await runTurn(db, { sessionId, transport: silent, messages: START });
  assert.equal(first.usage, null);

  const counted = scriptedTransport([
    { text: "", toolCalls: [call("c1", "set_phase", { to: "probing", reason: "дальше" })], usage: { input: 100, output: 10, cacheRead: 50 } },
    { text: "дальше", usage: { input: 120, output: 5, cacheRead: 100 } },
  ]);
  const second = await runTurn(db, { sessionId, transport: counted, messages: START });
  assert.deepEqual(second.usage, { input: 220, output: 15, cacheRead: 150 });
});

test("item 15: the course is measured from the call's own usage and clamped", async () => {
  const { db, sessionId } = lesson();
  // The endpoint counted far fewer tokens than 4 chars/token would allow.
  const wide = scriptedTransport([
    { text: "", toolCalls: [call("c1", "set_phase", { to: "probing", reason: "раз" })], usage: { input: 50, output: 5, cacheRead: 0 } },
    { text: "готово" },
  ]);
  await runTurn(db, { sessionId, transport: wide, messages: START });
  assert.equal(rateOf(sessionId), 4, "гигантский курс зажат сверху");
  const { db: db2, sessionId: s2 } = lesson();
  const narrow = scriptedTransport([
    { text: "готово", usage: { input: 100000, output: 5, cacheRead: 0 } },
  ]);
  await runTurn(db2, { sessionId: s2, transport: narrow, messages: START });
  assert.equal(rateOf(s2), 2, "мелкий курс зажат снизу — пол пессимиза не продавлен");
});

test("item 15: the tool tail is budgeted before the next request, not after", async () => {
  const { db, sessionId } = lesson();
  // A tail the endpoint has not priced yet: usage stays tiny, so only the
  // estimate can stop the turn — and it must stop it before the second send.
  const fat = [{ role: "user" as const, content: "хвостTool ".repeat(20000) }];
  const transport = scriptedTransport([
    { text: "", toolCalls: [call("c1", "set_phase", { to: "probing", reason: "глот" })], usage: { input: 100, output: 5, cacheRead: 0 } },
    { text: "этого вызова быть не должно" },
  ]);
  const outcome = await runTurn(db, { sessionId, transport, messages: fat });
  assert.equal(outcome.stopped, "limit");
  assert.equal(outcome.limit, "context");
  assert.equal(transport.asked.length, 1, "второй запрос не ушёл: лимит сработал превентивно");
  const event = listEvents(db, sessionId).find((row) => row.type === "limit_hit");
  assert.equal((event?.payload as { limit: string }).limit, "context");
});

test("item 40: the course map is bounded — the oldest session is evicted", () => {
  try {
    for (let i = 0; i < 101; i += 1) setRate(`ses_lru_${String(i)}`, 3);
    assert.equal(rateOf("ses_lru_100"), 3, "последний курс жив");
    assert.equal(rateOf("ses_lru_0"), 2, "первый вытеснен — карта не растёт вечно");
    setRate("ses_lru_1", 3); // оживили самый старый ключ — он уезжает в хвост
    setRate("ses_lru_101", 3); // переполнение вытесняет следующего, не оживлённого
    assert.equal(rateOf("ses_lru_1"), 3, "активный урок не вытесняется своим же вызовом");
    assert.equal(rateOf("ses_lru_2"), 2, "вытесняется следующий по очереди");
  } finally {
    clearRatesForTests();
  }
});
