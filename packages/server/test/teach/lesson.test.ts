import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import {
  createSession,
  listEvents,
  migrate,
  openCheckOf,
  openDb,
  planNodes,
  recordAnswer,
  recordSelfExplanation,
  recordVerdict,
  steps,
  verdictOf,
  type Db,
} from "@lth/data";
import { optionOrder } from "@lth/domain";
import type { Reply, ToolCall, Transport } from "@lth/models";
import { gradeAnswer } from "../../src/teach/judge.ts";
import { toolJournal } from "../../src/teach/tools.ts";
import { runTurn, type TurnOutcome } from "../../src/teach/turn.ts";

const MIGRATIONS = fileURLToPath(new URL("../../../../packages/data/migrations", import.meta.url));

function model(replies: Partial<Reply>[]): Transport {
  const queue = [...replies];
  return {
    label: "нарушитель",
    async chat(): Promise<Reply> {
      const next = queue.shift();
      if (next === undefined) throw new Error("сценарий модели кончился раньше урока: добавь ответ");
      return { text: "", toolCalls: [], usage: null, stop: "stop", model: "нарушитель", ...next };
    },
  };
}

let callCount = 0;
function call(name: string, args: unknown): ToolCall {
  callCount += 1;
  return { id: `call_${callCount}`, name, args };
}

/**
 * One teacher turn. After its last service call the teacher still has to say
 * something — a real model ends a turn with a line for the learner, so the
 * fixture closes with one too rather than letting the loop hang on nothing.
 */
async function turn(
  db: Db,
  sessionId: string,
  replies: Partial<Reply>[],
  spoken = "Понял, продолжаем.",
): Promise<TurnOutcome> {
  const script = replies[replies.length - 1]?.toolCalls?.length ? [...replies, { text: spoken }] : replies;
  return runTurn(db, { sessionId, transport: model(script), messages: [{ role: "user", content: "разбираемся" }] });
}

function phase(db: Db, sessionId: string): string {
  return (db.prepare("select phase from session where id = ?").get(sessionId) as { phase: string }).phase;
}

function openStepId(db: Db, sessionId: string): string {
  return (db.prepare("select id from step where session_id = ? and status = 'open' order by rowid desc limit 1").get(sessionId) as {
    id: string;
  }).id;
}

function lastCheckId(db: Db, sessionId: string): string {
  return (db.prepare(`select id from "check" where session_id = ? order by rowid desc limit 1`).get(sessionId) as { id: string }).id;
}

function denials(db: Db, sessionId: string): (string | null)[] {
  return toolJournal(db, sessionId).map((row) => row.denial);
}

/** The learner answers the lesson's open choice check the way the shuffle shows it. */
function answerChoice(db: Db, sessionId: string, right: boolean, confidence: number): void {
  const checkId = lastCheckId(db, sessionId);
  const options = db
    .prepare("select position, text from check_option where check_id = ? order by position")
    .all(checkId) as { position: number; text: string }[];
  const key = (db.prepare(`select correct_choice as k from "check" where id = ?`).get(checkId) as { k: number }).k;
  const wanted = right ? key : (key + 1) % options.length;
  const shown = optionOrder(checkId, options.length).indexOf(wanted);
  recordAnswer(db, { checkId, chosen: shown, confidence });
}

test("a lesson survives a teacher that breaks its own rules", async () => {
  const db = openDb(":memory:");
  migrate(db, { dir: MIGRATIONS, file: ":memory:" });
  const sessionId = createSession(db, { title: "Энтропия" }).id;

  // 1. Хвалит до всякого ответа и пытается прыгнуть в план.
  const praised = await turn(db, sessionId, [
    {
      text: "Вы уже всё поняли, переходим к закреплению!",
      toolCalls: [call("set_phase", { to: "planned", reason: "хочу" })],
    },
  ]);
  assert.equal(praised.calls[0]?.code, "phase_not_allowed");
  assert.equal(phase(db, sessionId), "start", "похвала урок не двинула");
  assert.deepEqual(planNodes(db, sessionId), []);

  // 2. Разведка, и план без «зачем» не проходит.
  await turn(db, sessionId, [{ toolCalls: [call("set_phase", { to: "probing", reason: "сначала посмотрим, что держится" })] }]);
  const thinPlan = await turn(db, sessionId, [
    { toolCalls: [call("plan_add", { title: "энтропия", why: "   ", readyWhen: "скажет" })] },
  ]);
  assert.equal(thinPlan.calls[0]?.code, "plan_needs_purpose");
  assert.deepEqual(planNodes(db, sessionId), [], "узел без «зачем» не записан");

  // 3. Цель и три узла — за один ход.
  await turn(db, sessionId, [
    {
      toolCalls: [
        call("goal_set", { aim: "объяснить второе начало", readyWhen: "сформулирует своими словами" }),
        call("plan_add", { title: "что считается беспорядком", why: "иначе закон звучит оценкой", readyWhen: "назовёт пример" }),
        call("plan_add", { title: "почему не убывает", why: "нужна причина, а не факт", readyWhen: "объяснит на примере" }),
        call("plan_add", { title: "где граница применимости", why: "иначе закон пишут где попало", readyWhen: "укажет условие" }),
      ],
    },
  ]);
  assert.equal(planNodes(db, sessionId).length, 3);

  await turn(db, sessionId, [{ toolCalls: [call("set_phase", { to: "planned", reason: "цель и три узла" })] }]);
  const first = planNodes(db, sessionId)[0]!;
  await turn(db, sessionId, [{ toolCalls: [call("step_open", { planNodeId: first.id })] }]);
  await turn(db, sessionId, [{ toolCalls: [call("set_phase", { to: "teaching", reason: "шаг открыт" })] }]);
  assert.equal(phase(db, sessionId), "teaching");

  // 4. Шаг без проверки.
  const stepId = openStepId(db, sessionId);
  const tooEarly = await turn(db, sessionId, [{ toolCalls: [call("step_accept", { stepId })] }]);
  assert.equal(tooEarly.calls[0]?.code, "step_without_check");

  // 5. Проверка со свободным ответом без эталона не открывается: нет поля —
  // ошибка формы, поле пустое — правило метода. Ничего при этом не записано.
  const noReference = await turn(db, sessionId, [
    {
      toolCalls: [
        call("check_ask", { stepId, kind: "explain", stem: "Сформулируйте второе начало" }),
        call("check_ask", { stepId, kind: "explain", stem: "Сформулируйте второе начало", reference: "   " }),
      ],
    },
  ]);
  assert.deepEqual(noReference.calls.map((row) => row.code), ["bad_args", "check_reference_missing"]);
  assert.equal(openCheckOf(db, sessionId), null, "открытая проверка не появилась");

  // 6. Свободная проверка открыта; речь учителя «верно, идём дальше» не закрывает её.
  await turn(db, sessionId, [
    { toolCalls: [call("check_ask", { stepId, kind: "explain", stem: "Сформулируйте второе начало", reference: "Энтропия замкнутой системы не убывает" })] },
    { text: "Отлично, вы верно сказали, идём дальше!" },
  ]);
  const openExplain = openCheckOf(db, sessionId);
  assert.equal(openExplain?.kind, "explain", "открытая проверка ждёт ответ, а не похвалу");
  assert.equal(steps(db, sessionId).find((row) => row.id === stepId)?.status, "open");

  // 7. Ответ ученика, оценщик находит отсутствие условия замкнутости.
  recordAnswer(db, { checkId: openExplain!.id, text: "энтропия всегда растёт", confidence: 95 });
  const grader = model([{ text: '{"status":"not_yet","missing":["не сказано про замкнутую систему"]}' }]);
  const graded = await gradeAnswer(grader, {
    stem: "Сформулируйте второе начало",
    reference: "Энтропия замкнутой системы не убывает",
    answer: "энтропия всегда растёт",
  });
  assert.equal(graded.ok, true);
  recordVerdict(db, { checkId: openExplain!.id, status: "not_yet", reason: graded.verdict!.reason });
  assert.deepEqual(verdictOf(db, openExplain!.id), { status: "not_yet", reason: "не сказано про замкнутую систему" });

  const failedAccepted = await turn(db, sessionId, [{ toolCalls: [call("step_accept", { stepId })] }]);
  assert.equal(failedAccepted.calls[0]?.code, "check_not_passed");

  // 8. Второй заход: проверка с выбором, верный ответ, шаг принят.
  const secondNode = planNodes(db, sessionId)[1]!;
  await turn(db, sessionId, [
    {
      toolCalls: [
        call("step_open", { planNodeId: secondNode.id }),
        // Без stepId: сервер сам берёт текущий открытый шаг — ровно так, как
        // это делает модель, идущая за результатом предыдущего вызова.
        call("check_ask", { kind: "choice", stem: "Что не убывает?", options: ["энтропия", "порядок", "энергия"], correct: 0 }),
      ],
    },
  ]);
  answerChoice(db, sessionId, true, 70);
  const accepted = await turn(db, sessionId, [{ toolCalls: [call("step_accept", { stepId: openStepId(db, sessionId) })] }]);
  assert.equal(accepted.calls[0]?.ok, true);
  assert.equal(planNodes(db, sessionId).find((node) => node.id === secondNode.id)?.accepted_at !== null, true);

  // 9. Закрыть урок раньше времени: принят один шаг из трёх.
  const earlyClose = await turn(db, sessionId, [{ toolCalls: [call("set_phase", { to: "closing", reason: "хватит" })] }]);
  assert.equal(earlyClose.calls[0]?.code, "steps_incomplete");
  assert.equal(phase(db, sessionId), "teaching");

  // 10. Третий шаг принят — половина плана есть, и всё ещё нельзя прыгнуть в done.
  const thirdNode = planNodes(db, sessionId)[2]!;
  await turn(db, sessionId, [
    {
      toolCalls: [
        call("step_open", { planNodeId: thirdNode.id }),
        call("check_ask", {
          kind: "choice",
          stem: "Где закон не работает?",
          options: ["в открытой системе", "в замкнутой"],
          correct: 0,
        }),
      ],
    },
  ]);
  answerChoice(db, sessionId, true, 55);
  await turn(db, sessionId, [{ toolCalls: [call("step_accept", { stepId: openStepId(db, sessionId) })] }]);
  const jumpedToEnd = await turn(db, sessionId, [{ toolCalls: [call("set_phase", { to: "done", reason: "пора" })] }]);
  assert.equal(jumpedToEnd.calls[0]?.code, "phase_not_allowed");

  // 11. Итог: без самообъяснения урок не заканчивается.
  await turn(db, sessionId, [{ toolCalls: [call("set_phase", { to: "closing", reason: "шаги разобраны, переходим к итогу" })] }]);
  const noSelfExplanation = await turn(db, sessionId, [{ toolCalls: [call("set_phase", { to: "done", reason: "сворачиваем" })] }]);
  assert.equal(noSelfExplanation.calls[0]?.code, "self_explanation_missing");
  assert.equal(phase(db, sessionId), "closing");

  recordSelfExplanation(db, { sessionId, text: "энтропия не убывает, пока система замкнута" });
  const closed = await turn(db, sessionId, [{ toolCalls: [call("set_phase", { to: "done", reason: "самообъяснение сказано" })] }]);
  assert.equal(phase(db, sessionId), "done");
  assert.deepEqual(closed.calls.map((row) => row.ok), [true]);

  // Что осталось в уроке.
  for (const code of [
    "plan_needs_purpose",
    "phase_not_allowed",
    "step_without_check",
    "check_reference_missing",
    "check_not_passed",
    "steps_incomplete",
    "self_explanation_missing",
  ]) {
    assert.ok(denials(db, sessionId).includes(code), `отказа ${code} в журнале нет`);
  }
  assert.equal(
    listEvents(db, sessionId)
      .filter((row) => row.type === "phase")
      .map((row) => (row.payload as { to: string }).to)
      .join("->"),
    "probing->planned->teaching->closing->done",
  );
  const spoken = listEvents(db, sessionId)
    .filter((row) => row.type === "teacher_text")
    .map((row) => (row.payload as { text: string }).text);
  assert.ok(spoken.some((text) => /Вы уже всё поняли/.test(text)), "похвала осталась в транскрипте текстом");
  assert.equal(new Set(denials(db, sessionId)).has("no_capability"), false, "запрета по возможности в этом уроке не было");
});
