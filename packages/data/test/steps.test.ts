import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { fixedClock, optionOrder } from "@lth/domain";
import {
  acceptStep,
  addPlanNode,
  createSession,
  currentStep,
  getPlanNode,
  getStep,
  listEvents,
  migrate,
  openCheck,
  openDb,
  openStep,
  recordAnswer,
  recordVerdict,
  RefusedError,
  steps,
  stepVerdict,
  type Db,
} from "../src/index.ts";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

function lesson(): { db: Db; sessionId: string; nodeId: string } {
  const db = openDb(":memory:");
  migrate(db, { dir: MIGRATIONS, file: ":memory:" });
  const session = createSession(db, { title: "Энтропия" });
  const node = addPlanNode(db, { sessionId: session.id, title: "почему не убывает", why: "иначе закон на словах", readyWhen: "сформулирует" });
  return { db, sessionId: session.id, nodeId: node.id };
}

function code(running: () => unknown): string | null {
  try {
    running();
    return null;
  } catch (error) {
    return error instanceof RefusedError ? error.code : `не RefusedError: ${(error as Error).message}`;
  }
}

/**
 * stepVerdict without its moment: these assertions are about which verdict the
 * step ended on. That the contract also carries the verdict's moment is pinned
 * below (`createdAt` named once) and used by the birth path in verdict-review.test.ts.
 */
function verdictFacts(db: Db, stepId: string) {
  const verdict = stepVerdict(db, stepId);
  return verdict === null ? null : { checkId: verdict.checkId, status: verdict.status, reason: verdict.reason };
}

/** Answers the open check of `step` either the right way or the wrong way. */
function answerCheck(db: Db, sessionId: string, stepId: string, right: boolean): string {
  const options = ["энтропия", "порядок"];
  const key = right ? 0 : 1;
  const { check } = openCheck(db, { sessionId, stepId, kind: "choice", stem: "Что не убывает?", options, correct: key });
  recordAnswer(db, { checkId: check.id, chosen: optionOrder(check.id, options.length).indexOf(key), confidence: 65 });
  return check.id;
}

test("M-07 a step is opened for a plan node of this lesson", () => {
  const { db, sessionId, nodeId } = lesson();
  const other = lesson();

  assert.equal(code(() => openStep(db, { sessionId, planNodeId: other.nodeId })), "step_needs_plan_node");
  assert.equal(code(() => openStep(db, { sessionId, planNodeId: "pln_нет" })), "step_needs_plan_node");
  assert.deepEqual(steps(db, sessionId), []);

  assert.equal(openStep(db, { sessionId, planNodeId: nodeId }).status, "open");
});

test("M-02 a step without a check cannot be accepted, and the refusal says what is missing", () => {
  const { db, sessionId, nodeId } = lesson();
  const step = openStep(db, { sessionId, planNodeId: nodeId });

  let message = "";
  try {
    acceptStep(db, { sessionId, stepId: step.id });
  } catch (error) {
    message = (error as Error).message;
  }
  assert.equal(code(() => acceptStep(db, { sessionId, stepId: step.id })), "step_without_check");
  assert.match(message, /check_ask/);
  assert.equal(getStep(db, step.id)?.status, "open");
});

test("M-02 an unanswered or failed check does not accept the step", () => {
  const { db, sessionId, nodeId } = lesson();
  const step = openStep(db, { sessionId, planNodeId: nodeId });
  const first = openCheck(db, { sessionId, stepId: step.id, kind: "choice", stem: "Что не убывает?", options: ["энтропия", "порядок"], correct: 0 });

  assert.equal(stepVerdict(db, step.id), null);
  assert.equal(code(() => acceptStep(db, { sessionId, stepId: step.id })), "check_unanswered");

  // «Не знаю» закрывает проверку вердиктом, и следующая проверка уже возможна.
  recordAnswer(db, { checkId: first.check.id, unknown: true, confidence: 0 });
  const options = ["энтропия", "порядок"];
  const { check } = openCheck(db, { sessionId, stepId: step.id, kind: "choice", stem: "А теперь точно", options, correct: 0 });
  assert.deepEqual(verdictFacts(db, step.id), { checkId: first.check.id, status: "not_yet", reason: "unknown_admitted" });

  const wrongShown = optionOrder(check.id, options.length).indexOf(1);
  recordAnswer(db, { checkId: check.id, chosen: wrongShown, confidence: 90 });

  assert.deepEqual(verdictFacts(db, step.id), { checkId: check.id, status: "not_yet", reason: "mismatched:1" });
  assert.equal(code(() => acceptStep(db, { sessionId, stepId: step.id })), "check_not_passed");
});

test("M-02 a passed verdict accepts the step and counts the plan node", () => {
  const { db, sessionId, nodeId } = lesson();
  const step = openStep(db, { sessionId, planNodeId: nodeId });
  const checkId = answerCheck(db, sessionId, step.id, true);

  const accepted = acceptStep(db, { sessionId, stepId: step.id });
  assert.equal(accepted.status, "accepted");
  assert.ok(accepted.accepted_at);
  assert.equal(getPlanNode(db, nodeId)?.accepted_at, accepted.accepted_at);
  assert.equal(currentStep(db, sessionId), null);

  const events = listEvents(db, sessionId).filter((row) => row.type === "step_accepted");
  assert.equal(events.length, 1);
  assert.deepEqual(events[0]!.payload, { step_id: step.id, plan_node_id: nodeId, check_id: checkId });
  assert.equal(events[0]!.actor, "server");
});

test("M-02 a step is accepted once, and only inside its own lesson", () => {
  const { db, sessionId, nodeId } = lesson();
  const step = openStep(db, { sessionId, planNodeId: nodeId });
  answerCheck(db, sessionId, step.id, true);
  acceptStep(db, { sessionId, stepId: step.id });

  assert.equal(code(() => acceptStep(db, { sessionId, stepId: step.id })), "already_accepted");

  const other = lesson();
  assert.equal(code(() => acceptStep(other.db, { sessionId: other.sessionId, stepId: step.id })), "step_missing");
  assert.equal(code(() => acceptStep(db, { sessionId, stepId: "stp_нет" })), "step_missing");
});

test("the lesson is on the newest open step, even opened in the same instant", () => {
  const { db, sessionId, nodeId } = lesson();
  const at = fixedClock("2026-02-02T10:00:00Z");
  const first = openStep(db, { sessionId, planNodeId: nodeId, now: at });
  const second = openStep(db, { sessionId, planNodeId: nodeId, now: at });
  assert.equal(first.created_at, second.created_at);
  assert.equal(currentStep(db, sessionId)?.id, second.id);

  answerCheck(db, sessionId, second.id, true);
  acceptStep(db, { sessionId, stepId: second.id });
  assert.equal(currentStep(db, sessionId)?.id, first.id);
  assert.deepEqual(
    steps(db, sessionId).map((row) => row.status),
    ["open", "accepted"],
  );
});

test("a free answer needs the grader before it can accept the step", () => {
  const { db, sessionId, nodeId } = lesson();
  const step = openStep(db, { sessionId, planNodeId: nodeId });
  const { check, view } = openCheck(db, {
    sessionId,
    stepId: step.id,
    kind: "explain",
    stem: "Сформулируйте второе начало",
    reference: "Энтропия замкнутой системы не убывает",
  });
  assert.deepEqual(view.options, []);
  recordAnswer(db, { checkId: check.id, text: "она растёт", confidence: 55 });

  assert.equal(code(() => acceptStep(db, { sessionId, stepId: step.id })), "check_unanswered");

  recordVerdict(db, { checkId: check.id, status: "passed", reason: "совпало с эталоном" });
  assert.deepEqual(verdictFacts(db, step.id), { checkId: check.id, status: "passed", reason: "совпало с эталоном" });
  // The verdict's own moment is part of the contract: memory is measured from
  // the answer, and a later reader must not have to guess when it happened.
  assert.match(stepVerdict(db, step.id)!.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  assert.equal(acceptStep(db, { sessionId, stepId: step.id }).status, "accepted");
});
