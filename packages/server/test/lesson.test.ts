import test from "node:test";
import assert from "node:assert/strict";
import type { InjectOptions, LightMyRequestResponse } from "fastify";
import { scriptedTransport, type ChatRequest, type ScriptedReply } from "@lth/models";
import { shownOrder } from "@lth/domain";
import { startServer } from "../src/index.ts";
import { seedGradedProbes } from "./seedProbes.ts";

function server(replies: (string | ScriptedReply)[] = []) {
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
  return { ...s, call, newSession, transport };
}

const call_ = (name: string, args: Record<string, unknown>): ScriptedReply => ({
  text: "",
  toolCalls: [{ id: `c_${name}`, name, args }],
  stop: "unknown",
});

test("without a configured model the turn says so, it does not hang", async () => {
  const s = startServer({ dbFile: ":memory:", token: "t" });
  const id = (await s.app.inject({ method: "POST", url: "/v1/sessions", headers: { authorization: `Bearer ${s.token}` }, payload: { title: "x" } })).json<{ id: string }>().id;
  const r = await s.app.inject({ method: "POST", url: `/v1/sessions/${id}/turn`, headers: { authorization: `Bearer ${s.token}` } });
  assert.equal(r.statusCode, 503);
  await s.close();
});

test("a turn runs tools under phase rights and writes the transcript", async () => {
  const s = server([
    call_("say", { text: "привет, разберём энтропию" }),
    call_("aim_set", { aim: "разобрать энтропию", ready_when: "объясню без конспекта" }),
    call_("phase_set", { phase: "probing" }),
    "готов спросить",
  ]);
  const id = await s.newSession();
  const turn = await s.call("POST", `/v1/sessions/${id}/turn`);
  assert.equal(turn.statusCode, 200);
  const result = turn.json<{ tail: number; limitHit: boolean }>();
  assert.equal(result.limitHit, false);
  // Переход фазы передаёт ход ученику: акт смены фазы — последний в ходе,
  // финальная проза следующего хода дождётся своего хода.
  assert.equal(result.tail, 6, "каждый акт — своя строка");

  const feed = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{ events: { type: string }[] }>();
  // Contract of the transcript: every executed tool leaves a trace line next to
  // the rich event it produced — the feed can be read against the server log.
  assert.deepEqual(
    feed.events.map((e) => e.type),
    ["say", "tool", "aim", "tool", "phase", "tool"],
    "акт каждого инструмента — в ленте, ход закрыт передачей",
  );
  await s.close();
});

test("a tool the phase forbids is refused and recorded, the model learns why", async () => {
  const s = server([
    call_("check_ask", { prompt: "вопрос", options: ["а", "б"], correct_index: 0, reference: "эталон: мера микросостояний" }),
    "отказали — ладно",
  ]);
  const id = await s.newSession();
  await s.call("POST", `/v1/sessions/${id}/turn`);
  const feed = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{ events: { type: string }[] }>();
  assert.deepEqual(
    feed.events.map((e) => e.type),
    ["tool_denied", "say"],
    "в start проверка не задаётся, а чем модель закончила ход — читается",
  );

  const asked = s.transport.asked[0] as ChatRequest;
  const names = (asked.tools as { function: { name: string } }[]).map((t) => t.function.name);
  assert.ok(!names.includes("check_ask"), "схема недоступного инструмента не доезжает до модели");
  assert.ok(names.includes("say") && !names.includes("check_ask"), "схемы приходят по правам фазы");
  await s.close();
});

test("while a question waits for an answer, the teacher may not stack a second one", async () => {
  // Гора открытых вопросов делала ответ рулеткой: экран включает последний,
  // а сервер считал открытым первый — ученик получал «эта проверка не
  // открыта» на карточке, которую видел перед собой.
  const s = server([
    call_("phase_set", { phase: "probing" }),
    call_("check_ask", { prompt: "первый", options: ["а", "б"], correct_index: 0, reference: "эталон" }),
    call_("check_ask", { prompt: "второй", options: ["а", "б"], correct_index: 0, reference: "эталон" }),
    "",
  ]);
  const id = await s.newSession();
  // ход 1: переход фазы (передаёт ход). ход 2: первая проверка — и на ней
  // ход закрыт: вторая того же хода не заведена бы быть не могла
  await s.call("POST", `/v1/sessions/${id}/turn`);
  await s.call("POST", `/v1/sessions/${id}/turn`);
  const feed = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{ events: { type: string; payload: { tool?: string; check_id?: string } }[] }>();
  assert.deepEqual(
    feed.events.map((e) => e.type),
    ["phase", "tool", "check", "tool"],
    "один вопрос на ход: второй даже не дёрнулся",
  );
  assert.equal(feed.events.filter((e) => e.type === "check").length, 1);

  const checkId = feed.events.find((e) => e.type === "check")?.payload.check_id;
  assert.ok(checkId !== undefined, "единственный вопрос заведён");
  const answered = await s.call("POST", `/v1/sessions/${id}/answer`, { body: { check_id: checkId, answer: 0 } });
  assert.equal(answered.statusCode, 200, "единственный открытый вопрос отвечаетается");
  await s.close();
});

test("a teacher who answers in prose instead of a tool call still reaches the learner", async () => {
  // Живая модель (квантованная, локальная) нередко отвечает текстом и не зовёт
  // ни один инструмент. Раньше такой ход молча пропадал: на экране оставалась
  // одна свёрнутая строка рассуждения, а 3.2k входных токенов сгорали.
  const s = server(["Ответ: 5 — последний индекс это длина минус один."]);
  const id = await s.newSession();
  const turn = await s.call("POST", `/v1/sessions/${id}/turn`);
  assert.equal(turn.statusCode, 200);
  const feed = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{ events: { type: string; actor: string; payload: { text?: string } }[] }>();
  assert.deepEqual(feed.events.map((e) => [e.type, e.actor]), [["say", "teacher"]], "текст финального канала — реплика учителя");
  assert.equal(feed.events[0]!.payload.text, "Ответ: 5 — последний индекс это длина минус один.");
  await s.close();
});

test("text alongside a tool call is chatter and stays out of the feed", async () => {
  const s = server([{ text: "сейчас спрошу", toolCalls: [{ id: "c1", name: "say", args: { text: "Что такое энтропия?" } }], stop: "unknown" }, ""]);
  const id = await s.newSession();
  await s.call("POST", `/v1/sessions/${id}/turn`);
  const feed = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{ events: { type: string; payload: { text?: string } }[] }>();
  const said = feed.events.filter((e) => e.type === "say").map((e) => e.payload.text);
  assert.deepEqual(said, ["Что такое энтропия?"], "в ленте только то, что учитель сказал инструментом");
  await s.close();
});

test("the learner answer is graded on the server, the wire never carries the key", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    call_("check_ask", { prompt: "Что растёт в замкнутой системе?", options: ["энтропия", "порядок"], correct_index: 0, reference: "эталон: мера микросостояний" }),
    "жду ответа",
  ]);
  const id = await s.newSession();
  await s.call("POST", `/v1/sessions/${id}/turn`);
  // проверка — следующий ход: переход фазы передал ход ученику
  await s.call("POST", `/v1/sessions/${id}/turn`);

  const feed = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{ events: { type: string; payload: Record<string, unknown> }[] }>();
  const checkEvent = feed.events.find((e) => e.type === "check")!;
  assert.equal("correct_index" in checkEvent.payload, false, "ключ не уезжает на провод");
  assert.equal("correctIndex" in checkEvent.payload, false);

  const wrong = await s.call("POST", `/v1/sessions/${id}/answer`, {
    // shown position of «порядок» (stored index 1): the learner answers on screen
    body: { check_id: checkEvent.payload["check_id"], answer: shownOrder(checkEvent.payload["check_id"] as string, 2).indexOf(1) },
  });
  assert.equal(wrong.statusCode, 200);
  assert.equal(wrong.json<{ verdict: string }>().verdict, "incorrect");

  const again = await s.call("POST", `/v1/sessions/${id}/answer`, {
    body: { check_id: checkEvent.payload["check_id"], answer: 0 },
  });
  assert.equal(again.statusCode, 409, "оценённая проверка закрыта");
  await s.close();
});

test("probing closes over graded probes — one point does not draw the path", async () => {
  const s = server([call_("phase_set", { phase: "probing" }), call_("phase_set", { phase: "planned" })]);
  const id = await s.newSession();
  seedGradedProbes(s.db, id, 1);
  await s.call("POST", `/v1/sessions/${id}/turn`);
  await s.call("POST", `/v1/sessions/${id}/turn`);
  const feed = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{
    events: { type: string; payload: Record<string, unknown> }[];
  }>();
  assert.equal(
    feed.events.some((e) => e.type === "phase" && e.payload["phase"] === "planned"),
    false,
    "по одному проб путь не рисуется: одна точка — не граница",
  );
  const lastWhy = feed.events.filter((e) => e.type === "tool_failed").at(-1)?.payload["why"];
  const refusal = typeof lastWhy === "string" ? lastWhy : "";
  assert.match(refusal, /3 оценённых проб/, "отказ называется числом, а не «сначала проверь»");
  assert.match(refusal, /сейчас 1/, "отказ пересчитывает пробы по факту");
  await s.close();
});

test("three graded probes open the path", async () => {
  const s = server([call_("phase_set", { phase: "probing" }), call_("phase_set", { phase: "planned" })]);
  const id = await s.newSession();
  seedGradedProbes(s.db, id, 3);
  await s.call("POST", `/v1/sessions/${id}/turn`);
  await s.call("POST", `/v1/sessions/${id}/turn`);
  const feed = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{
    events: { type: string; payload: Record<string, unknown> }[];
  }>();
  assert.ok(
    feed.events.some((e) => e.type === "phase" && e.payload["phase"] === "planned"),
    "три оценённых проб открывают planned",
  );
  await s.close();
});

test("one turn at a time: the second request gets 409 while the first is in flight", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((done) => (release = done));
  // Replace the scripted transport with one that stays inside the call.
  const slow = {
    label: "slow",
    describe: () => ({ endpoint: "s", model: "m", keyPresent: false }),
    chat: async () => {
      await gate;
      return { text: "готово", toolCalls: [], usage: null, stop: "stop" as const, model: "m" };
    },
  };
  // The slow transport holds the first turn open so the second one must hit
  // the one-turn lock.
  const s2 = startServer({ dbFile: ":memory:", token: "t", transport: slow });
  await s2.app.ready();
  const id2 = (
    await s2.app.inject({
      method: "POST",
      url: "/v1/sessions",
      headers: { authorization: `Bearer ${s2.token}` },
      payload: { title: "x" },
    })
  ).json<{ id: string }>().id;
  const first = s2.app.inject({ method: "POST", url: `/v1/sessions/${id2}/turn`, headers: { authorization: `Bearer ${s2.token}` } });
  // One pump: the first handler must have reached the lock before we ask again.
  await new Promise((pump) => setImmediate(pump));
  const second = await s2.app.inject({ method: "POST", url: `/v1/sessions/${id2}/turn`, headers: { authorization: `Bearer ${s2.token}` } });
  assert.equal(second.statusCode, 409);
  release();
  assert.equal((await first).statusCode, 200);
  await s2.close();
});

test("a stopped turn is a fact in the transcript, not silence", async () => {
  const stopping = {
    label: "останавливающаяся",
    describe: () => ({ endpoint: "нет", model: "нет", keyPresent: false }),
    chat: () => Promise.resolve({ text: "", toolCalls: [], usage: null, stop: "aborted" as const, model: null }),
  };
  const s = startServer({ dbFile: ":memory:", token: "t", transport: stopping });
  const id = (await s.app.inject({ method: "POST", url: "/v1/sessions", headers: { authorization: `Bearer ${s.token}` }, payload: { title: "стоп" } })).json<{ id: string }>().id;
  const turn = await s.app.inject({ method: "POST", url: `/v1/sessions/${id}/turn`, headers: { authorization: `Bearer ${s.token}` } });
  assert.equal(turn.statusCode, 200);
  assert.equal(turn.json<{ stop: string }>().stop, "aborted");
  const feed = await s.app.inject({ method: "GET", url: `/v1/sessions/${id}/events`, headers: { authorization: `Bearer ${s.token}` } });
  const types = (feed.json<{ events: { type: string }[] }>().events).map((e) => e.type);
  assert.ok(types.includes("turn_stopped"), "ход остановлен записан");
  await s.close();
});

test("an old transcript rides as a digest, the tail stays verbatim", async () => {
  const { transcriptMessages, TRANSCRIPT_EVENTS_LIMIT, TRANSCRIPT_TAIL } = await import("../src/teach.ts");
  const events = Array.from({ length: TRANSCRIPT_EVENTS_LIMIT + 20 }, (_, i) => ({
    id: `e${i}`,
    session_id: "s",
    seq: i + 1,
    type: "say",
    actor: i % 2 === 0 ? ("teacher" as const) : ("learner" as const),
    payload: { text: `реплика ${i}` },
    created_at: "2026-01-01T00:00:00Z",
  }));
  const messages = transcriptMessages(events, { aim: "разобрать энтропию", ready_when: "объясню сам", phase: "teaching" });
  assert.equal(messages.length, TRANSCRIPT_TAIL + 1, "дайджест + хвост дословно");
  assert.match(messages[0]!.content, /^\[сжатый протокол\]/);
  assert.match(messages[0]!.content, /разобрать энтропию/);
  assert.match(messages.at(-1)!.content, new RegExp(`реплика ${events.length - 1}`));
  const short = transcriptMessages(events.slice(-5), { aim: null, ready_when: null, phase: "start" });
  assert.equal(short.length, 5, "до предела — без дайджеста");
});

test("teacher's reasoning rides the feed as a block and never returns into context", async () => {
  const s = server([
    { ...call_("say", { text: "привет, разберём энтропию" }), reasoning: "начну с проверочного вопроса" },
    "готово",
  ]);
  const id = await s.newSession();
  await s.call("POST", `/v1/sessions/${id}/turn`);
  const feed = await s.call("GET", `/v1/sessions/${id}/events`);
  const thinking = feed
    .json<{ events: { type: string; payload: { text?: string } }[] }>()
    .events.filter((e) => e.type === "thinking");
  assert.equal(thinking.length, 1, "размышление записано в ленту");
  assert.equal(thinking[0]!.payload.text, "начну с проверочного вопроса");
  const secondCall = s.transport.asked[1]!;
  assert.ok(
    !JSON.stringify(secondCall.messages).includes("начну с проверочного вопроса"),
    "в контекст модели размышление не попало",
  );
  await s.close();
});

test("transcript building drops thinking events outright", async () => {
  const { transcriptMessages } = await import("../src/teach.ts");
  const events = [
    {
      id: "e1",
      session_id: "s",
      seq: 1,
      type: "thinking",
      actor: "teacher" as const,
      payload: { text: "думаю" },
      created_at: "2026-01-01T00:00:00Z",
    },
    {
      id: "e2",
      session_id: "s",
      seq: 2,
      type: "say",
      actor: "teacher" as const,
      payload: { text: "сказано вслух" },
      created_at: "2026-01-01T00:00:01Z",
    },
  ];
  const messages = transcriptMessages(events, { aim: null, ready_when: null, phase: "teaching" });
  assert.equal(messages.length, 1, "размышление — не реплика контекста");
  assert.equal(messages[0]!.content, "сказано вслух");
});

test("a practice session gets the practice briefing and keeps the same phases", async () => {
  const s = server(["ok"]);
  const id = (await s.call("POST", "/v1/sessions", { body: { title: "пилотирование", kind: "practice" } }))
    .json<{ id: string }>()
    .id;
  const detail = (await s.call("GET", `/v1/sessions/${id}`)).json<{ lesson: { kind: string; phase: string } }>();
  assert.equal(detail.lesson.kind, "practice");
  assert.equal(detail.lesson.phase, "start", "машина фаз общая");
  const teach = (await s.call("POST", "/v1/sessions", { body: { title: "энтропия" } })).json<{ id: string }>().id;
  const teachDetail = (await s.call("GET", `/v1/sessions/${teach}`)).json<{ lesson: { kind: string } }>();
  assert.equal(teachDetail.lesson.kind, "teach", "без поля — урок как раньше");
  await s.close();
  const { teacherBriefing } = await import("../src/teach.ts");
  assert.notEqual(teacherBriefing("start", "practice"), teacherBriefing("start", "teach"));
  assert.match(teacherBriefing("teaching", "practice"), /практика/);
});

test("material joins the transcript whole and shows the model its head", async () => {
  const s = server(["ok"]);
  const id = await s.newSession();
  const big = "начало лекции\n" + "x".repeat(7000);
  const sent = await s.call("POST", `/v1/sessions/${id}/material`, { body: { name: "лекция.md", text: big } });
  assert.equal(sent.statusCode, 200);
  const feed = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{
    events: { type: string; payload: { name?: string; text?: string } }[];
  }>();
  const material = feed.events.find((e) => e.type === "material")!;
  assert.equal(material.payload.name, "лекция.md");
  assert.equal(material.payload.text, big, "в ленте материал целиком");
  const empty = await s.call("POST", `/v1/sessions/${id}/material`, { body: { name: "пусто.txt", text: "   " } });
  assert.equal(empty.statusCode, 400);
  const huge = await s.call("POST", `/v1/sessions/${id}/material`, {
    body: { name: "том.txt", text: "y".repeat(200_001) },
  });
  assert.equal(huge.statusCode, 413);
  await s.close();

  const { transcriptMessages } = await import("../src/teach.ts");
  const messages = transcriptMessages(
    [
      {
        id: "e1",
        session_id: "s",
        seq: 1,
        type: "material",
        actor: "learner",
        payload: { name: "лекция.md", text: big },
        created_at: "2026-01-01T00:00:00Z",
      },
    ],
    { aim: null, ready_when: null, phase: "teaching" },
  );
  assert.equal(messages.length, 1);
  assert.ok(messages[0]!.content.startsWith("[материал: лекция.md]\nначало лекции"));
  assert.ok(messages[0]!.content.length < big.length + 40, "в контекст едет шапка, не весь том");
});

test("the teacher is told how the app reads its text — code fences and formulas", async () => {
  const s = server([{ ...call_("say", { text: "разберём" }), }, "готово"]);
  const id = await s.newSession();
  await s.call("POST", `/v1/sessions/${id}/turn`);
  const system = s.transport.asked[0]!.messages.find((m: { role: string }) => m.role === "system");
  assert.ok(system !== undefined, "системное сообщение отправлено");
  // Приложение разбирает ``` в блок кода, `кости` в inline-код, $…$ в формулу.
  assert.match(system.content, /```/, "сказано, что код дают блоком в заборе");
  assert.match(system.content, /\$…\$/, "сказано, что формулы — в долларах");
  assert.match(system.content, /HTML не пиши/, "HTML запрещён: вывод модели — данные, не разметка");
  // ```mermaid лента рисует схемой (securityLevel strict + DOMPurify) — модель обязана знать формат
  assert.match(system.content, /```mermaid|mermaid/, "сказано, что схему дают блоком mermaid");
  assert.match(system.content, /flowchart|stateDiagram/, "названы диаграммы, которые лента поднимет в картинку");
  await s.close();
});

test("отказ фазы называется словами, которыми можно поправиться", async () => {
  const s = server([
    call_("phase_set", {}),
    call_("phase_set", { phase: "held" }),
    "жду ответа",
  ]);
  const id = await s.newSession();
  assert.equal((await s.call("POST", `/v1/sessions/${id}/turn`)).statusCode, 200);
  const failed = (await s.call("GET", `/v1/sessions/${id}/events`))
    .json<{ events: { type: string; payload: Record<string, string> }[] }>()
    .events.filter((e) => e.type === "tool_failed")
    .map((e) => e.payload["why"]);
  // Фаза не названа: не «ход probing ->  запрещён методом», а список, откуда взять.
  assert.deepEqual(failed.length, 2);
  assert.match(failed[0] ?? "", /нужна фаза из списка: probing, planned, teaching, held/);
  // Переход запрещён: отказ говорит, куда метод пускает отсюда.
  assert.match(failed[1] ?? "", /из фазы start метод пускает в: probing/);
  await s.close();
});
