import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { optionOrder } from "@lth/domain";
import {
  acceptStep,
  addPlanNode,
  capabilities,
  createSession,
  currentPhase,
  grantCapabilities,
  hasCapability,
  migrate,
  openCheck,
  openDb,
  openStep,
  phaseFacts,
  recordAnswer,
  recordSelfExplanation,
  RefusedError,
  setGoal,
  transitionPhase,
  type Db,
} from "../src/index.ts";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

function lesson(): { db: Db; sessionId: string } {
  const db = openDb(":memory:");
  migrate(db, { dir: MIGRATIONS, file: ":memory:" });
  const session = createSession(db, { title: "Энтропия" });
  return { db, sessionId: session.id };
}

function code(running: () => unknown): string | null {
  try {
    running();
    return null;
  } catch (error) {
    return error instanceof RefusedError ? error.code : `не RefusedError: ${(error as Error).message}`;
  }
}

function planned(db: Db, sessionId: string): void {
  setGoal(db, { sessionId, aim: "разобраться в энтропии", readyWhen: "сформулирует своими словами" });
  for (const title of ["что считается беспорядком", "почему не убывает", "где границы"]) {
    addPlanNode(db, { sessionId, title, why: "без этого объяснение повиснет", readyWhen: "назовёт пример" });
  }
}

/** A step driven to a passed check, so a step can be accepted. */
function passedStep(db: Db, sessionId: string, planNodeId: string): void {
  const step = openStep(db, { sessionId, planNodeId });
  const { check } = openCheck(db, {
    sessionId,
    stepId: step.id,
    kind: "choice",
    stem: "Что не убывает в замкнутой системе?",
    options: ["энтропия", "порядок"],
    correct: 0,
  });
  recordAnswer(db, { checkId: check.id, chosen: optionOrder(check.id, 2).indexOf(0), confidence: 70 });
  acceptStep(db, { sessionId, stepId: step.id });
}

test("a fresh lesson holds the start phase and what the start phase may do", () => {
  const { db, sessionId } = lesson();
  assert.equal(currentPhase(db, sessionId), "start");
  assert.deepEqual(capabilities(db, sessionId), ["graph.read", "phase.write", "probe.write"]);
  assert.equal(hasCapability(db, sessionId, "check.write"), false);
  assert.equal(code(() => currentPhase(db, "ses_нет")), "session_missing");
});

test("M-01 a phase change is refused with a hint, not a shrug", () => {
  const { db, sessionId } = lesson();
  assert.equal(code(() => transitionPhase(db, { sessionId, to: "teaching", reason: "пора" })), "phase_not_allowed");
  assert.equal(code(() => transitionPhase(db, { sessionId, to: "planned", reason: "пора" })), "phase_not_allowed");
  assert.equal(code(() => transitionPhase(db, { sessionId, to: "probing", reason: "  " })), "phase_reason_missing");
  assert.equal(currentPhase(db, sessionId), "start");

  // The condition is only asked about the phase being entered, so a jump is
  // refused for the jump itself, not for a missing goal.
  transitionPhase(db, { sessionId, to: "probing", reason: "замер" });
  assert.equal(code(() => transitionPhase(db, { sessionId, to: "planned", reason: "пора" })), "goal_missing");
});

test("M-01 forward one step at a time, each with its condition", () => {
  const { db, sessionId } = lesson();

  const probing = transitionPhase(db, { sessionId, to: "probing", reason: "надо узнать, что уже держится" });
  assert.deepEqual(probing.capabilities.includes("plan.write"), true);

  setGoal(db, { sessionId, aim: "энтропия", readyWhen: "сформулирует" });
  assert.equal(code(() => transitionPhase(db, { sessionId, to: "planned", reason: "поняли базу" })), "plan_too_thin");

  addPlanNode(db, { sessionId, title: "а", why: "зачем а", readyWhen: "как" });
  addPlanNode(db, { sessionId, title: "б", why: "зачем б", readyWhen: "как" });
  assert.equal(code(() => transitionPhase(db, { sessionId, to: "planned", reason: "поняли базу" })), "plan_too_thin");

  addPlanNode(db, { sessionId, title: "в", why: "зачем в", readyWhen: "как" });
  const toPlanned = transitionPhase(db, { sessionId, to: "planned", reason: "план собран" });
  assert.equal(toPlanned.phase, "planned");
  assert.equal(hasCapability(db, sessionId, "step.write"), true);
  assert.equal(hasCapability(db, sessionId, "probe.write"), false);

  assert.equal(code(() => transitionPhase(db, { sessionId, to: "teaching", reason: "начинаем" })), "no_open_step");
  const node = addPlanNode(db, { sessionId, title: "г", why: "зачем г", readyWhen: "как" });
  openStep(db, { sessionId, planNodeId: node.id });
  assert.equal(transitionPhase(db, { sessionId, to: "teaching", reason: "первый шаг открыт" }).phase, "teaching");
  assert.equal(hasCapability(db, sessionId, "check.write"), true);
});

test("M-01 closing waits for the answer, half the plan, and the self-explanation", () => {
  const { db, sessionId } = lesson();
  planned(db, sessionId);
  transitionPhase(db, { sessionId, to: "probing", reason: "замер" });
  transitionPhase(db, { sessionId, to: "planned", reason: "план" });
  const node = addPlanNode(db, { sessionId, title: "шаг", why: "зачем", readyWhen: "как" });
  const step = openStep(db, { sessionId, planNodeId: node.id });
  transitionPhase(db, { sessionId, to: "teaching", reason: "шаг открыт" });

  const { check } = openCheck(db, {
    sessionId,
    stepId: step.id,
    kind: "choice",
    stem: "вопрос",
    options: ["да", "нет"],
    correct: 0,
  });
  assert.equal(code(() => transitionPhase(db, { sessionId, to: "closing", reason: "хватит" })), "check_open");

  recordAnswer(db, { checkId: check.id, chosen: optionOrder(check.id, 2).indexOf(1), confidence: 40 });
  assert.equal(code(() => transitionPhase(db, { sessionId, to: "closing", reason: "хватит" })), "steps_incomplete");

  const nodes = ["что считается беспорядком", "почему не убывает", "где границы"];
  for (const title of nodes.slice(0, 2)) {
    const row = db.prepare("select id from plan_node where session_id = ? and title = ?").get(sessionId, title) as { id: string };
    passedStep(db, sessionId, row.id);
  }

  transitionPhase(db, { sessionId, to: "closing", reason: "шагов принято достаточно" });
  assert.equal(currentPhase(db, sessionId), "closing");
  assert.equal(code(() => transitionPhase(db, { sessionId, to: "done", reason: "сворачиваем" })), "self_explanation_missing");

  recordSelfExplanation(db, { sessionId, text: "энтропия — это то, что не убывает, и граница в замкнутости" });
  const done = transitionPhase(db, { sessionId, to: "done", reason: "самообъяснение сверено" });
  assert.equal(done.phase, "done");
  assert.deepEqual(capabilities(db, sessionId), ["graph.read"]);
});

test("M-01 going back takes away what the earlier phase never had", () => {
  const { db, sessionId } = lesson();
  planned(db, sessionId);
  transitionPhase(db, { sessionId, to: "probing", reason: "замер" });
  transitionPhase(db, { sessionId, to: "planned", reason: "план" });
  const node = addPlanNode(db, { sessionId, title: "шаг", why: "зачем", readyWhen: "как" });
  openStep(db, { sessionId, planNodeId: node.id });
  transitionPhase(db, { sessionId, to: "teaching", reason: "учим" });
  assert.equal(hasCapability(db, sessionId, "step.accept"), true);

  const back = transitionPhase(db, { sessionId, to: "planned", reason: "ученик потерялся, вернёмся к плану" });
  assert.equal(back.phase, "planned");
  assert.equal(hasCapability(db, sessionId, "step.accept"), false);
  assert.equal(hasCapability(db, sessionId, "check.write"), false);
});

test("facts come from the lesson's own records, not from what the model said", () => {
  const { db, sessionId } = lesson();
  assert.deepEqual(phaseFacts(db, sessionId), {
    goalSet: false,
    planNodes: 0,
    acceptedSteps: 0,
    openSteps: 0,
    openChecks: 0,
    selfExplained: false,
  });

  planned(db, sessionId);
  const node = db.prepare("select id from plan_node where session_id = ? limit 1").get(sessionId) as { id: string };
  passedStep(db, sessionId, node.id);
  const open = openStep(db, { sessionId, planNodeId: node.id });
  openCheck(db, { sessionId, stepId: open.id, kind: "choice", stem: "вопрос", options: ["а", "б"], correct: 1 });
  recordSelfExplanation(db, { sessionId, text: "сказал" });

  assert.deepEqual(phaseFacts(db, sessionId), {
    goalSet: true,
    planNodes: 3,
    acceptedSteps: 1,
    openSteps: 1,
    openChecks: 1,
    selfExplained: true,
  });
});

test("capabilities follow the phase even when written by hand", () => {
  const { db, sessionId } = lesson();
  db.prepare("update session set phase = 'teaching' where id = ?").run(sessionId);
  assert.deepEqual(grantCapabilities(db, sessionId).includes("check.write"), true);
  assert.deepEqual(capabilities(db, sessionId), capabilities(db, sessionId).sort());

  db.prepare("update session set phase = 'снег' where id = ?").run(sessionId);
  assert.equal(code(() => grantCapabilities(db, sessionId)), "unknown_phase");
});
