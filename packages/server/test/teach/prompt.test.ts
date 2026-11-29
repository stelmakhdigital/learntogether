import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { appendEvent, createSession, lastEventSeq, migrate, openDb, planNodes, recordAnswer, recordVerdict, type Db } from "@lth/data";
import { optionOrder, TURN_LIMITS } from "@lth/domain";
import { executeTool } from "../../src/teach/tools.ts";
import { lessonFacts, teacherPrompt, TRANSCRIPT_CAP } from "../../src/teach/prompt.ts";

const MIGRATIONS = fileURLToPath(new URL("../../../../packages/data/migrations", import.meta.url));
const REFERENCE = "Энтропия замкнутой системы не убывает";

function call(db: Db, sessionId: string, name: string, args?: unknown) {
  return executeTool(db, { sessionId, name, args });
}

function effect(result: ReturnType<typeof call>): Record<string, unknown> {
  if (!result.ok) throw new Error(`отказ ${result.code}: ${result.hint}`);
  return result.effect;
}

/** A lesson in teaching with one open free-answer check. */
function explained(): { db: Db; sessionId: string; checkId: string } {
  const db = openDb(":memory:");
  migrate(db, { dir: MIGRATIONS, file: ":memory:" });
  const sessionId = createSession(db, { title: "Энтропия" }).id;

  effect(call(db, sessionId, "set_phase", { to: "probing", reason: "замер" }));
  effect(call(db, sessionId, "probe_record", { observations: [{ sign: "называет энтропию беспорядком", relation: "holds" }] }));
  effect(call(db, sessionId, "goal_set", { aim: "второе начало", readyWhen: "сформулирует сама" }));
  const nodes = ["корень", "неубывание", "границы"].map(
    (title) => String(effect(call(db, sessionId, "plan_add", { title, why: "зачем", readyWhen: "как" })).plan_node_id),
  );
  effect(call(db, sessionId, "set_phase", { to: "planned", reason: "три узла и цель" }));
  const step = effect(call(db, sessionId, "step_open", { planNodeId: nodes[0] }));
  effect(call(db, sessionId, "set_phase", { to: "teaching", reason: "шаг открыт" }));
  const asked = effect(
    call(db, sessionId, "check_ask", { stepId: step.step_id, kind: "explain", stem: "Сформулируй второе начало", reference: REFERENCE }),
  );
  return { db, sessionId, checkId: String(asked.check_id) };
}

test("the teacher is told the phase, the plan and the open question", () => {
  const { db, sessionId } = explained();
  const system = teacherPrompt(db, sessionId).messages[0]!;

  assert.equal(system.role, "system");
  for (const line of ["Фаза: teaching", "План: 3 узел", "Открытая проверка", "Сформулируй второе начало", "Замер: 1 наблюдений"]) {
    assert.ok(system.content.includes(line), `в контексте нет «${line}»`);
  }
  assert.ok(system.content.includes("Предел хода: 8 вызовов"), "пределы названы, а не молча обрежут ход");
});

test("the topic reaches the teacher, and a silent lesson still has a learner turn", () => {
  const { db, sessionId } = explained();
  const fresh = teacherPrompt(db, sessionId);

  assert.match(fresh.messages[0]!.content, /Тема урока: Энтропия/);
  assert.deepEqual(
    fresh.messages.map((message) => message.role),
    ["system", "user"],
    "эндпоинты этих моделей отвергают запрос без реплики ученика",
  );
  assert.match(fresh.messages[1]!.content, /ещё ничего не сказал/);

  appendEvent(db, { sessionId, type: "answer", actor: "learner", payload: { text: "беспорядок", confidence: 50, unknown: false } });
  assert.equal(teacherPrompt(db, sessionId).messages[1]!.role, "user");
  assert.doesNotMatch(
    teacherPrompt(db, sessionId).messages.map((message) => message.content).join("\n"),
    /ещё ничего не сказал/,
  );

  // The teacher spoke, the learner has not answered: the request still ends with
  // the learner, and says so instead of pretending there was an answer.
  appendEvent(db, { sessionId, type: "teacher_text", actor: "teacher", payload: { text: "А теперь расскажи про изолированную систему." } });
  const waiting = teacherPrompt(db, sessionId).messages;
  assert.equal(waiting.at(-1)!.role, "user");
  assert.equal(waiting.at(-1)!.content, "Ученик на последний вопрос ещё не ответил.");
  assert.ok(waiting.at(-2)!.content.includes("про изолированную систему"), "вопрос учителя остался перед этим");
});

test("M-04 M-05 neither the key nor the reference crosses into the prompt", () => {
  const { db, sessionId } = explained();
  const wire = JSON.stringify(teacherPrompt(db, sessionId).messages);

  assert.ok(!wire.includes(REFERENCE), "эталон уехал в запрос модели");
  assert.ok(!/"correct"/.test(wire), "правильный вариант уехал в запрос модели");
  assert.ok(lessonFacts(db, sessionId).join("\n").includes("эталон записан, ученику он не показывается"));
});

test("M-13 the transcript window is the tail, and the window says how big it is", () => {
  const { db, sessionId } = explained();
  for (let index = 0; index < TRANSCRIPT_CAP + 5; index += 1) {
    appendEvent(db, { sessionId, type: "teacher_text", actor: "teacher", payload: { text: `ход ${index}` } });
  }

  const total = lastEventSeq(db, sessionId);
  const full = teacherPrompt(db, sessionId);
  assert.deepEqual(full.events, { shown: TRANSCRIPT_CAP, total, cap: TRANSCRIPT_CAP });
  assert.ok(total > TRANSCRIPT_CAP, "обыграл больше событий, чем влезает в окно");

  const small = teacherPrompt(db, sessionId, { cap: 3 });
  assert.equal(small.events.shown, 3);
  assert.equal(small.messages.length, 5, "системный блок, три последних реплики и реплика ученика в конце");
  assert.equal(small.messages[1]!.content, "ход 42", "окно — хвост, а не начало");
  assert.ok(small.events.total > small.events.shown, "отброшенное названо числом");
});

test("the learner's words reach the teacher as the learner's words", () => {
  const { db, sessionId } = explained();
  appendEvent(db, { sessionId, type: "answer", actor: "learner", payload: { chosen: 1, confidence: 60, unknown: false } });
  appendEvent(db, { sessionId, type: "answer", actor: "learner", payload: { text: "не убывает", confidence: 80, unknown: false } });
  appendEvent(db, { sessionId, type: "answer", actor: "learner", payload: { unknown: true, confidence: 0 } });
  appendEvent(db, { sessionId, type: "self_explanation", actor: "learner", payload: { text: "я сверялась с учебником" } });
  appendEvent(db, { sessionId, type: "say", actor: "learner", payload: { text: "тепло ушло в стол" } });

  const roles = teacherPrompt(db, sessionId).messages.slice(1);
  assert.deepEqual(roles.map((message) => message.role), ["user", "user", "user", "user", "user"]);
  assert.deepEqual(
    roles.map((message) => message.content),
    [
      "Ученик ответил: вариант 2; уверенность 60", // payload.chosen — показанная позиция (0-базная): 1 = второй по счёту
      "Ученик ответил: не убывает; уверенность 80",
      "Ученик сказал, что не знает (уверенность 0)",
      "Ученик объяснил своё рассуждение: я сверялась с учебником",
      "Ученик сказал: тепло ушло в стол",
    ].slice(0, 5),
  );
});

test("B3 the teacher hears the server's verdict, passed and not_yet alike", () => {
  const { db, sessionId, checkId } = explained();
  appendEvent(db, { sessionId, type: "answer", actor: "learner", payload: { check_id: checkId, text: "не убывает", confidence: 55 } });
  appendEvent(db, { sessionId, type: "verdict", actor: "server", payload: { check_id: checkId, status: "not_yet", reason: "не хватает про замкнутую систему" } });

  const wire = teacherPrompt(db, sessionId).messages.map((message) => message.content).join("\n");
  assert.ok(wire.includes(`Сервер: проверка ${checkId} → not_yet, не хватает про замкнутую систему`), "вердикта нет в контексте учителя");
});

test("B3 the learner's choice reaches the teacher as the option's own words", () => {
  const { db, sessionId, checkId } = explained();
  appendEvent(db, {
    sessionId,
    type: "answer",
    actor: "learner",
    payload: { check_id: checkId, chosen: 1, option: "энтропия", text: null, unknown: false, confidence: 70 },
  });

  const wire = teacherPrompt(db, sessionId).messages.map((message) => message.content).join("\n");
  assert.ok(wire.includes("Ученик ответил: «энтропия» (показан вариант 2)"), `выбор потерялся: ${wire.slice(0, 200)}`);
});

test("the transcript window fits the turn budget: old lines drop, the last exchange stays", () => {
  const { db, sessionId } = explained();
  // A monologuing reasoning model: ten long teacher turns plus learner lines.
  for (let turn = 1; turn <= 30; turn += 1) {
    appendEvent(db, { sessionId, type: "teacher_text", actor: "teacher", payload: { text: `ход ${turn}: ${"долгое рассуждение ".repeat(400)}` } });
    appendEvent(db, { sessionId, type: "say", actor: "learner", payload: { text: `реплика ${turn}` } });
  }
  // cap above the row count: the char budget must be the one that cuts here.
  const prompt = teacherPrompt(db, sessionId, { cap: 200 });
  const chars = prompt.messages.reduce((sum, message) => sum + message.content.length, 0);
  assert.ok(chars <= TURN_LIMITS.contextTokens * 2, `окно не влезает в бюджет: ${chars} знаков`);
  assert.ok(prompt.events.shown < 60, "старые линии должны были выпасть");
  const last = prompt.messages.at(-1)!;
  assert.equal(last.role, "user");
  assert.ok(last.content.includes("реплика 30"), "свежая реплика ученика обязана остаться");
});

test("a monologue enters the transcript window capped, cut said out loud", () => {
  const { db, sessionId } = explained();
  appendEvent(db, { sessionId, type: "teacher_text", actor: "teacher", payload: { text: "х".repeat(5000) } });
  const prompt = teacherPrompt(db, sessionId);
  const teacher = prompt.messages.find((m) => m.role === "assistant")!;
  assert.ok(teacher.content.length < 1400, `линия не уценена: ${teacher.content.length}`);
  assert.ok(teacher.content.includes("отсечено"), "срез обязан быть назван в самой линии");
});

test("the voice tells the teacher not to read the verdict detail aloud", () => {
  const { db, sessionId } = explained();
  const system = teacherPrompt(db, sessionId).messages[0]!;
  assert.ok(
    system.content.includes("дословно ученику не читай"),
    "страховка выпала из VOICE: деталь вердикта — не текст для чтения вслух",
  );
});

test("item 46: VOICE admits choice cards, and accepted-without-node is said aloud in facts", () => {
  const { db, sessionId } = explained();
  const system = teacherPrompt(db, sessionId).messages[0]!;
  assert.ok(system.content.includes("почему выбрал так"), "основание принятия для выборной карточки выпало из VOICE");
  assert.ok(system.content.includes("своё объяснение"), "свободные проверки остались с самообъяснением");

  // Принятый шаг без узла — watchdog-строка в фактах; с узлом — молчит.
  const step = db.prepare("select id from step where session_id = ?").get(sessionId) as { id: string };
  const checkId = (db.prepare(`select id from "check" where step_id = ?`).get(step.id) as { id: string }).id;
  recordAnswer(db, { checkId, text: "энтропия не убывает", confidence: 60 });
  recordVerdict(db, { checkId, status: "passed", reason: "reference_covered" });
  effect(call(db, sessionId, "step_accept", { stepId: step.id }));
  assert.match(
    teacherPrompt(db, sessionId).messages[0]!.content,
    /Принятые шаги без узлов: 1/,
    "watchdog молчит, когда узлам голодно",
  );
  effect(call(db, sessionId, "node_record", { text: "энтропия — мера числа способов", isRoot: true }));
  assert.ok(
    !teacherPrompt(db, sessionId).messages[0]!.content.includes("Принятые шаги без узлов"),
    "узлы записаны — строка обязана уйти",
  );

  // 2 принятых шага, 1 узел — зов остаётся, число честное (разность).
  const node2 = planNodes(db, sessionId)[1]!;
  effect(call(db, sessionId, "step_open", { planNodeId: node2.id }));
  const step2 = String(effect(call(db, sessionId, "check_ask", { kind: "choice", stem: "Где закон не работает?", options: ["в открытой", "в замкнутой"], correct: 0 })).step_id);
  const check2 = (db.prepare(`select id from "check" where step_id = ?`).get(step2) as { id: string }).id;
  const key2 = (db.prepare(`select correct_choice as k from "check" where id = ?`).get(check2) as { k: number }).k;
  recordAnswer(db, { checkId: check2, chosen: optionOrder(check2, 2).indexOf(key2), confidence: 60 });
  effect(call(db, sessionId, "step_accept", { stepId: step2 }));
  assert.match(
    teacherPrompt(db, sessionId).messages[0]!.content,
    /Принятые шаги без узлов: 1 —/,
    "2 принятых и 1 узел — зов всё ещё обязан звучать",
  );
});
