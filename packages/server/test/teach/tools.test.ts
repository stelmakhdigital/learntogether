import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { MODEL_FIELD_LIMITS, optionOrder, type Clock } from "@lth/domain";
import {
  createSession,
  MAX_PROBE_OBSERVATIONS,
  migrate,
  openDb,
  planNodes,
  recordAnswer,
  stepVerdict,
  verdictOf,
  type Db,
} from "@lth/data";
import { availableTools, executeTool, toolJournal, TOOLS, toolSchemas, type ToolOutcome } from "../../src/teach/tools.ts";
import { REVIEW_TOOL_LIMIT } from "../../src/teach/tools/graph.ts";


const MIGRATIONS = fileURLToPath(new URL("../../../../packages/data/migrations", import.meta.url));
const AT: Clock = () => new Date("2026-04-04T04:04:04Z");

function lesson(): { db: Db; sessionId: string } {
  const db = openDb(":memory:");
  migrate(db, { dir: MIGRATIONS, file: ":memory:" });
  const session = createSession(db, { title: "Энтропия", now: AT });
  return { db, sessionId: session.id };
}

function call(db: Db, sessionId: string, name: string, args?: unknown) {
  return executeTool(db, { sessionId, name, args, now: AT });
}

/** Narrowing helpers: an outcome is either an effect or a refusal, never both. */
function effect(result: ToolOutcome): Record<string, unknown> {
  if (!result.ok) throw new Error(`ожидался успех, получен отказ ${result.code}: ${result.hint}`);
  return result.effect;
}

function refusal(result: ToolOutcome): { code: string; hint: string } {
  if (result.ok) throw new Error(`ожидался отказ, получен успех ${JSON.stringify(result.effect)}`);
  return { code: result.code, hint: result.hint };
}

/** Drives the lesson to teaching with one open step, through the tools only. */
function toTeaching(db: Db, sessionId: string): { stepId: string; nodeId: string } {
  assert.equal(call(db, sessionId, "set_phase", { to: "probing", reason: "смотрим, что держится" }).ok, true);
  assert.equal(call(db, sessionId, "goal_set", { aim: "энтропия", readyWhen: "сформулирует сама" }).ok, true);
  let nodeId = "";
  for (const title of ["беспорядок", "неубывание", "границы"]) {
    const result = call(db, sessionId, "plan_add", { title, why: "без этого закон на словах", readyWhen: "приведёт пример" });
    nodeId = String(effect(result).plan_node_id);
  }
  assert.equal(call(db, sessionId, "set_phase", { to: "planned", reason: "план из трёх узлов" }).ok, true);
  const step = call(db, sessionId, "step_open", { planNodeId: nodeId });
  assert.equal(step.ok, true);
  assert.equal(call(db, sessionId, "set_phase", { to: "teaching", reason: "первый шаг открыт" }).ok, true);
  return { stepId: String(effect(step).step_id), nodeId };
}

test("the tool list follows the phase, and only the phase", () => {
  const { db, sessionId } = lesson();
  assert.deepEqual(availableTools(db, sessionId), ["set_phase", "probe_record", "graph_lookup", "graph_search", "review_due"]);

  toTeaching(db, sessionId);
  const offered = availableTools(db, sessionId);
  assert.ok(offered.includes("check_ask"));
  assert.ok(offered.includes("step_accept"));
  assert.ok(!offered.includes("goal_set"), "цель ставится до обучения");
});

test("a tool the phase never granted is refused even when called directly", () => {
  const { db, sessionId } = lesson();
  const result = call(db, sessionId, "goal_set", { aim: "энтропия", readyWhen: "сформулирует" });

  const denied = refusal(result);
  assert.equal(denied.code, "no_capability");
  assert.match(denied.hint, /plan\.write/);
  assert.match(denied.hint, /probing/);
  assert.deepEqual(toolJournal(db, sessionId).map((row) => row.denial), ["no_capability"]);
});

test("a call that fits writes its effect and lands in the journal", () => {
  const { db, sessionId } = lesson();
  call(db, sessionId, "set_phase", { to: "probing", reason: "замер" });

  const result = call(db, sessionId, "goal_set", { aim: "энтропия", readyWhen: "сформулирует сама" });
  assert.equal(result.ok, true);
  assert.ok(String(effect(result).goal_id).startsWith("gol_"));

  const [row] = toolJournal(db, sessionId);
  assert.deepEqual(
    { name: row!.name, denial: row!.denial, args: row!.args, created_at: row!.created_at },
    {
      name: "goal_set",
      denial: null,
      args: { aim: "энтропия", readyWhen: "сформулирует сама" },
      created_at: "2026-04-04T04:04:04.000Z",
    },
  );
});

test("a refusal is a code and a hint, and nothing is written", () => {
  const { db, sessionId } = lesson();
  call(db, sessionId, "set_phase", { to: "probing", reason: "замер" });

  const result = call(db, sessionId, "plan_add", { title: "беспорядок", why: "   ", readyWhen: "пример" });
  const denied = refusal(result);
  assert.equal(denied.code, "plan_needs_purpose");
  assert.match(denied.hint, /title, why и ready_when/);
  assert.deepEqual(planNodes(db, sessionId), []);
  assert.deepEqual(toolJournal(db, sessionId).map((row) => row.denial), ["plan_needs_purpose", null]); // свежие сверху
});

test("arguments are data: the model cannot type them for us", () => {
  const { db, sessionId } = lesson();
  call(db, sessionId, "set_phase", { to: "probing", reason: "замер" });

  const cases: [unknown, string][] = [
    [{ aim: 42, readyWhen: "пример" }, "bad_args"],
    [{ aim: ["энтропия"], readyWhen: "пример" }, "bad_args"],
    [{ aim: "энтропия" }, "bad_args"],
    [{ aim: 42 }, "bad_args"],
    [undefined, "bad_args"],
    ["не объект", "bad_args"],
  ];
  for (const [args, code] of cases) {
    assert.equal(refusal(call(db, sessionId, "goal_set", args)).code, code, `аргументы ${JSON.stringify(args)} не отвергнуты`);
  }

  assert.equal(refusal(call(db, sessionId, "set_phase", { to: "вчерашняя", reason: "хочу" })).code, "bad_args");
  // Пустой текст — не ошибка формы: поле пустое там, где правило говорит, что оно значит.
  assert.equal(refusal(call(db, sessionId, "goal_set", { aim: "энтропия", readyWhen: "   " })).code, "goal_needs_ready_when");
  assert.deepEqual(planNodes(db, sessionId), []);
});

test("M-04 a check arrives with its options and without its key", () => {
  const { db, sessionId } = lesson();
  const { stepId } = toTeaching(db, sessionId);

  const asked = call(db, sessionId, "check_ask", {
    stepId,
    kind: "choice",
    stem: "Что не убывает в замкнутой системе?",
    options: ["энтропия", "порядок", "свобода"],
    correct: 2,
  });

  const shown = effect(asked);
  assert.deepEqual(Object.keys(shown).sort(), ["check_id", "kind", "options", "stem", "step_id"]);
  assert.deepEqual([...(shown.options as string[])].sort(), ["порядок", "свобода", "энтропия"]);
  assert.doesNotMatch(JSON.stringify(shown), /correct|reference/);

  const wrongKey = call(db, sessionId, "check_ask", {
    kind: "choice",
    stem: "Ещё раз",
    options: ["да", "нет"],
    correct: 5,
  });
  assert.equal(refusal(wrongKey).code, "bad_args");
});

test("M-03 the answer comes from the learner, not from a tool call", () => {
  const { db, sessionId } = lesson();
  const { stepId } = toTeaching(db, sessionId);
  const asked = call(db, sessionId, "check_ask", {
    stepId,
    kind: "choice",
    stem: "Что не убывает?",
    options: ["энтропия", "порядок"],
    correct: 0,
  });
  const checkId = String(effect(asked).check_id);
  const shown = (effect(asked).options as string[]).indexOf("энтропия");

  const again = call(db, sessionId, "check_ask", { kind: "explain", stem: "Сформулируйте", reference: "не убывает" });
  assert.equal(refusal(again).code, "check_already_open");

  recordAnswer(db, { checkId, chosen: shown, confidence: 80 });
  const verdict = stepVerdict(db, stepId)!;
  assert.deepEqual(
    { checkId: verdict.checkId, status: verdict.status, reason: verdict.reason },
    { checkId, status: "passed", reason: "matched" },
  );
});

test("M-02 a step is accepted through the tool only on a passed verdict", () => {
  const { db, sessionId } = lesson();
  const { stepId } = toTeaching(db, sessionId);
  const asked = call(db, sessionId, "check_ask", {
    stepId,
    kind: "choice",
    stem: "Что не убывает?",
    options: ["энтропия", "порядок"],
    correct: 0,
  });
  const checkId = String(effect(asked).check_id);
  const options = effect(asked).options as string[];

  recordAnswer(db, { checkId, chosen: options.indexOf("порядок"), confidence: 90 });
  const refused = call(db, sessionId, "step_accept", { stepId });
  assert.equal(refusal(refused).code, "check_not_passed");

  const second = call(db, sessionId, "check_ask", {
    stepId,
    kind: "choice",
    stem: "Тогда ещё раз",
    options: ["энтропия", "порядок"],
    correct: 0,
  });
  const right = optionOrder(String(effect(second).check_id), options.length).indexOf(0);
  recordAnswer(db, { checkId: String(effect(second).check_id), chosen: right, confidence: 70 });

  const accepted = call(db, sessionId, "step_accept", { stepId });
  assert.equal(accepted.ok, true);
  assert.equal(effect(accepted).status, "accepted");
});

test("an unknown tool is refused and recorded, not swallowed", () => {
  const { db, sessionId } = lesson();
  const result = call(db, sessionId, "lesson_done", { everything: true });

  assert.equal(refusal(result).code, "unknown_tool");
  const [row] = toolJournal(db, sessionId);
  assert.deepEqual({ name: row!.name, denial: row!.denial }, { name: "lesson_done", denial: "unknown_tool" });
});

test("every tool says which capability it needs, and the phase table knows it", () => {
  const names = TOOLS.map((tool) => tool.name);
  assert.deepEqual(new Set(names).size, names.length, "имена инструментов не повторяются");
  for (const tool of TOOLS) {
    assert.ok(tool.purpose.trim().length > 0, `${tool.name}: пустое описание для модели`);
    assert.match(tool.capability, /^[a-z]+\.[a-z]+$/);
  }
});

test("model-written fields land in the base under their ceilings", () => {
  const { db, sessionId } = lesson();
  call(db, sessionId, "set_phase", { to: "probing", reason: "замер" });
  // A verbose model cannot inflate the fact block: ceilings are pinned here.
  const long = "д".repeat(3000);
  const goal = effect(call(db, sessionId, "goal_set", { aim: long, readyWhen: long }));
  assert.equal((goal.aim as string).length, MODEL_FIELD_LIMITS.aim + 1);
  effect(call(db, sessionId, "plan_add", { title: "коротко", why: "зачем", readyWhen: "как" }));
  effect(call(db, sessionId, "plan_add", { title: "ещё", why: "зачем", readyWhen: "как" }));
  const node = effect(call(db, sessionId, "plan_add", { title: long, why: long, readyWhen: long }));
  assert.ok(String(node.plan_node_id).startsWith("pln_"));
  const stored = (db.prepare("select title from plan_node where session_id = ? order by rowid desc limit 1").all(sessionId) as { title: string }[])[0]!;
  assert.equal(stored.title.length, MODEL_FIELD_LIMITS.title + 1);
  assert.ok(stored.title.endsWith("…"), "срез обозначен знаком, а не молча проглочен");
  // Варианты проверки тоже под колпаком.
  effect(call(db, sessionId, "set_phase", { to: "planned", reason: "план есть" }));
  effect(call(db, sessionId, "step_open", { planNodeId: String(node.plan_node_id) }));
  effect(call(db, sessionId, "set_phase", { to: "teaching", reason: "шаг открыт" }));
  const asked = effect(
    call(db, sessionId, "check_ask", {
      kind: "choice",
      stem: "вопрос",
      options: ["д".repeat(500), "б"],
      correct: 0,
    }),
  );
  const options = asked.options as string[];
  // Порядок показа перемешан (M-04) — проверяем сам факт колпака, а не позицию.
  assert.equal(Math.max(...options.map((one) => one.length)), MODEL_FIELD_LIMITS.option + 1);
});

test("a choice check lives between two and eight options, refused rather than trimmed", () => {
  const { db, sessionId } = lesson();
  toTeaching(db, sessionId);
  const one = call(db, sessionId, "check_ask", { kind: "choice", stem: "вопрос", options: ["один"], correct: 0 });
  assert.equal(refusal(one).code, "check_needs_options");
  const nine = call(db, sessionId, "check_ask", {
    kind: "choice",
    stem: "вопрос",
    options: Array.from({ length: 9 }, (_, i) => `вариант ${i}`),
    correct: 0,
  });
  assert.equal(refusal(nine).code, "check_too_many_options");
  // Верхняя граница живая: восемь проходят, ключ считает по списку модели.
  const eight = call(db, sessionId, "check_ask", {
    kind: "choice",
    stem: "вопрос",
    options: Array.from({ length: 8 }, (_, i) => `вариант ${i}`),
    correct: 7,
  });
  assert.ok(eight.ok, "восемь вариантов — вопрос ещё влезает в карточку");
});

test("the probe, the node text and the evidence land under their ceilings too", () => {
  const { db, sessionId } = lesson();
  // Замер: sign и note — текст модели, они под теми же колпаками, что и всё остальное.
  const long = "д".repeat(3000);
  effect(call(db, sessionId, "probe_record", { observations: [{ sign: long, relation: "holds", note: long }] }));
  const obs = db.prepare("select sign, note from observation order by rowid desc limit 1").get() as { sign: string; note: string };
  assert.equal(obs.sign.length, MODEL_FIELD_LIMITS.sign + 1);
  assert.equal(obs.note.length, MODEL_FIELD_LIMITS.note + 1);
  // Число наблюдений за один замер закреплено тестом, а не комментарием.
  const many = call(db, sessionId, "probe_record", {
    observations: Array.from({ length: MAX_PROBE_OBSERVATIONS + 1 }, (_, i) => ({ sign: `признак ${i}`, relation: "holds" })),
  });
  assert.equal(refusal(many).code, "probe_too_many");

  // Узел и противоречие: текст карты тоже пишется моделью.
  const { stepId, nodeId } = toTeaching(db, sessionId);
  call(db, sessionId, "check_ask", { stepId, kind: "choice", stem: "Что не убывает?", options: ["энтропия", "порядок"], correct: 0 });
  const checkId = (db.prepare(`select id from "check" order by rowid desc limit 1`).get() as { id: string }).id;
  const key = (db.prepare(`select correct_choice as k from "check" where id = ?`).get(checkId) as { k: number }).k;
  recordAnswer(db, { checkId, chosen: optionOrder(checkId, 2).indexOf(key), confidence: 70 });
  effect(call(db, sessionId, "step_accept", { stepId }));
  const first = effect(call(db, sessionId, "node_record", { text: long, isRoot: true }));
  // Второй узел — из второго принятого шага: шаг порождает ровно один узел.
  const spare = planNodes(db, sessionId).find((node) => node.id !== nodeId)!;
  const stepId2 = String(effect(call(db, sessionId, "step_open", { planNodeId: spare.id })).step_id);
  call(db, sessionId, "check_ask", { stepId: stepId2, kind: "choice", stem: "Второй вопрос?", options: ["а", "б"], correct: 0 });
  const checkId2 = (db.prepare(`select id from "check" order by rowid desc limit 1`).get() as { id: string }).id;
  const key2 = (db.prepare(`select correct_choice as k from "check" where id = ?`).get(checkId2) as { k: number }).k;
  recordAnswer(db, { checkId: checkId2, chosen: optionOrder(checkId2, 2).indexOf(key2), confidence: 70 });
  effect(call(db, sessionId, "step_accept", { stepId: stepId2 }));
  const second = effect(call(db, sessionId, "node_record", { text: "второй узел", isRoot: true }));
  const storedClaim = db.prepare("select text from claim where id = ?").get(first.claim_id) as { text: string };
  assert.equal(storedClaim.text.length, MODEL_FIELD_LIMITS.claim + 1);
  effect(call(db, sessionId, "contradiction_open", { claimId: first.claim_id, againstClaimId: second.claim_id, evidence: long }));
  const clash = db.prepare("select evidence from contradiction limit 1").get() as { evidence: string };
  assert.equal(clash.evidence.length, MODEL_FIELD_LIMITS.evidence + 1);
});

test("item 46: the accepted step calls for its node, and the node is born there", () => {
  const { db, sessionId } = lesson();
  const { stepId } = toTeaching(db, sessionId);
  call(db, sessionId, "check_ask", { stepId, kind: "choice", stem: "Что не убывает?", options: ["энтропия", "порядок"], correct: 0 });
  const checkId = (db.prepare(`select id from "check" order by rowid desc limit 1`).get() as { id: string }).id;
  const key = (db.prepare(`select correct_choice as k from "check" where id = ?`).get(checkId) as { k: number }).k;
  const shown = optionOrder(checkId, 2).indexOf(key);
  recordAnswer(db, { checkId, chosen: shown, confidence: 70 });
  assert.deepEqual(verdictOf(db, checkId), { status: "passed", reason: "matched" });
  const accepted = effect(call(db, sessionId, "step_accept", { stepId }));
  assert.equal(accepted.status, "accepted");
  assert.match(String(accepted.hint), /node_record/, "зов узла обязан звучать в момент рождения");
  const node = effect(call(db, sessionId, "node_record", { text: "энтропия — мера числа способов", isRoot: true }));
  assert.equal(typeof node.claim_id, "string", "принятый шаг рождает узел");
});

/**
 * review_due — the queue as the teacher sees it (round 3, [R4]). The registry
 * rule first: an unread tool is a tool that does not exist for the model.
 */
test("review_due is offered exactly where graph.read is granted", () => {
  const { db, sessionId } = lesson();
  assert.ok(availableTools(db, sessionId).includes("review_due"), "start отдаёт graph.read — очередь видна");
  assert.ok(toolSchemas(db, sessionId).some((schema) => schema.name === "review_due"), "схема уехала в wire");

  db.prepare("delete from session_capability where session_id = ? and capability = 'graph.read'").run(sessionId);
  assert.ok(!availableTools(db, sessionId).includes("review_due"), "без graph.read инструмента нет");
  assert.ok(!toolSchemas(db, sessionId).some((schema) => schema.name === "review_due"), "и в схемах его нет");
  assert.equal(refusal(call(db, sessionId, "review_due", {})).code, "no_capability", "и прямым вызовом не вызывается");
});

test("review_due names the queue in the fields it owns, capped at its own ceiling", () => {
  const { db, sessionId } = lesson();
  for (let i = 0; i < REVIEW_TOOL_LIMIT + 5; i += 1) {
    db.prepare("insert into claim (id, session_id, text, is_root, created_at) values (?, ?, ?, 1, '2026-01-01T00:00:00Z')")
      .run(`clm_${String(i).padStart(3, "0")}`, sessionId, `узел ${i}`);
  }

  const read = effect(call(db, sessionId, "review_due", {}));
  const reviews = read.reviews as Record<string, unknown>[];
  assert.deepEqual(Object.keys(reviews[0]!).sort(), ["due_at", "id", "reason", "retrievability", "text"],
    "ни стиральности, ни урока: только поля очереди");
  assert.match(String(read.at), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, "серверные часы, одна форма");
  assert.deepEqual(read.reviews, effect(call(db, sessionId, "review_due", { limit: 10 })).reviews,
    "молчаливый вход — десять пунктов, не вся очередь");
  const capped = effect(call(db, sessionId, "review_due", { limit: 1000 })) as { reviews: unknown[] };
  assert.equal(capped.reviews.length, REVIEW_TOOL_LIMIT, `потолок ${REVIEW_TOOL_LIMIT} назван и держится`);
  assert.equal(refusal(call(db, sessionId, "review_due", { limit: 0 })).code, "bad_args");
  assert.equal(refusal(call(db, sessionId, "review_due", { limit: 2.5 })).code, "bad_args");

  // Строка, до которой очередь доехала и которой нечего сказать, — в skipped.
  const { db: small, sessionId: smallId } = lesson();
  small.prepare("insert into claim (id, session_id, text, is_root, created_at) values ('clm_broken', ?, 'кривой срок', 1, '2026-01-01T00:00:00Z')").run(smallId);
  small.prepare("insert into claim (id, session_id, text, is_root, created_at, due_at) values ('clm_ripe', ?, 'созрел', 1, '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z')").run(smallId);
  small.prepare("update claim set due_at = null, status = 'question' where id = 'clm_broken'").run();
  const second = effect(call(small, smallId, "review_due", {})) as { reviews: { id: string }[]; skipped: number };
  assert.deepEqual(second.reviews.map((row) => row.id), ["clm_ripe"]);
  assert.equal(second.skipped, 1, "пропуск назван числом, а не промолчан");
});
