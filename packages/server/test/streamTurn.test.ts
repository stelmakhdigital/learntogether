import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { migrate, openDb, type Db } from "@lth/data";
import { EmptyReplyError, scriptedStream, type ScriptedStream, type Transport } from "@lth/models";
import { buildApp, prefersStream } from "../src/index.ts";
import { teacherTurn } from "../src/teach/lesson.ts";
import { teacherPrompt } from "../src/teach/prompt.ts";

const TOKEN = "[скрыто:token]";
const auth = { authorization: `Bearer ${TOKEN}` };
const MIGRATIONS = join(import.meta.dirname, "../../data/migrations");

/**
 * One scripted stream feeds every turn of the lesson (a real endpoint does not
 * forget between requests), so a test pushes its whole conversation at once.
 */
function lesson(steps: ScriptedStream[]): { app: ReturnType<typeof buildApp>; db: Db } {
  const db = openDb(":memory:");
  migrate(db, { dir: MIGRATIONS, file: ":memory:" });
  const stream = scriptedStream(steps);
  const transport: () => Transport = () => stream;
  const app = buildApp({ db, token: TOKEN, uiDist: join(tmpdir(), "lth-нет-интерфейса"), transport });
  return { app, db };
}

const create = async (app: ReturnType<typeof buildApp>, title = "Энтропия"): Promise<string> => {
  const made = await app.inject({ method: "POST", url: "/api/sessions", headers: auth, payload: { title } });
  assert.equal(made.statusCode, 201, made.body);
  return made.json().session.id as string;
};

const sseData = (body: string, event: string): unknown[] =>
  body
    .split("\n\n")
    .filter((frame) => frame.startsWith(`event: ${event}\n`))
    .map((frame) => JSON.parse(frame.slice(frame.indexOf("data: ") + 6)) as unknown);

test("SSE: the turn speaks in deltas, names every tool, and ends with its cost", async () => {
  const { app } = lesson([
    { deltas: ["Держи ", "две части ", "одной мысли"], usage: { input: 50, output: 12, cacheRead: 0 } },
  ]);
  const id = await create(app);
  const response = await app.inject({
    method: "POST",
    url: `/api/sessions/${id}/turn`,
    headers: { ...auth, accept: "text/event-stream" },
    payload: {},
  });
  assert.equal(response.statusCode, 200);
  assert.match(String(response.headers["content-type"]), /text\/event-stream/);

  const deltas = sseData(response.body, "delta") as { text: string }[];
  assert.deepEqual(deltas.map((d) => d.text), ["Держи ", "две части ", "одной мысли"], "текст дорастает дельтами");
  const done = sseData(response.body, "done")[0] as { text: string; stopped: string; usage: unknown };
  assert.equal(done.text, "Держи две части одной мысли");
  assert.deepEqual(done.usage, { input: 50, output: 12, cacheRead: 0 });
  assert.equal(done.stopped, "model_finished");
  assert.equal((done as { noise?: number }).noise, 0, "чистый стрим не несёт шума");
});

test("SSE: a tool outcome is an event of its own — the refusal travels too", async () => {
  const { app } = lesson([
    // goal_set is not a power of the opening phase: the tool event must carry
    // the refusal, not swallow it, and the turn must still reach its end.
    { deltas: [], toolCalls: [{ id: "c1", name: "goal_set", args: { aim: "понять энтропию", ready_when: "объяснит сам" } }] },
    { deltas: ["Цель держим"] },
  ]);
  const id = await create(app);
  const response = await app.inject({
    method: "POST",
    url: `/api/sessions/${id}/turn`,
    headers: { ...auth, accept: "text/event-stream" },
    payload: {},
  });
  const tools = sseData(response.body, "tool") as { name: string; ok: boolean; code: string }[];
  assert.equal(tools.length, 1);
  assert.equal(tools[0]!.name, "goal_set");
  assert.equal(tools[0]!.ok, false);
  assert.equal(tools[0]!.code, "no_capability");
  const done = sseData(response.body, "done")[0] as { text: string };
  assert.equal(done.text, "Цель держим");
});

test("an aborted turn is recorded, not swallowed: partial words and a stop event", async () => {
  const { app, db } = lesson([]);
  const id = await create(app);

  // The stop arrives while deltas are still landing: abort after the first one,
  // the way the stop button closes the SSE connection mid-answer.
  const controller = new AbortController();
  let seen = 0;
  const outcome = await teacherTurn(db, {
    sessionId: id,
    transport: scriptedStream([{ deltas: ["Первая половина ", "дошла, вторая "] }]),
    signal: controller.signal,
    onEvent: (event) => {
      if (event.kind === "delta") {
        seen += 1;
        if (seen === 1) controller.abort();
      }
    },
  });

  assert.equal(outcome.stopped, "stopped");
  const events = (db.prepare("select type, payload from event where session_id = ? order by seq").all(id) as {
    type: string;
    payload: string;
  }[]);
  const texts = events.filter((e) => e.type === "teacher_text").map((e) => JSON.parse(e.payload).text as string);
  assert.deepEqual(texts, ["Первая половина "], "дослышанное записано как реплика учителя");
  const stop = events.find((e) => e.type === "turn_stopped");
  assert.ok(stop !== undefined, "обрыв записан отдельным событием урока");
  assert.deepEqual(JSON.parse(stop!.payload).reason, "stopped");

  // The next turn's teacher reads the stop from the transcript (docs/tool-contracts).
  const transcript = JSON.stringify(teacherPrompt(db, id).messages);
  assert.match(transcript, /ход учителя был остановлен/i);
});

test("a stop lands before the tool: the call the model finished is not executed", async () => {
  const { app, db } = lesson([]);
  const session = { id: await create(app) };

  // One delta carrying a tool call; the learner stops during that delta. The
  // model did name the call, but «стоп» is a stop: executeTool must not run.
  const controller = new AbortController();
  const outcome = await teacherTurn(db, {
    sessionId: session.id,
    transport: scriptedStream([
      { deltas: ["Сейчас запишу цель"], toolCalls: [{ id: "c1", name: "goal_set", args: { aim: "a", ready_when: "b" } }] },
    ]),
    signal: controller.signal,
    onEvent: (event) => {
      if (event.kind === "delta") controller.abort();
    },
  });

  assert.equal(outcome.stopped, "stopped");
  const goals = db.prepare("select count(*) as n from goal where session_id = ?").get(session.id) as { n: number };
  assert.equal(goals.n, 0, "цель не записана: вызов после стопа не исполнен");
  const stop = db
    .prepare("select payload from event where session_id = ? and type = 'turn_stopped'")
    .get(session.id) as { payload: string } | undefined;
  assert.ok(stop !== undefined);
  assert.equal(JSON.parse(stop!.payload).text_len, "Сейчас запишу цель".length, "text_len — записанное ходом");
  const journal = db.prepare("select count(*) as n from tool_call where session_id = ?").get(session.id) as { n: number };
  assert.equal(journal.n, 0, "несостоявшийся вызов не лжёт в журнале как исполненный");
});

test("SSE: a stream that breaks mid-turn ends with the server's own refusal", async () => {
  const { app, db } = lesson([{ deltas: ["половина есть, а конца нет"], fail: "обрыв соединения" }]);
  const id = await create(app);
  const response = await app.inject({
    method: "POST",
    url: `/api/sessions/${id}/turn`,
    headers: { ...auth, accept: "text/event-stream" },
    payload: {},
  });
  const errors = sseData(response.body, "error") as { error: string; code: string }[];
  assert.equal(errors.length, 1);
  assert.match(errors[0]!.error, /учитель не ответил: обрыв соединения/, "дословно, как сказал сервер");
  assert.equal(errors[0]!.code, "teacher_failed");
  const rows = db.prepare("select count(*) as n from event where session_id = ? and type = 'teacher_text'").get(id) as { n: number };
  assert.equal(rows.n, 0, "недослышанное не притворяется репликой");
});

test("compatibility: the plain POST still answers once, as one JSON", async () => {
  const { app } = lesson([{ deltas: ["одним куском"], usage: { input: 3, output: 2, cacheRead: 0 } }]);
  const id = await create(app);
  const response = await app.inject({ method: "POST", url: `/api/sessions/${id}/turn`, headers: auth, payload: {} });
  assert.equal(response.statusCode, 200);
  const turn = response.json().turn as { text: string; stopped: string; usage: unknown };
  assert.equal(turn.text, "одним куском");
  assert.equal(turn.stopped, "model_finished");
  assert.deepEqual(turn.usage, { input: 3, output: 2, cacheRead: 0 });
});

test("Accept picks the answer shape by preference, not by mere mention", () => {
  assert.equal(prefersStream("text/event-stream"), true);
  assert.equal(prefersStream("application/json"), false);
  assert.equal(prefersStream("application/json, text/event-stream"), false, "json назван первым — он и отвечает");
  assert.equal(prefersStream("text/event-stream, application/json"), true);
  assert.equal(prefersStream("application/json;q=0.4, text/event-stream"), true, "вес решает");
  assert.equal(prefersStream("*/*"), false, "браузерное «на что угодно» — старый JSON-путь");
  assert.equal(prefersStream("text/event-stream;q=0"), false, "нулевой вес — не просьба стрима");
});

test("a client accepting both shapes gets the plain JSON answer", async () => {
  const { app } = lesson([{ deltas: ["одним куском"] }]);
  const id = await create(app);
  const response = await app.inject({
    method: "POST",
    url: `/api/sessions/${id}/turn`,
    headers: { ...auth, accept: "application/json, text/event-stream" },
    payload: {},
  });
  assert.match(String(response.headers["content-type"]), /application\/json/);
  assert.equal(response.json().turn.text, "одним куском");
});

test("a clean answer of nothing is asked once more in the same turn; the second nothing is the error", async () => {
  const { app, db } = lesson([{ deltas: ["запас"] }]);
  const id = await create(app);
  let asks = 0;
  const transport: Transport = {
    label: "молчун",
    async chat() {
      asks += 1;
      if (asks === 1) throw new EmptyReplyError("модель молчун не вернула ни текста, ни вызова");
      return { text: "Подумала — держи мысль", toolCalls: [], usage: null, stop: "stop", model: "молчун" };
    },
  };
  const outcome = await teacherTurn(db, { sessionId: id, transport });
  assert.equal(outcome.text, "Подумала — держи мысль");
  assert.equal(asks, 2, "переспросили ровно один раз в том же ходу — reasoning-эндпоинт не ломает урок");

  const grumpy: Transport = {
    label: "упрямец",
    async chat() {
      throw new EmptyReplyError("модель упрямец не вернула ни текста, ни вызова");
    },
  };
  await assert.rejects(() => teacherTurn(db, { sessionId: id, transport: grumpy }), /ни текста, ни вызова/);
});

test("a second /turn while the first runs is refused by name, not woven in", async () => {
  const db = openDb(":memory:");
  migrate(db, { dir: join(import.meta.dirname, "../../data/migrations"), file: ":memory:" });
  const transport: Transport = {
    label: "тугой",
    async chat() {
      // A real timer holds the event loop: the lock is genuinely held here.
      await new Promise((resolve) => setTimeout(resolve, 60));
      return { text: "готово", toolCalls: [], usage: null, stop: "stop", model: "тугой" };
    },
  };
  const app = buildApp({ db, token: TOKEN, uiDist: join(tmpdir(), "lth-нет-интерфейса"), transport: () => transport });
  const id = await create(app);

  const first = app.inject({ method: "POST", url: `/api/sessions/${id}/turn`, headers: auth, payload: {} });
  // Let the first request reach the model call (one macrotask), so the lock is held.
  await new Promise((resolve) => setTimeout(resolve, 10));
  const second = await app.inject({ method: "POST", url: `/api/sessions/${id}/turn`, headers: auth, payload: {} });
  assert.equal(second.statusCode, 409, second.body);
  assert.equal(second.json().code, "turn_in_progress");

  const done = await first;
  assert.equal(done.statusCode, 200, done.body);
  assert.equal(done.json().turn.text, "готово");

  // Once the turn is over the lock is gone: a fresh turn is accepted again.
  const after = await app.inject({ method: "POST", url: `/api/sessions/${id}/turn`, headers: auth, payload: {} });
  assert.equal(after.statusCode, 200, after.body);
  await app.close();
});
