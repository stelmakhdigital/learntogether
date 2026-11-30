import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { claimMemory, migrate, openDb, planNodes, type Db } from "@lth/data";
import { optionOrder } from "@lth/domain";
import type { Reply, Transport } from "@lth/models";
import { buildApp } from "../src/index.ts";
import { executeTool } from "../src/teach/tools.ts";

const TOKEN = "[скрыто:token]";
const MIGRATIONS = fileURLToPath(new URL("../../data/migrations", import.meta.url));
const DAY_MS = 86_400_000;

/**
 * Round 3, [R5]: the repetition cycle over the real wire, in the order the
 * product produces (round 2 tested a order no lesson ever makes: a node
 * inserted BEFORE the check of its own step). Birth: lesson → step → check →
 * chosen answer with confidence → verdict → node_record; the node comes back
 * scheduled by the planner from the learner's answer, not «created_at + 1 day»
 * from the birth trigger, and the feed carries the `review`. Repetition: the
 * due date wound back, `review_due` names the node, `check_ask(claimId)` asks
 * about it, the verdict counts the second contact — the node does not double.
 *
 * A turn of the scripted teacher ends on its text-only step: like a real one.
 */

type Step = (db: Db, sessionId: string) => string | Partial<Reply> | Promise<string | Partial<Reply>>;
const auth = { authorization: `Bearer ${TOKEN}` };

function calls(list: [string, string, unknown][]): Partial<Reply> {
  return { toolCalls: list.map(([id, name, args]) => ({ id, name, args })) };
}

type App = ReturnType<typeof buildApp>;

function lesson(script: Step[]): { app: App; db: Db } {
  const db = openDb(":memory:");
  migrate(db, { dir: MIGRATIONS, file: ":memory:" });
  let index = 0;
  const transport = (): Transport => ({
    label: "дирижёр",
    async chat(): Promise<Reply> {
      const step = script[index];
      if (step === undefined) throw new Error(`сценарий кончился на ${index + 1}-м запросе`);
      index += 1;
      const sessionId = (db.prepare("select id from session order by rowid desc limit 1").get() as { id: string }).id;
      const answer = await step(db, sessionId);
      return typeof answer === "string"
        ? { text: answer, toolCalls: [], usage: null, stop: "stop", model: "дирижёр" }
        : { text: "", toolCalls: [], usage: null, stop: null, model: null, ...answer };
    },
  });
  const app = buildApp({ db, token: TOKEN, uiDist: join(tmpdir(), "lth-нет-интерфейса"), transport });
  return { app, db };
}

const turn = (app: App, id: string) =>
  app.inject({ method: "POST", url: `/api/sessions/${id}/turn`, headers: auth, payload: {} });

const answer = (app: App, id: string, body: unknown) =>
  app.inject({ method: "POST", url: `/api/sessions/${id}/answer`, headers: auth, payload: body as object });

const names = (body: { turn: { calls: { name: string; ok: boolean; code: string | null }[] } }) =>
  body.turn.calls.map((call) => [call.name, call.ok, call.code]);

const allOk = (body: Parameters<typeof names>[0]) =>
  assert.ok(names(body).every(([, ok]) => ok), `ход не прошёл: ${JSON.stringify(names(body))}`);

const isoSecond = (at: Date): string => at.toISOString().slice(0, 19) + "Z";

const NODE_TEXT = "энтропия замкнутой системы не убывает";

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
  () => "План готов: три узла, начнём с корня.",
];

const firstCheck: Step[] = [
  (db, id) =>
    calls([
      ["c1", "step_open", { planNodeId: planNodes(db, id)[0]!.id }],
      ["c2", "set_phase", { to: "teaching", reason: "первый шаг открыт" }],
      ["c3", "check_ask", { kind: "choice", stem: "Что не убывает в замкнутой системе?", options: ["энтропия", "порядок"], correct: 0 }],
    ]),
  () => "Выбери вариант.",
];

const sessionOf = (db: Db): string => (db.prepare("select id from session limit 1").get() as { id: string }).id;
const claimOf = (db: Db): string => (db.prepare("select id from claim").get() as { id: string }).id;
const lastCheckOf = (db: Db): string => (db.prepare(`select id from "check" order by rowid desc limit 1`).get() as { id: string }).id;

test("the wire end to end: birth schedules by the planner, repetition reschedules without a copy", async () => {
  const { app, db } = lesson([
    ...prepared,
    ...firstCheck,
    () =>
      calls([
        ["d1", "step_accept", {}],
        ["d2", "node_record", { text: NODE_TEXT, isRoot: true }],
      ]),
    () => "Принято.",
    (db2) => {
      // Срок отмотан назад — очередь обязана позвать узел раньше плана.
      db2.prepare("update claim set due_at = '2026-01-01T00:00:00Z'").run();
      return "Заглянем в повторение.";
    },
    () => calls([["e1", "review_due", {}]]),
    () => "Очередь видит узел.",
    (db2) =>
      calls([
        ["f1", "step_open", { planNodeId: planNodes(db2, sessionOf(db2))[1]!.id }],
        ["f2", "check_ask", { kind: "choice", stem: "Что там с порядком в закрытой системе?", options: ["не растёт", "растёт"], correct: 0, claimId: claimOf(db2) }],
      ]),
    () => "Вспомни то, что уже держала.",
  ]);

  const id = (
    await app.inject({ method: "POST", url: "/api/sessions", headers: auth, payload: { title: "Энтропия" } })
  ).json().session.id as string;

  await turn(app, id); // probing
  await turn(app, id); // planned
  allOk((await turn(app, id)).json()); // step + open check
  const checkId = (db.prepare(`select id from "check"`).get() as { id: string }).id;

  const answered = await answer(app, id, { chosen: optionOrder(checkId, 2).indexOf(0), confidence: 90 });
  assert.equal(answered.statusCode, 200, answered.body);
  assert.equal(answered.json().answer.verdict.status, "passed");

  // Turn 4: accept + node_record, then the teacher's own line closes it.
  allOk((await turn(app, id)).json());

  // — первый контакт посчитан рождением, а не триггером —
  const claim = db.prepare("select id, created_at from claim").get() as { id: string; created_at: string };
  const memory = claimMemory(db, claim.id)!;
  const verdictAt = (db.prepare("select created_at from verdict").get() as { created_at: string }).created_at;
  assert.equal(memory.reps, 1, "первый контакт записан");
  assert.deepEqual({ stability: memory.stability, difficulty: memory.difficulty }, { stability: 5.8, difficulty: 5 },
    "уверенный первый ответ (90) — easy по нашим весам");
  assert.equal(memory.reviewed_at, isoSecond(new Date(verdictAt)), "память меряется от ответа ученика, не от записи узла");
  assert.equal(memory.due_at, isoSecond(new Date(Date.parse(verdictAt) + 6 * DAY_MS)), "срок назван планировщиком: шесть суток");
  assert.notEqual(memory.due_at, isoSecond(new Date(Date.parse(claim.created_at) + DAY_MS)),
    "это НЕ «рождение + сутки» триггера рождения");

  const events = (await app.inject({ url: `/api/sessions/${id}/events?limit=200`, headers: auth })).json().events as
    { type: string; payload: Record<string, unknown> }[];
  const reviews = events.filter((row) => row.type === "review");
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0]!.payload.claim_id, claim.id, "лента урока называет узел и пересчёт");

  // — повторение: очередь звала, проверка назвала, узел не удвоился —
  // Turn 5 winds the date back; turn 6 asks the queue through the wire.
  await turn(app, id);
  allOk((await turn(app, id)).json());
  const queue = executeTool(db, { sessionId: id, name: "review_due", args: {} });
  assert.ok(queue.ok, JSON.stringify(queue));
  const items = (queue.effect as { reviews: { id: string; reason: string; due_at: string }[] }).reviews;
  assert.ok(items.every((row) => row.reason !== undefined && row.due_at !== undefined));
  assert.ok(items.some((row) => row.id === claim.id), "узел в очереди учителя");

  allOk((await turn(app, id)).json()); // turn 7: step_open + check_ask(claimId)
  const secondCheck = lastCheckOf(db);
  assert.notEqual(secondCheck, checkId);
  assert.equal(
    (db.prepare(`select claim_id from "check" where id = ?`).get(secondCheck) as { claim_id: string }).claim_id,
    claim.id,
    "вторая проверка назвала узел",
  );
  await turn(app, id); // teacher line

  const again = await answer(app, id, { chosen: optionOrder(secondCheck, 2).indexOf(0), confidence: 70 });
  assert.equal(again.statusCode, 200, again.body);

  const after = claimMemory(db, claim.id)!;
  assert.equal((db.prepare("select count(*) n from claim").get() as { n: number }).n, 1, "дубля знания нет");
  assert.equal(after.reps, 2, "следующий контакт посчитан по тому же узлу");
  const secondVerdictAt = (db.prepare("select created_at from verdict order by rowid desc limit 1").get() as { created_at: string }).created_at;
  assert.equal(after.reviewed_at, isoSecond(new Date(secondVerdictAt)));
  // Contact #2 came seconds after contact #1: recall that cost nothing strengthens
  // nothing (the growth term is (e^(1−r)−1), r≈1), and the same interval lands on
  // the same minute — the wire is faster than the scheduler's day. The numbers in
  // the journal are the planner's, and they are named twice about one node.
  const events2 = (await app.inject({ url: `/api/sessions/${id}/events?limit=200`, headers: auth })).json().events as
    { type: string; payload: Record<string, unknown> }[];
  const reviews2 = events2.filter((row) => row.type === "review");
  assert.deepEqual(reviews2.map((row) => row.payload.claim_id), [claim.id, claim.id], "второе review — о том же узле");
  assert.equal(after.stability, memory.stability, "свежий повтор по свежнему ответу роста не даёт — это правило, не поломка");
  assert.equal(after.due_at, reviews2[1]!.payload.due_at, "срок пересчитан и назван в журнале тем же числом");
  assert.equal(after.due_at, isoSecond(new Date(Date.parse(secondVerdictAt) + (reviews2[1]!.payload.interval_days as number) * DAY_MS)),
    "второй срок тоже от момента ответа, интервалом планировщика");
  assert.equal(events2.filter((row) => row.type === "review_skipped").length, 0, "здесь пропускать было нечего");
  await app.close();
});

test("a corrupt memory date never reaches the learner as an HTTP failure — on either verdict path", async () => {
  // The round-2 hole (I2/I4): an unreadable `reviewed_at` made /answer answer
  // with 500 and left a verdict without a closed check. Policy now: the verdict
  // stands, the skip is named in the journal, the wire carries 200.
  const { app, db } = lesson([
    ...prepared,
    ...firstCheck,
    () =>
      calls([
        ["d1", "step_accept", {}],
        ["d2", "node_record", { text: NODE_TEXT, isRoot: true }],
      ]),
    (db2) => {
      // Порча внутри того же хода — так выглядит строка, пришедшая мимо путей
      // записи: к вердикту ученика память идёт нечитаемой.
      db2.prepare("update claim set reviewed_at = 'на глаз' where id = ?").run(claimOf(db2));
      return calls([
        ["e1", "step_open", { planNodeId: planNodes(db2, sessionOf(db2))[1]!.id }],
        ["e2", "check_ask", { kind: "choice", stem: "А теперь про порядок?", options: ["не растёт", "растёт"], correct: 0, claimId: claimOf(db2) }],
      ]);
    },
    () => "Выбери вариант.",
    (db2) =>
      calls([
        ["g1", "step_open", { planNodeId: planNodes(db2, sessionOf(db2))[1]!.id }],
        ["g2", "check_ask", { kind: "explain", stem: "Сформулируй про систему и беспорядок.", reference: "беспорядок не убывает", claimId: claimOf(db2) }],
      ]),
    () => "Напиши своими словами.",
    () => '{"status":"passed","missing":[]}', // the grader's voice for the free answer
  ]);

  const id = (
    await app.inject({ method: "POST", url: "/api/sessions", headers: auth, payload: { title: "Энтропия" } })
  ).json().session.id as string;
  await turn(app, id);
  await turn(app, id);
  allOk((await turn(app, id)).json());

  const firstCheckId = (db.prepare(`select id from "check"`).get() as { id: string }).id;
  assert.equal((await answer(app, id, { chosen: optionOrder(firstCheckId, 2).indexOf(0), confidence: 80 })).statusCode, 200);

  // The accept turn also corrupts the node and opens the named check (choice).
  allOk((await turn(app, id)).json());
  const memoryBefore = db.prepare("select stability, due_at from claim").get() as { stability: number; due_at: string };
  assert.ok(memoryBefore.stability > 0, "рождение успело посчитать память до порчи");

  const secondCheck = lastCheckOf(db);
  const chosen = await answer(app, id, { chosen: optionOrder(secondCheck, 2).indexOf(0), confidence: 90 });
  assert.equal(chosen.statusCode, 200, `путь выбора с порченной датой: ${chosen.body}`);
  assert.equal(chosen.json().answer.verdict.status, "passed", "вердикт дожил до экрана");
  assert.ok(db.prepare(`select closed_at from "check" where id = ?`).get(secondCheck), "проверка закрыта тем же фактом");

  allOk((await turn(app, id)).json()); // the named explain check
  const explainCheck = lastCheckOf(db);
  const graded = await answer(app, id, { text: "беспорядок в замкнутой системе только растёт", confidence: 70 });
  assert.equal(graded.statusCode, 200, `путь оценщика с порченной датой: ${graded.body}`);
  assert.equal(graded.json().answer.verdict.status, "passed");
  assert.ok(db.prepare(`select closed_at from "check" where id = ?`).get(explainCheck), "и здесь проверка закрыта");

  const after = db.prepare("select stability, due_at from claim").get() as { stability: number; due_at: string };
  assert.deepEqual(after, memoryBefore, "сроки не тронуты: осталось последнее честное значение");

  const events = (await app.inject({ url: `/api/sessions/${id}/events?limit=200`, headers: auth })).json().events as
    { type: string; payload: Record<string, unknown> }[];
  assert.deepEqual(events.filter((row) => row.type === "review_skipped").map((row) => row.payload.reason),
    ["unreadable_reviewed_at", "unreadable_reviewed_at"], "оба пропуска названы в ленте, а не промолчаны");
  assert.ok(!JSON.stringify(events).includes("bad_timestamp"), "плодая дата не уехала ни в один payload");
  await app.close();
});
