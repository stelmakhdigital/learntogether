import test from "node:test";
import assert from "node:assert/strict";
import type { InjectOptions, LightMyRequestResponse } from "fastify";
import { scriptedTransport, type ScriptedReply } from "@lth/models";
import { startServer } from "../src/index.ts";

/* Ловушки проверки: «ключ вне списка», «вариант-дубль», «один вариант»,
   «ни одного варианта», «отметили два», «доклик по уже отвеченному». Каждая
   из них кончается отказом с внятными словами, а не вердиктом наугад: молча
   засчитанный мусор портит и карточку, и калибровку уверенности. */

function server(replies: (string | ScriptedReply)[]) {
  const transport = scriptedTransport(replies);
  const s = startServer({ dbFile: ":memory:", token: "t", transport });
  const call = async (
    method: "GET" | "POST",
    url: string,
    init: { body?: Record<string, unknown> } = {},
  ): Promise<LightMyRequestResponse> => {
    const opts: InjectOptions = {
      method,
      url,
      headers: { authorization: `Bearer ${s.token}` },
    };
    if (init.body !== undefined) opts.payload = init.body;
    return await s.app.inject(opts);
  };
  const newSession = async (): Promise<string> =>
    (await call("POST", "/v1/sessions", { body: { title: "урок" } })).json<{
      id: string;
    }>().id;
  const feed = async (): Promise<
    { type: string; actor: string; payload: Record<string, unknown> }[]
  > =>
    (await call("GET", `/v1/sessions/${lastId}/events`)).json<{
      events: {
        type: string;
        actor: string;
        payload: Record<string, unknown>;
      }[];
    }>().events;
  let lastId = "";
  const session = async (): Promise<string> => {
    lastId = await newSession();
    return lastId;
  };
  return { ...s, call, session, feed, transport };
}

const call_ = (name: string, args: Record<string, unknown>): ScriptedReply => ({
  text: "",
  toolCalls: [{ id: `c_${name}`, name, args }],
  stop: "unknown",
});

/** probe-вопрос не держат двери фаз, и он заводится в probing с первого хода. */
const ask = (args: Record<string, unknown>): ScriptedReply =>
  call_("check_ask", {
    prompt: "вопрос",
    reference: "эталон",
    plan_node: "off-path",
    purpose: "probe",
    ...args,
  });

/** Проверка уже стоит в скрипте хода: ход 1 — фаза, ход 2 — сам вопрос.
Здесь остаётся только прочитать её id из ленты. */
async function openProbe(
  s: ReturnType<typeof server>,
  id: string,
): Promise<string> {
  await s.call("POST", `/v1/sessions/${id}/turn`);
  await s.call("POST", `/v1/sessions/${id}/turn`);
  const events = await s.feed();
  const check = events.filter((e) => e.type === "check").at(-1);
  assert.ok(
    check,
    `проверка заведена: ${JSON.stringify(events.map((e) => e.type))}`,
  );
  return check.payload.check_id as string;
}

test("ключ вне списка не заводит проверку, а объясняет модели причину", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    ask({ options: ["верно", "неверно", "иногда"], correct_index: 5 }),
    "исправлюсь",
  ]);
  const id = await s.session();
  await s.call("POST", `/v1/sessions/${id}/turn`);
  await s.call("POST", `/v1/sessions/${id}/turn`);
  const events = await s.feed();
  assert.equal(
    events.filter((e) => e.type === "check").length,
    0,
    "проверки с таким ключом нет",
  );
  const failed = events.filter((e) => e.type === "tool_failed").at(-1);
  assert.equal(failed?.payload.tool, "check_ask");
  assert.match(
    String(failed?.payload.why),
    /correct_index/,
    "отказ называет поле",
  );
  assert.match(
    String(failed?.payload.why),
    /0…2/,
    "и подсказывает допустимый диапазон",
  );
  await s.close();
});

test("нецелый ключ тоже отказ: «1.5» не округляется до варианта", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    ask({ options: ["верно", "неверно"], correct_index: 1.5 }),
    "",
  ]);
  const id = await s.session();
  await s.call("POST", `/v1/sessions/${id}/turn`);
  await s.call("POST", `/v1/sessions/${id}/turn`);
  const events = await s.feed();
  assert.equal(events.filter((e) => e.type === "check").length, 0);
  assert.match(
    String(
      (await s.feed()).filter((e) => e.type === "tool_failed").at(-1)?.payload
        .why,
    ),
    /correct_index/,
  );
  await s.close();
});

test("варианты-дубли не заводятся: под ними ключ невозможно указать", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    // один и тот же вариант в двух разметках и регистрах — дубль по смыслу
    ask({ options: ["`*T`", "*t", "значение"], correct_index: 0 }),
    "",
  ]);
  const id = await s.session();
  await s.call("POST", `/v1/sessions/${id}/turn`);
  await s.call("POST", `/v1/sessions/${id}/turn`);
  const events = await s.feed();
  assert.equal(
    events.filter((e) => e.type === "check").length,
    0,
    "проверки с дублем нет",
  );
  assert.match(
    String(events.filter((e) => e.type === "tool_failed").at(-1)?.payload.why),
    /совпадают по смыслу/,
  );
  await s.close();
});

test("один вариант — отказ с подсказкой про свободный ответ", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    ask({ options: ["только этот"], correct_index: 0 }),
    "",
  ]);
  const id = await s.session();
  await s.call("POST", `/v1/sessions/${id}/turn`);
  await s.call("POST", `/v1/sessions/${id}/turn`);
  const events = await s.feed();
  assert.equal(events.filter((e) => e.type === "check").length, 0);
  assert.match(
    String(events.filter((e) => e.type === "tool_failed").at(-1)?.payload.why),
    /kind=free/,
  );
  await s.close();
});

test("пять вариантов не влезают: отказ, а не обрезанный список", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    ask({
      options: ["один", "два", "три", "четыре", "пять"],
      correct_index: 0,
    }),
    "",
  ]);
  const id = await s.session();
  await s.call("POST", `/v1/sessions/${id}/turn`);
  await s.call("POST", `/v1/sessions/${id}/turn`);
  const events = await s.feed();
  assert.equal(events.filter((e) => e.type === "check").length, 0);
  assert.match(
    String(events.filter((e) => e.type === "tool_failed").at(-1)?.payload.why),
    /четыре/,
  );
  await s.close();
});

test("ответ с индексом вне экрана отклонён, проверка продолжает ждать", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    ask({ options: ["верно", "неверно", "иногда"], correct_index: 0 }),
    "",
  ]);
  const id = await s.session();
  const checkId = await openProbe(s, id);
  const asked = s.transport.asked.length;

  const wild = await s.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: checkId, answer: 9 },
  });
  assert.equal(wild.statusCode, 400, "индекса 9 на экране нет");
  assert.match(String(wild.json<{ error: string }>().error), /варианта 9 нет/);
  assert.equal(
    (await s.feed()).some((e) => e.type === "verdict"),
    false,
    "вердикта нет",
  );

  const half = await s.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: checkId, answer: 1.5 },
  });
  assert.equal(half.statusCode, 400, "половинка индекса — не позиция");

  const ok = await s.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: checkId, answer: 0 },
  });
  assert.equal(ok.statusCode, 200, "нормальный ответ проходит после отказа");
  assert.equal(
    s.transport.asked.length,
    asked,
    "выбор оценивает ключ, а не модель",
  );
  await s.close();
});

test("обычному вопросу не подходят ни список отметок, ни пустота", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    ask({ options: ["верно", "неверно"], correct_index: 0 }),
    "",
  ]);
  const id = await s.session();
  const checkId = await openProbe(s, id);

  const two = await s.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: checkId, answer: [0, 1] },
  });
  assert.equal(two.statusCode, 400, "список отметок — не ответ");
  assert.equal(
    two.json<{ code?: string }>().code ?? "answer_args",
    "answer_args",
  );

  const none = await s.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: checkId, answer: "" },
  });
  assert.equal(none.statusCode, 400, "ничего не отмечено — не ответ");
  assert.equal(none.json<{ code: string }>().code, "answer_args");

  const nul = await s.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: checkId, answer: null },
  });
  assert.equal(nul.statusCode, 400);
  assert.equal(
    (await s.feed()).some((e) => e.type === "verdict"),
    false,
    "ни одна попытка не оценилась",
  );
  await s.close();
});

test("доклик по уже отвеченному — 409, а не второй вердикт", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    ask({ options: ["верно", "неверно"], correct_index: 0 }),
    "",
  ]);
  const id = await s.session();
  const checkId = await openProbe(s, id);

  const first = await s.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: checkId, answer: 0 },
  });
  assert.equal(first.statusCode, 200);
  const second = await s.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: checkId, answer: 1 },
  });
  assert.equal(
    second.statusCode,
    409,
    "второй ответ по той же карточке отклонён",
  );
  assert.equal(
    second.json<{ error: string }>().error,
    "эта проверка не открыта",
  );
  const verdicts = (await s.feed()).filter((e) => e.type === "verdict");
  assert.equal(verdicts.length, 1, "вердикт ровно один");
  /* порядок на экране перемешан по id, поэтому сверяем не угаданный ответ,
     а то, что вердикт честно вычислен из отметки и ключа */
  const card = verdicts[0]!.payload;
  assert.equal(
    card.verdict,
    card.answer === card.correct ? "correct" : "incorrect",
    "вердикт = отметка против ключа, вторым кликом не перезаписан",
  );
  await s.close();
});

test("«не знаю» и «пропустить» — акты ученика, а не текст для оценщика", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    ask({ options: ["верно", "неверно"], correct_index: 0 }),
    // вопрос передаёт ход: модель за ним не дёргается, поэтому следующий
    // вопрос — следующая реплика, без пустых заполнителей между ними
    ask({ options: ["верно", "неверно"], correct_index: 1 }),
    "",
  ]);
  const id = await s.session();
  const first = await openProbe(s, id);
  const asked = s.transport.asked.length;

  const unknown = await s.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: first, answer: "unknown" },
  });
  assert.equal(unknown.statusCode, 200);
  assert.equal(unknown.json<{ verdict: string }>().verdict, "unknown_admitted");
  assert.equal(
    s.transport.asked.length,
    asked,
    "слово «unknown» не уезжало на оценку",
  );

  await s.call("POST", `/v1/sessions/${id}/turn`);
  const second = (await s.feed()).filter((e) => e.type === "check").at(-1);
  assert.ok(second, "следующий вопрос заведен");
  const pass = await s.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: second.payload.check_id, answer: "pass" },
  });
  assert.equal(pass.statusCode, 200);
  assert.equal(pass.json<{ verdict: string }>().verdict, "no_answer");
  await s.close();
});

/* ── «отметь все верные» и ловушка «верных нет» (2026-12-26) ─────────────── */

/** Лента читается целиком, а интересует всегда последнее событие нужного
    рода: helper называет причину падения, если события нет. */
type FeedEvent = { type: string; payload: Record<string, unknown> };
const lastPayload = (events: readonly FeedEvent[], type: string): Record<string, unknown> => {
  const row = events.filter((event) => event.type === type).at(-1);
  assert.ok(row !== undefined, `событие ${type} есть в ленте`);
  return row.payload;
};
const lastWhy = (events: readonly FeedEvent[]): string => String(lastPayload(events, "tool_failed").why);
/** Вариант по индексу: список короткая, и выход за его край — ошибка теста,
    а не тихий undefined в indexOf. */
const at = (list: readonly string[], index: number): string => {
  const value = list[index];
  assert.ok(value !== undefined, `варианта ${index} нет в списке`);
  return value;
};

/** Многоверный вопрос заводится списком correct_indices; пустой список — это
    «ни один вариант не верен», и отвечает на него ученик пустой отметкой. */
const askMany = (args: Record<string, unknown>): ScriptedReply =>
  call_("check_ask", {
    prompt: "вопрос",
    reference: "эталон",
    plan_node: "off-path",
    purpose: "probe",
    ...args,
  });

test("«отметь все верные» заводится и ждёт полное множество", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    askMany({ options: ["держит", "не держит", "тоже держит"], correct_indices: [0, 2] }),
    "",
  ]);
  const id = await s.session();
  const checkId = await openProbe(s, id);

  const events = await s.feed();
  const check = lastPayload(events, "check");
  assert.equal(check.multi, true, "на экран лёг признак многоверности");

  /* Отметка [0] — позиция на перемешанном экране, и она может быть как верной,
     так и дистрактором: неполный набор проваливается в любом из этих случаев. */
  const partial = await s.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: checkId, answer: [0] },
  });
  assert.equal(partial.statusCode, 200);
  assert.equal(partial.json<{ verdict: string }>().verdict, "incorrect", "один из двух — не ответ");

  const card = lastPayload(await s.feed(), "verdict");
  const shownOptions = check.options as string[];
  assert.deepEqual(
    card.correct,
    [0, 2]
      .map((index) => shownOptions.indexOf(at(["держит", "не держит", "тоже держит"], index)))
      .filter((index) => index >= 0),
    "на провод уехал весь ключ позициями экрана",
  );

  const again = await s.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: checkId, answer: [0, 2] },
  });
  assert.equal(again.statusCode, 409, "доклик по оценённой карточке не пересудит вердикт");
  await s.close();
});

test("многоверный вопрос судит по множеству, а не по порядку кликов", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    askMany({ options: ["a", "b", "c", "d"], correct_indices: [1, 3] }),
    "",
  ]);
  const id = await s.session();
  const checkId = await openProbe(s, id);
  const shown = await s.call("GET", `/v1/sessions/${id}/events`);
  const check = lastPayload(
    shown.json<{ events: { type: string; payload: Record<string, unknown> }[] }>().events,
    "check",
  );
  const order = check.options as string[];
  /* ключ [1,3] лежит в порядке создания; экран показывает перемешанный список,
     поэтому отмечать надо те позиции, куда переехали верные варианты */
  const keyPositions = [1, 3]
    .map((index) => order.indexOf(at(["a", "b", "c", "d"], index)))
    .filter((index) => index >= 0);
  const reversed = [...keyPositions].reverse();

  const hit = await s.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: checkId, answer: reversed },
  });
  assert.equal(hit.statusCode, 200);
  assert.equal(hit.json<{ verdict: string }>().verdict, "correct", "те же отметки в обратном порядке");
  await s.close();
});

test("ловушка «верных нет»: засчитывается пустая отметка, любая буква — провал", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    askMany({ options: ["правильно A", "правильно B", "дистрактор"], correct_indices: [] }),
    "",
  ]);
  const id = await s.session();
  const checkId = await openProbe(s, id);
  const asked = s.transport.asked.length;

  const trap = await s.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: checkId, answer: [] },
  });
  assert.equal(trap.statusCode, 200);
  assert.equal(trap.json<{ verdict: string }>().verdict, "correct", "пусто при пустом ключе — зачёт");
  assert.equal(s.transport.asked.length, asked, "оценщик не дёргался");

  const card = lastPayload(await s.feed(), "verdict");
  assert.deepEqual(card.correct, [], "на провод лёг пустой ключ");
  assert.deepEqual(card.answer, [], "и пустая отметка");
  await s.close();
});

test("ловушка не прощает ни одной отметки", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    askMany({ options: ["казалось верным", "тоже казалось"], correct_indices: [] }),
    "",
  ]);
  const id = await s.session();
  const checkId = await openProbe(s, id);
  const miss = await s.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: checkId, answer: [0] },
  });
  assert.equal(miss.statusCode, 200);
  assert.equal(miss.json<{ verdict: string }>().verdict, "incorrect");
  await s.close();
});

test("число многоверному вопросу и список обычному — отказ, карточка ждёт дальше", async () => {
  const many = server([
    call_("phase_set", { phase: "probing" }),
    askMany({ options: ["a", "b", "c"], correct_indices: [0, 2] }),
    "",
  ]);
  const id = await many.session();
  const checkId = await openProbe(many, id);

  const single = await many.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: checkId, answer: 0 },
  });
  assert.equal(single.statusCode, 400, "одна позиция там, где ждут несколько");
  assert.match(String(single.json<{ error: string }>().error), /отмечают все верные/);
  assert.equal((await many.feed()).some((e) => e.type === "verdict"), false);

  const wild = await many.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: checkId, answer: [0, 7] },
  });
  assert.equal(wild.statusCode, 400, "отмеченного варианта нет на экране");
  assert.match(String(wild.json<{ error: string }>().error), /варианта 7 нет/);

  /* верные варианты лежат в порядке создания, экран перемешан — отмечаем те
     позиции, куда они переехали */
  const order = lastPayload(await many.feed(), "check").options as string[];
  const keyPositions = [0, 2]
    .map((index) => order.indexOf(at(["a", "b", "c"], index)))
    .filter((index) => index >= 0);

  const ok = await many.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: checkId, answer: keyPositions },
  });
  assert.equal(ok.statusCode, 200, "правильная отметка проходит после отказов");
  assert.equal(ok.json<{ verdict: string }>().verdict, "correct");
  await many.close();
});

test("ключевые поля модели: оба сразу, верные все варианты, пустой ключ без multi", async () => {
  const both = server([
    call_("phase_set", { phase: "probing" }),
    askMany({ options: ["a", "b"], correct_index: 0, correct_indices: [0] }),
    "",
  ]);
  const id = await both.session();
  await both.call("POST", `/v1/sessions/${id}/turn`);
  await both.call("POST", `/v1/sessions/${id}/turn`);
  let events = await both.feed();
  assert.equal(events.filter((e) => e.type === "check").length, 0);
  assert.match(lastWhy(events), /вместе/);
  await both.close();

  const allRight = server([
    call_("phase_set", { phase: "probing" }),
    askMany({ options: ["a", "b", "c"], correct_indices: [0, 1, 2] }),
    "",
  ]);
  const id2 = await allRight.session();
  await allRight.call("POST", `/v1/sessions/${id2}/turn`);
  await allRight.call("POST", `/v1/sessions/${id2}/turn`);
  events = await allRight.feed();
  assert.equal(events.filter((e) => e.type === "check").length, 0);
  assert.match(lastWhy(events), /дистрактор/);
  await allRight.close();

  const missing = server([
    call_("phase_set", { phase: "probing" }),
    askMany({ options: ["a", "b"] }),
    "",
  ]);
  const id3 = await missing.session();
  await missing.call("POST", `/v1/sessions/${id3}/turn`);
  await missing.call("POST", `/v1/sessions/${id3}/turn`);
  events = await missing.feed();
  assert.equal(events.filter((e) => e.type === "check").length, 0);
  assert.match(lastWhy(events), /correct_indices/);
  await missing.close();
});
