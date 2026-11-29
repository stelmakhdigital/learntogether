import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { migrate, openDb, planNodes, type Db } from "@lth/data";
import { optionOrder } from "@lth/domain";
import type { ChatRequest, Reply, Transport } from "@lth/models";
import { buildApp } from "../src/index.ts";

const TOKEN = "[скрыто:token]";
const MIGRATIONS = fileURLToPath(new URL("../../data/migrations", import.meta.url));

/**
 * A step of the scripted teacher. It is written when the request arrives, so a
 * step can name ids the server invented (a plan node, a check) the way a real
 * model does after seeing them in a tool result.
 */
type Step = (db: Db, sessionId: string) => string | Partial<Reply>;

const auth = { authorization: `Bearer ${TOKEN}` };

function calls(list: [string, string, unknown][]): Partial<Reply> {
  return { toolCalls: list.map(([id, name, args]) => ({ id, name, args })) };
}

type App = ReturnType<typeof buildApp>;

function lesson(script?: Step[]): { app: App; db: Db; asked: ChatRequest[] } {
  const db = openDb(":memory:");
  migrate(db, { dir: MIGRATIONS, file: ":memory:" });
  const asked: ChatRequest[] = [];
  // One teacher across the whole lesson: the app asks for a transport per turn,
  // and a real endpoint does not forget where the conversation ended.
  let index = 0;

  const transport = (): Transport => {
    return {
      label: "дирижёр",
      async chat(request: ChatRequest): Promise<Reply> {
        asked.push(request);
        const step = (script ?? [])[index];
        if (step === undefined) throw new Error(`сценарий кончился на ${index + 1}-м запросе`);
        index += 1;
        const answer = step(db, (db.prepare("select id from session order by rowid desc limit 1").get() as { id: string }).id);
        return typeof answer === "string"
          ? { text: answer, toolCalls: [], usage: null, stop: "stop", model: "дирижёр" }
          : { text: "", toolCalls: [], usage: null, stop: null, model: null, ...answer };
      },
    };
  };

  const app = buildApp({
    db,
    token: TOKEN,
    uiDist: join(tmpdir(), "lth-нет-интерфейса"),
    ...(script === undefined ? {} : { transport }),
  });
  return { app, db, asked };
}

async function create(app: App, title = "Энтропия"): Promise<string> {
  const created = await app.inject({ method: "POST", url: "/api/sessions", headers: auth, payload: { title } });
  assert.equal(created.statusCode, 201, created.body);
  return created.json().session.id as string;
}

const turn = (app: App, id: string) =>
  app.inject({ method: "POST", url: `/api/sessions/${id}/turn`, headers: auth, payload: {} });

const answer = (app: App, id: string, body: unknown) =>
  app.inject({ method: "POST", url: `/api/sessions/${id}/answer`, headers: auth, payload: body as object });

const factsOf = async (app: App, id: string): Promise<string> =>
  (((await app.inject({ url: `/api/sessions/${id}/journal`, headers: auth })).json().journal.facts) as string[]).join("\n");

const names = (body: { turn: { calls: { name: string; ok: boolean; code: string | null }[] } }) =>
  body.turn.calls.map((call) => [call.name, call.ok, call.code]);

/** A lesson that has a measurement, a goal, three nodes and a planned phase. */
const prepared: Step[] = [
  () =>
    calls([
      ["a1", "set_phase", { to: "probing", reason: "надо померить, что уже держится" }],
      ["a2", "probe_record", { observations: [{ sign: "называет энтропию беспорядком", relation: "holds" }] }],
    ]),
  () => "Что ты уже знаешь про энтропию?",
  () =>
    calls([
      ["b1", "goal_set", { aim: "второе начало", readyWhen: "сформулирует своими словами" }],
      ["b2", "plan_add", { title: "корень", why: "на чём стоит", readyWhen: "назовёт" }],
      ["b3", "plan_add", { title: "неубывание", why: "сама стрела времени", readyWhen: "назовёт" }],
      ["b4", "plan_add", { title: "границы", why: "где не работает", readyWhen: "назовёт" }],
      ["b5", "set_phase", { to: "planned", reason: "цель и три узла есть" }],
    ]),
];

test("a lesson is driven over HTTP: the teacher speaks, the learner answers, the journal shows both", async () => {
  const { app, asked } = lesson([
    ...prepared,
    (db, id) =>
      calls([
        ["c1", "step_open", { planNodeId: planNodes(db, id)[0]!.id }],
        ["c2", "set_phase", { to: "teaching", reason: "первый шаг открыт" }],
        ["c3", "check_ask", { kind: "choice", stem: "Что не убывает в замкнутой системе?", options: ["энтропия", "порядок"], correct: 0 }],
      ]),
    () => "Выбери вариант и скажи, как ты рассуждала.",
    () =>
      calls([
        ["d1", "step_accept", {}],
        ["d2", "node_record", { text: "энтропия замкнутой системы не убывает", isRoot: true }],
      ]),
    () => "Принято. Теперь посмотрим, где это перестаёт работать.",
  ]);

  const id = await create(app);

  const first = await turn(app, id);
  assert.equal(first.statusCode, 200, first.body);
  assert.equal(first.json().turn.text, "Что ты уже знаешь про энтропию?");
  assert.deepEqual(names(first.json()), [
    ["set_phase", true, null],
    ["probe_record", true, null],
  ]);
  assert.equal((await app.inject({ url: `/api/sessions/${id}`, headers: auth })).json().session.phase, "probing");

  const tooEarly = await answer(app, id, { chosen: 0, confidence: 50 });
  assert.equal(tooEarly.statusCode, 409);
  assert.equal(tooEarly.json().code, "check_not_open");

  const second = await turn(app, id);
  assert.equal(second.statusCode, 200, second.body);
  assert.ok(
    names(second.json()).every(([, ok]) => ok === true),
    `ход не прошёл: ${JSON.stringify(names(second.json()))}`,
  );

  const facts = await factsOf(app, id);
  const checkId = /Открытая проверка (\S+) \(choice\)/.exec(facts)?.[1] ?? "";
  assert.match(checkId, /^chk_/, `в журнале нет открытой проверки:\n${facts}`);
  assert.match(facts, /Замер: 1 наблюдений/);

  // The window knows only what it was shown: the position of the right answer is
  // derived from the check id exactly like the window derives the order (M-04).
  const shown = optionOrder(checkId, 2).indexOf(0);
  const answered = await answer(app, id, {
    chosen: shown,
    confidence: 70,
    reasoning: "вспомнила, что в замкнутой системе беспорядок только растёт",
  });
  assert.equal(answered.statusCode, 200, answered.body);
  assert.deepEqual(answered.json().answer.verdict, { status: "passed", reason: "matched" });
  assert.equal(answered.json().answer.check, null, "второй проверки нет: одна открытая за раз");

  const third = await turn(app, id);
  assert.deepEqual(names(third.json()), [
    ["step_accept", true, null],
    ["node_record", true, null],
  ]);

  const journal = (await app.inject({ url: `/api/sessions/${id}/journal`, headers: auth })).json().journal as {
    facts: string[];
    calls_total: number;
    calls: { denial: string | null }[];
    transcript_cap: number;
  };
  assert.equal(journal.calls_total, 12);
  assert.ok(journal.calls.every((call) => call.denial === null), "отказов не было — иначе журнал показал бы их");
  assert.match(journal.facts.join("\n"), /Шаги: принято 1/);
  assert.match(journal.facts.join("\n"), /Узлы: в этом уроке 1, удержано всего 1/);
  assert.equal(journal.transcript_cap, 40);

  assert.ok(asked[0]?.tools?.some((tool) => tool.name === "probe_record"), "модели не отдали инструменты фазы замера");
  assert.ok(!asked.some((request) => JSON.stringify(request).includes("correct_choice")), "ключ проверки уехал в запрос");
  await app.close();
});

test("a free answer is graded in the same call, and the verdict names the mechanism", async () => {
  const { app } = lesson([
    ...prepared,
    (db, id) =>
      calls([
        ["c1", "step_open", { planNodeId: planNodes(db, id)[0]!.id }],
        ["c2", "set_phase", { to: "teaching", reason: "шаг открыт" }],
        ["c3", "check_ask", { kind: "explain", stem: "Сформулируй второе начало", reference: "энтропия не убывает" }],
      ]),
    () => "Напиши своими словами.",
    () => '{"status":"passed","missing":[]}',
  ]);

  const id = await create(app);
  await turn(app, id);
  const opened = await turn(app, id);
  assert.ok(
    names(opened.json()).every(([, ok]) => ok === true),
    JSON.stringify(names(opened.json())),
  );
  assert.match(await factsOf(app, id), /Открытая проверка chk_/);

  const answered = await answer(app, id, { text: "в замкнутой системе энтропия не убывает", confidence: 65 });
  assert.equal(answered.statusCode, 200, answered.body);
  assert.deepEqual(answered.json().answer.verdict, { status: "passed", reason: "reference_covered" });
  assert.match(await factsOf(app, id), /Открытых проверок нет/);
  await app.close();
});

test("an answer the grader cannot decide leaves the check open and says so", async () => {
  const { app } = lesson([
    ...prepared,
    (db, id) =>
      calls([
        ["c1", "step_open", { planNodeId: planNodes(db, id)[0]!.id }],
        ["c2", "set_phase", { to: "teaching", reason: "шаг открыт" }],
        ["c3", "check_ask", { kind: "explain", stem: "Сформулируй второе начало", reference: "энтропия не убывает" }],
      ]),
    () => "Напиши своими словами.",
    () => "Ну, ответ такой: не знаю как сказать",
    () => "Извини, не умею в JSON",
  ]);

  const id = await create(app);
  await turn(app, id);
  await turn(app, id);

  const answered = await answer(app, id, { text: "как-то так", confidence: 30 });
  assert.equal(answered.statusCode, 409, answered.body);
  assert.equal(answered.json().code, "judge_shape");
  assert.match(await factsOf(app, id), /Открытая проверка chk_/, "проверка осталась открытой");
  await app.close();
});

test("the learner speaks between checks, and the teacher hears it", async () => {
  const { app, asked } = lesson([
    () => calls([["a1", "set_phase", { to: "probing", reason: "замер" }]]),
    () => "Что происходит с чаем, когда он остывает?",
    () => "Почему так думаешь?",
  ]);
  const id = await create(app);

  const said = await app.inject({ method: "POST", url: `/api/sessions/${id}/say`, headers: auth, payload: { text: "  тепло уходит в стол  " } });
  assert.equal(said.statusCode, 201, said.body);
  assert.equal(said.json().said.seq, 1);

  await turn(app, id);
  assert.ok(
    asked.some((request) => JSON.stringify(request.messages).includes("Ученик сказал: тепло уходит в стол")),
    "свободная реплика ученика не дошла до модели",
  );

  const blank = await app.inject({ method: "POST", url: `/api/sessions/${id}/say`, headers: auth, payload: { text: "   " } });
  assert.equal(blank.statusCode, 400);
  assert.equal(blank.json().code, "say_empty");

  const long = await app.inject({ method: "POST", url: `/api/sessions/${id}/say`, headers: auth, payload: { text: "а".repeat(4001) } });
  assert.equal(long.statusCode, 413);
  assert.equal(long.json().limit, 4000, "предел назван: экран скажет его, а не обрежет молча");

  const stranger = await app.inject({ method: "POST", url: "/api/sessions/сес_нет/say", headers: auth, payload: { text: "привет" } });
  assert.equal(stranger.statusCode, 404);
  await app.close();
});

test("an evaluator that dies leaves the answer and the check where they are", async () => {
  let asks = 0;
  const { app, db } = lesson([
    ...prepared,
    (db2, id) =>
      calls([
        ["c1", "step_open", { planNodeId: planNodes(db2, id)[0]!.id }],
        ["c2", "set_phase", { to: "teaching", reason: "шаг открыт" }],
        ["c3", "check_ask", { kind: "explain", stem: "Сформулируй второе начало", reference: "энтропия не убывает" }],
      ]),
    () => "Напиши своими словами.",
    () => {
      asks += 1;
      throw new Error("модель не вернула ни текста, ни вызова");
    },
  ]);

  const id = await create(app);
  await turn(app, id);
  await turn(app, id);

  const answered = await answer(app, id, { text: "энтропия не убывает", confidence: 60 });
  assert.equal(answered.statusCode, 502, answered.body);
  assert.equal(answered.json().code, "judge_failed");
  assert.equal(asks, 1);

  const rows = db.prepare("select count(*) as n from answer").get() as { n: number };
  assert.equal(rows.n, 1, "ответ ученика не потерялся");
  assert.equal((db.prepare("select count(*) as n from verdict").get() as { n: number }).n, 0, "вердикта нет, пока некого слушать");
  assert.match(await factsOf(app, id), /Открытая проверка chk_/);
  await app.close();
});

test("without a configured model the lesson says so instead of pretending", async () => {
  const { app } = lesson();
  const id = await create(app);

  const turned = await turn(app, id);
  assert.equal(turned.statusCode, 503);
  assert.match(turned.json().error, /модель не настроена/);

  const journal = await app.inject({ url: `/api/sessions/${id}/journal`, headers: auth });
  assert.equal(journal.statusCode, 200, "журнал читается и без модели");
  assert.match(journal.json().journal.facts.join("\n"), /Фаза: start/);
  await app.close();
});

test("a model that does not answer is a bad gateway, not a blank lesson", async () => {
  const { app } = lesson([
    () => {
      throw new Error("соединение с моделью сброшено");
    },
  ]);
  const id = await create(app);

  const turned = await turn(app, id);
  assert.equal(turned.statusCode, 502);
  assert.match(turned.json().error, /учитель не ответил: соединение с моделью сброшено/);

  const journal = (await app.inject({ url: `/api/sessions/${id}/journal`, headers: auth })).json().journal as { calls_total: number };
  assert.equal(journal.calls_total, 0, "полухода в журнале не осталось");
  await app.close();
});

test("the routes refuse what is not theirs: no lesson, no token, no shapes", async () => {
  const { app } = lesson([() => "этот ход не должен состояться"]);
  const id = await create(app);

  assert.equal((await app.inject({ method: "POST", url: "/api/sessions/сес_нет/turn", headers: auth, payload: {} })).statusCode, 404);
  assert.equal(
    (await app.inject({ method: "POST", url: "/api/sessions/сес_нет/answer", headers: auth, payload: { confidence: 5 } })).statusCode,
    404,
  );
  assert.equal((await app.inject({ url: `/api/sessions/${id}/journal` })).statusCode, 401);
  assert.equal((await answer(app, id, { chosen: 0, confidence: 120 })).statusCode, 400);
  assert.equal((await answer(app, id, { chosen: -1, confidence: 50 })).statusCode, 400);
  assert.equal((await answer(app, id, { text: 12, confidence: 50 })).statusCode, 400);
  assert.equal((await app.inject({ url: `/api/sessions/${id}/journal?limit=0`, headers: auth })).statusCode, 400);
  assert.equal((await app.inject({ url: `/api/sessions/${id}/journal?limit=900`, headers: auth })).statusCode, 400);
  await app.close();
});
