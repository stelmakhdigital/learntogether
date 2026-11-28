import { checkGoal, checkPlanNode, newId, systemClock, type Clock } from "@lth/domain";
import type { Db } from "../db.ts";
import { RefusedError } from "../errors.ts";
import { appendEvent } from "./events.ts";

export type Goal = { id: string; session_id: string; aim: string; ready_when: string; created_at: string };
export type PlanNode = {
  id: string;
  session_id: string;
  parent_id: string | null;
  title: string;
  why: string;
  ready_when: string;
  position: number;
  accepted_at: string | null;
};

/** M-07: a goal without a criterion cannot be checked against anything. */
export function setGoal(
  db: Db,
  input: { sessionId: string; aim: string; readyWhen: string; now?: Clock },
): Goal {
  const check = checkGoal({ aim: input.aim, readyWhen: input.readyWhen });
  if (!check.ok) throw new RefusedError(check.code, "цели нужны aim и ready_when — по нему сверяется финальное самообъяснение");

  const now = (input.now ?? systemClock)().toISOString();
  const id = newId("gol");
  return db.transaction(() => {
    db.prepare("insert into goal (id, session_id, aim, ready_when, created_at) values (?, ?, ?, ?, ?)").run(
      id,
      input.sessionId,
      input.aim.trim(),
      input.readyWhen.trim(),
      now,
    );
    appendEvent(db, {
      sessionId: input.sessionId,
      type: "goal",
      actor: "teacher",
      payload: { goal_id: id, aim: input.aim.trim(), ready_when: input.readyWhen.trim() },
      ...(input.now ? { now: input.now } : {}),
    });
    return getGoal(db, id)!;
  })();
}

export function getGoal(db: Db, id: string): Goal | null {
  return (db.prepare("select * from goal where id = ?").get(id) as Goal | undefined) ?? null;
}

/** The goal the lesson answers to: the newest one, since setting one is cheap. */
export function currentGoal(db: Db, sessionId: string): Goal | null {
  const row = db
    .prepare("select * from goal where session_id = ? order by rowid desc limit 1")
    .get(sessionId) as Goal | undefined;
  return row ?? null;
}

/** M-07: a plan node without a purpose is a table of contents, not a plan. */
export function addPlanNode(
  db: Db,
  input: { sessionId: string; title: string; why: string; readyWhen: string; parentId?: string; now?: Clock },
): PlanNode {
  const check = checkPlanNode({ title: input.title, why: input.why, readyWhen: input.readyWhen });
  if (!check.ok) throw new RefusedError(check.code, "у узла плана нужны title, why и ready_when");
  const id = newId("pln");

  return db.transaction(() => {
    if (input.parentId !== undefined) {
      const parent = db.prepare("select id from plan_node where id = ? and session_id = ?").get(input.parentId, input.sessionId);
      if (!parent) throw new RefusedError("plan_parent_missing", `узла ${input.parentId} в этом уроке нет`);
    }
    const last = db
      .prepare("select coalesce(max(position), 0) as position from plan_node where session_id = ?")
      .get(input.sessionId) as { position: number };

    db.prepare(
      "insert into plan_node (id, session_id, parent_id, title, why, ready_when, position) values (?, ?, ?, ?, ?, ?, ?)",
    ).run(id, input.sessionId, input.parentId ?? null, input.title.trim(), input.why.trim(), input.readyWhen.trim(), last.position + 1);

    appendEvent(db, {
      sessionId: input.sessionId,
      type: "plan_node",
      actor: "teacher",
      payload: {
        plan_node_id: id,
        title: input.title.trim(),
        why: input.why.trim(),
        ready_when: input.readyWhen.trim(),
        parent_id: input.parentId ?? null,
      },
      ...(input.now ? { now: input.now } : {}),
    });
    return getPlanNode(db, id)!;
  })();
}

export function getPlanNode(db: Db, id: string): PlanNode | null {
  return (db.prepare("select * from plan_node where id = ?").get(id) as PlanNode | undefined) ?? null;
}

export function planNodes(db: Db, sessionId: string): PlanNode[] {
  return db.prepare("select * from plan_node where session_id = ? order by position").all(sessionId) as PlanNode[];
}
