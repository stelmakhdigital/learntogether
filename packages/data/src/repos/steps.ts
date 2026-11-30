import { checkStepAccept, newId, systemClock, type Clock, type Denial } from "@lth/domain";
import type { Db } from "../db.ts";
import { RefusedError } from "../errors.ts";
import { appendEvent } from "./events.ts";

export type StepStatus = "open" | "accepted" | "dropped";

export type Step = {
  id: string;
  session_id: string;
  plan_node_id: string;
  status: StepStatus;
  created_at: string;
  accepted_at: string | null;
};

/** What each refusal asks the teacher to do instead (M-02). */
export const STEP_HINT: Record<string, string> = {
  already_accepted: "этот шаг уже принят",
  step_without_check: "у шага ещё не было проверки: check_ask",
  check_unanswered: "на шаге нет пройденной проверки: ученик не ответил или вердикт ещё не записан",
  check_not_passed: "вердикт not_yet: объясните иначе и откройте новую проверку",
};

/** A step belongs to a plan node of the same lesson (M-07). */
export function openStep(db: Db, input: { sessionId: string; planNodeId: string; now?: Clock }): Step {
  const id = newId("stp");
  return db.transaction(() => {
    const node = db.prepare("select id from plan_node where id = ? and session_id = ?").get(input.planNodeId, input.sessionId);
    if (!node) throw new RefusedError("step_needs_plan_node", `узла плана ${input.planNodeId} в этом уроке нет`);

    const now = (input.now ?? systemClock)().toISOString();
    db.prepare("insert into step (id, session_id, plan_node_id, status, created_at) values (?, ?, ?, 'open', ?)").run(
      id,
      input.sessionId,
      input.planNodeId,
      now,
    );
    appendEvent(db, {
      sessionId: input.sessionId,
      type: "step_opened",
      actor: "teacher",
      payload: { step_id: id, plan_node_id: input.planNodeId },
      ...(input.now ? { now: input.now } : {}),
    });
    return getStep(db, id)!;
  })();
}

export function getStep(db: Db, id: string): Step | null {
  return (db.prepare("select * from step where id = ?").get(id) as Step | undefined) ?? null;
}

export function steps(db: Db, sessionId: string): Step[] {
  // Insertion order is the fact: two steps opened in the same millisecond are
  // indistinguishable by created_at, and a uuid tells nothing about which came first.
  return db.prepare("select * from step where session_id = ? order by rowid").all(sessionId) as Step[];
}

/** The step the lesson is on: the newest one still open. */
export function currentStep(db: Db, sessionId: string): Step | null {
  const row = db
    .prepare("select * from step where session_id = ? and status = 'open' order by rowid desc limit 1")
    .get(sessionId) as Step | undefined;
  return row ?? null;
}

/**
 * The verdict the step's latest closed check ended with, if any.
 *
 * `createdAt` is part of this contract, not decoration: memory is measured
 * from the learner's answer, so whoever reschedules by a verdict needs the
 * moment of that verdict — not the moment a later reader happened to ask.
 */
export function stepVerdict(db: Db, stepId: string): {
  checkId: string;
  status: "passed" | "not_yet";
  reason: string;
  createdAt: string;
} | null {
  const row = db
    .prepare(
      `select c.id as check_id, v.status as status, v.reason as reason, v.created_at as created_at
       from "check" c join verdict v on v.check_id = c.id
       where c.step_id = ? and c.closed_at is not null
       order by c.rowid desc limit 1`,
    )
    .get(stepId) as { check_id: string; status: "passed" | "not_yet"; reason: string; created_at: string } | undefined;
  return row ? { checkId: row.check_id, status: row.status, reason: row.reason, createdAt: row.created_at } : null;
}

/**
 * M-02: a step is accepted by the server, on the strength of a verdict it
 * computed itself. Praise in the model's prose changes nothing here.
 */
export function acceptStep(db: Db, input: { sessionId: string; stepId: string; now?: Clock }): Step {
  return db.transaction(() => {
    const step = getStep(db, input.stepId);
    if (!step || step.session_id !== input.sessionId) throw new RefusedError("step_missing", `шага ${input.stepId} в этом уроке нет`);

    const verdict = stepVerdict(db, step.id);
    const check = checkStepAccept({
      hasCheck: db.prepare(`select 1 as one from "check" where step_id = ? limit 1`).get(step.id) !== undefined,
      verdict: verdict?.status ?? null,
      accepted: step.status === "accepted",
    });
    if (!check.ok) throw new RefusedError((check as Denial).code, STEP_HINT[(check as Denial).code] ?? "шаг не готов");

    const now = (input.now ?? systemClock)().toISOString();
    db.prepare("update step set status = 'accepted', accepted_at = ? where id = ?").run(now, step.id);
    db.prepare("update plan_node set accepted_at = ? where id = ? and accepted_at is null").run(now, step.plan_node_id);
    appendEvent(db, {
      sessionId: input.sessionId,
      type: "step_accepted",
      actor: "server",
      payload: { step_id: step.id, plan_node_id: step.plan_node_id, check_id: verdict?.checkId ?? null },
      ...(input.now ? { now: input.now } : {}),
    });
    return getStep(db, step.id)!;
  })();
}
