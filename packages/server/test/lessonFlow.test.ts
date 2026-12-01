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
type Step = (db: Db, sessionId: string) => string | Partial<Reply> | Promise<string | Partial<Reply>>;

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
        const answer = await step(db, (db.prepare("select id from session order by rowid desc limit 1").get() as { id: string }).id);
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
  assert.deepEqual(answered.json().answer.verdict, { status: "passed", reason: "matched", reason_code: "matched" });
  assert.equal(answered.json().answer.check, null, "второй проверки нет: одна открытая за раз");

  // Item 16, факт пути: проверка закрывается вместе с вердиктом (любым, и
  // not_yet тоже). Повторный ответ не принимается — 409 check_not_open,
  // ничего не дописано; честный путь — свободная реплика и новый вопрос.
  const again = await answer(app, id, { chosen: shown, confidence: 70 });
  assert.equal(again.statusCode, 409);
  assert.equal(again.json().code, "check_not_open");
  const said = await app.inject({
    method: "POST",
    url: `/api/sessions/${id}/say`,
    headers: auth,
    payload: { text: "я поняла, где именно ошиблась" },
  });
  assert.equal(said.statusCode, 201, said.body);
  const events0 = (await app.inject({ url: `/api/sessions/${id}/events?limit=200`, headers: auth })).json().events as { type: string }[];
  assert.equal(events0.filter((e) => e.type === "answer").length, 1, "второго ответа не записано");
  assert.ok(events0.some((e) => e.type === "say"), "свободное слово живёт в событиях");

  const third = await turn(app, id);
  assert.deepEqual(names(third.json()), [
    ["step_accept", true, null],
    ["node_record", true, null],
  ]);

  // B3/M-06: the teacher hears the server's verdict and names the
  // learner's choice by the option's words, not by the stored shuffle position.
  const heard = JSON.stringify(asked.at(-1)?.messages ?? []);
  assert.match(heard, /Сервер: проверка chk_\S+ → passed, matched/, "учитель не услышал вердикт");
  assert.ok(heard.includes("«энтропия»"), "выбор назван не показанным вариантом");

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
  // N2: what is held here is the shape of the whole wire — messages and tools.
  // The anti-leak rule has its own tests at each surface (journal body below,
  // prompt in prompt.test.ts), not a guess about a database column name.
  assert.ok(
    asked.every((request) => request.messages.length > 1 && (request.tools?.length ?? 0) > 0),
    "wire хода неполон: запрос модели — это messages + tools",
  );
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
  assert.deepEqual(answered.json().answer.verdict, { status: "passed", reason: "reference_covered", reason_code: "reference_covered" });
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
  assert.equal(turned.json().code, "model_not_configured", "отказ хода назван кодом, как /answer и /say");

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
  assert.equal(turned.json().code, "teacher_failed", "отказ хода назван кодом, как /answer и /say");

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

  // N1: the answer and «how I reasoned» carry the same ceiling /say names.
  const tooLong = await answer(app, id, { text: "а".repeat(4001), confidence: 50 });
  assert.equal(tooLong.statusCode, 413, tooLong.body);
  assert.equal(tooLong.json().code, "answer_too_long");
  assert.equal(tooLong.json().limit, 4000, "предел назван: экран покажет его, а не обрежет молча");
  assert.equal((await answer(app, id, { confidence: 50, reasoning: "б".repeat(4001) })).statusCode, 413);
  await app.close();
});

test("B1 N6 the journal shows the lesson's work without the key or the reference", async () => {
  const { app, db } = lesson([
    ...prepared,
    (db2, id) =>
      calls([
        ["c1", "step_open", { planNodeId: planNodes(db2, id)[0]!.id }],
        ["c2", "set_phase", { to: "teaching", reason: "шаг открыт" }],
        ["c3", "check_ask", { kind: "choice", stem: "Что не убывает?", options: ["ЭТО-НЕ-НАРУЖУ энтропия", "порядок", "шум"], correct: 0 }],
      ]),
    () => "Выбери вариант.",
    (db2, id) =>
      calls([
        ["d1", "step_open", { planNodeId: planNodes(db2, id)[1]!.id }],
        ["d2", "check_ask", { kind: "explain", stem: "Что такое энтропия?", reference: "ЭТАЛОН-НЕ-НАРУЖУ: мера числа состояний" }],
      ]),
    () => "Напиши своими словами.",
  ]);

  const id = await create(app);
  await turn(app, id);
  await turn(app, id);
  const facts = await factsOf(app, id);
  const checkId = /Открытая проверка (\S+) \(choice\)/.exec(facts)?.[1] ?? "";
  assert.match(checkId, /^chk_/);
  const first = await answer(app, id, { chosen: optionOrder(checkId, 3).indexOf(0), confidence: 70 });
  assert.equal(first.statusCode, 200, first.body);
  await turn(app, id);

  const response = await app.inject({ url: `/api/sessions/${id}/journal?limit=100`, headers: auth });
  assert.equal(response.statusCode, 200);
  const journal = response.json().journal as {
    calls: { name: string; args: Record<string, unknown>; denial: string | null; created_at: string }[];
    calls_total: number;
  };

  // The journal did not go quiet to hide the leak: calls are there, refusals read.
  const askedChecks = journal.calls.filter((call) => call.name === "check_ask");
  assert.equal(askedChecks.length, 2, "обе проверки остались видны в журнале");
  assert.ok(journal.calls.length > 5, "журнал — журнал, а не пустой список");
  assert.ok(journal.calls.every((call) => "denial" in call && "created_at" in call), "отказ читается у каждого вызова");
  const rows = db.prepare("select count(*) as n from tool_call where session_id = ?").get(id) as { n: number };
  assert.equal(journal.calls_total, rows.n, "calls_total — строки tool_call за уроком, без вытаскивания 100 000");

  // And there is nothing to leak: by the actual body of the route.
  assert.doesNotMatch(response.body, /"correct"|"reference"|correct_choice|ЭТАЛОН-НЕ-НАРУЖУ/);
  assert.doesNotMatch(response.body, /ЭТО-НЕ-НАРУЖУ/, "текст правильного варианта уехал в журнал");
  // The journal is newest first: [0] is the explain, [1] the answered choice.
  assert.deepEqual(askedChecks[0]!.args, { kind: "explain", stem: "Что такое энтропия?" }, "эталона в аргументах экрана нет");
  assert.deepEqual(askedChecks[1]!.args, { kind: "choice", stem: "Что не убывает?", options: 3 }, "варианты — числом, не списком");
  await app.close();
});

test("B2 a dead grader does not lock the lesson: the same answer is re-graded", async () => {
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
      throw new Error("оценщик упал");
    },
    () => '{"status":"passed","missing":[]}',
    () => calls([["e1", "step_accept", {}]]),
    () => "Принято.",
  ]);

  const id = await create(app);
  await turn(app, id);
  await turn(app, id);

  const failed = await answer(app, id, { text: "в замкнутой системе энтропия не убывает", confidence: 60 });
  assert.equal(failed.statusCode, 502, failed.body);
  assert.equal(failed.json().code, "judge_failed");
  assert.match(await factsOf(app, id), /Открытая проверка chk_/);

  const retry = await answer(app, id, { confidence: 60 });
  assert.equal(retry.statusCode, 200, retry.body);
  assert.deepEqual(retry.json().answer.verdict, { status: "passed", reason: "reference_covered", reason_code: "reference_covered" });
  assert.equal((db.prepare("select count(*) as n from answer").get() as { n: number }).n, 1, "переоценка не записала второй ответ");
  assert.match(await factsOf(app, id), /Открытых проверок нет/);

  const moved = await turn(app, id);
  assert.deepEqual(names(moved.json()), [["step_accept", true, null]], "урок идёт дальше: шаг принимается");
  await app.close();
});

test("B2 after judge_shape the retry grades the stored answer too", async () => {
  const { app } = lesson([
    ...prepared,
    (db2, id) =>
      calls([
        ["c1", "step_open", { planNodeId: planNodes(db2, id)[0]!.id }],
        ["c2", "set_phase", { to: "teaching", reason: "шаг открыт" }],
        ["c3", "check_ask", { kind: "explain", stem: "Сформулируй второе начало", reference: "энтропия не убывает" }],
      ]),
    () => "Напиши своими словами.",
    () => "Ну, ответ такой: не знаю как сказать",
    () => "Извини, не умею в JSON",
    () => '{"status":"not_yet","missing":["про замкнутую систему"]}',
  ]);

  const id = await create(app);
  await turn(app, id);
  await turn(app, id);

  const failed = await answer(app, id, { text: "энтропия растёт", confidence: 40 });
  assert.equal(failed.statusCode, 409, failed.body);
  assert.equal(failed.json().code, "judge_shape");

  const retry = await answer(app, id, { confidence: 40 });
  assert.equal(retry.statusCode, 200, retry.body);
  assert.deepEqual(retry.json().answer.verdict, {
    status: "not_yet",
    reason: "про замкнутую систему",
    reason_code: "judge_note",
    reason_data: { text: "про замкнутую систему" },
  });
  await app.close();
});

test("a wrong option: the wire carries the code and the shown position, not a sentence", async () => {
  const { app, db } = lesson([
    ...prepared,
    (db2, id) =>
      calls([
        ["c1", "step_open", { planNodeId: planNodes(db2, id)[0]!.id }],
        ["c2", "set_phase", { to: "teaching", reason: "шаг открыт" }],
        ["c3", "check_ask", { kind: "choice", stem: "Что не убывает?", options: ["энтропия", "порядок"], correct: 0 }],
      ]),
    () => "Выбери вариант.",
  ]);
  const id = await create(app);
  await turn(app, id);
  await turn(app, id);

  // Half of all check ids swap two options: the wrong position is derived the
  // same way the window reads the shown order (M-04), never guessed.
  // The journal hands the screen numbers, not only prose: same values the
  // model reads, each with the fact line it was born from.
  const journal = (await app.inject({ url: `/api/sessions/${id}/journal`, headers: auth })).json().journal;
  assert.equal(journal.state.plan.value, 3);
  assert.match(journal.state.plan.source, /План: 3 узел\(ов\)\./);
  assert.equal(journal.state.expectation.code, "open_check");
  assert.equal(journal.state.expectation.phase, "teaching");
  // Рейл берёт те же узлы, что и facts-блок: заголовок, «зачем», состояние.
  assert.deepEqual(
    journal.state.rail.plan.map((node: { title: string; status: string }) => [node.title, node.status]),
    [["корень", "now"], ["неубывание", "queue"], ["границы", "queue"]],
    "шаг открыт на первом узле — он «сейчас», остальные в очереди; принятого ещё нет",
  );
  assert.ok(journal.state.rail.plan.every((node: { why: string }) => node.why.length > 0), "why узла доезжает");

  const checkId = (db.prepare(`select id from "check"`).get() as { id: string }).id;
  const wrongChoice = (optionOrder(checkId, 2).indexOf(0) + 1) % 2;
  const wrong = await answer(app, id, { chosen: wrongChoice, confidence: 80 });
  assert.equal(wrong.statusCode, 200, wrong.body);
  assert.deepEqual(wrong.json().answer.verdict, {
    status: "not_yet",
    // The raw reason keeps the stored position (transcript & title); the wire
    // adds only the code — the shown number is the learner's, the stored one is ours.
    reason: `mismatched:${optionOrder(checkId, 2)[wrongChoice]}`,
    reason_code: "mismatched",
  });
  // The transcript tells the same story to a watching UI, and the answer row
  // carries its payload version (rows written earlier have none = version 0).
  const verdictEvent = JSON.parse(
    (db.prepare("select payload from event where type = 'verdict'").get() as { payload: string }).payload,
  ) as Record<string, unknown>;
  assert.equal(verdictEvent.reason_code, "mismatched");
  const answerEvent = JSON.parse(
    (db.prepare("select payload from event where type = 'answer'").get() as { payload: string }).payload,
  ) as Record<string, unknown>;
  assert.equal(answerEvent.v, 1, "версия payload прибита до первых живых уроков");
  await app.close();
});

test("two «grade again» clicks at once: one verdict on the record, the other refused by name", async () => {
  const slow = (text: string) => () => new Promise<string>((resolve) => setTimeout(() => resolve(text), 15));
  const { app, db } = lesson([
    ...prepared,
    (db2, id) =>
      calls([
        ["c1", "step_open", { planNodeId: planNodes(db2, id)[0]!.id }],
        ["c2", "set_phase", { to: "teaching", reason: "шаг открыт" }],
        ["c3", "check_ask", { kind: "explain", stem: "Сформулируй", reference: "энтропия не убывает" }],
      ]),
    () => "Напиши своими словами.",
    () => {
      throw new Error("оценщик упал");
    },
    slow('{"status":"passed","missing":[]}'),
    slow('{"status":"passed","missing":[]}'),
  ]);
  const id = await create(app);
  await turn(app, id);
  await turn(app, id);
  const failed = await answer(app, id, { text: "энтропия не убывает", confidence: 60 });
  assert.equal(failed.statusCode, 502, failed.body);

  // Both retries enter the route while the slow judge is still grading.
  const both = await Promise.all([answer(app, id, { confidence: 60 }), answer(app, id, { confidence: 60 })]);
  // The first grades and closes; the second is refused by name rather than
  // paying the model twice — a verdict never lands twice, and nobody sees a 500.
  assert.deepEqual(
    both.map((row) => row.statusCode).sort(),
    [200, 409],
    `один повтор получает вердикт, второй назван: ${both.map((row) => row.body).join(" / ")}`,
  );
  const winner = both.find((row) => row.statusCode === 200)!;
  assert.equal(winner.json().answer.verdict.reason_code, "reference_covered");
  const loser = both.find((row) => row.statusCode === 409)!;
  assert.equal(loser.json().code, "answer_in_progress");
  assert.equal((db.prepare("select count(*) as n from verdict").get() as { n: number }).n, 1, "вердикт записан ровно один раз");
  await app.close();
});

test("a retry body that brings new words is refused out loud, and the reasoning is kept", async () => {
  const { app, db } = lesson([
    ...prepared,
    (db2, id) =>
      calls([
        ["c1", "step_open", { planNodeId: planNodes(db2, id)[0]!.id }],
        ["c2", "set_phase", { to: "teaching", reason: "шаг открыт" }],
        ["c3", "check_ask", { kind: "explain", stem: "Сформулируй", reference: "энтропия не убывает" }],
      ]),
    () => "Напиши своими словами.",
    () => {
      throw new Error("оценщик упал");
    },
    () => '{"status":"passed","missing":[]}',
  ]);
  const id = await create(app);
  await turn(app, id);
  await turn(app, id);
  assert.equal((await answer(app, id, { text: "энтропия не убывает", confidence: 60 })).statusCode, 502);

  const retry = await answer(app, id, { confidence: 60, text: "новое слово", reasoning: "я шла от границы системы" });
  assert.equal(retry.statusCode, 200, retry.body);
  assert.match(retry.json().answer.notice ?? "", /свободные реплики идут в \/say/, "игнор сказан вслух, а не молча");
  assert.equal((db.prepare("select count(*) as n from answer").get() as { n: number }).n, 1, "второго ответа нет");
  const self = (db.prepare("select count(*) as n from event where type = 'self_explanation'").get() as { n: number }).n;
  assert.equal(self, 1, "M-11: рассуждение из тела повтора записано голосом ученика");
  await app.close();
});

test("while the first verdict is on its way, a second answer is refused by name", async () => {
  let release: (reply: string) => void = () => {};
  const gate = new Promise<string>((resolve) => {
    release = resolve;
  });
  const { app } = lesson([
    ...prepared,
    (db2, id) =>
      calls([
        ["c1", "step_open", { planNodeId: planNodes(db2, id)[0]!.id }],
        ["c2", "set_phase", { to: "teaching", reason: "шаг открыт" }],
        ["c3", "check_ask", { kind: "explain", stem: "Сформулируй", reference: "энтропия не убывает" }],
      ]),
    () => "Напиши своими словами.",
    () => gate,
    () => '{"status":"passed","missing":[]}',
  ]);
  const id = await create(app);
  await turn(app, id);
  await turn(app, id);
  const first = answer(app, id, { text: "энтропия не убывает", confidence: 60 });
  // Первый запрос внутри оценщика; второй не должен заплатить за модель второй раз.
  await new Promise((resolve) => setTimeout(resolve, 50));
  const second = await answer(app, id, { text: "ещё и ещё", confidence: 60 });
  assert.equal(second.statusCode, 409, second.body);
  assert.equal(second.json().code, "answer_in_progress");
  release('{"status":"passed","missing":[]}');
  const firstRow = await first;
  assert.equal(firstRow.statusCode, 200, firstRow.body);
  assert.equal(firstRow.json().answer.verdict.status, "passed");
  await app.close();
});
