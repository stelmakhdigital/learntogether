import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { fixedClock } from "@lth/domain";
import {
  addPlanNode,
  createSession,
  currentGoal,
  getGoal,
  getPlanNode,
  listEvents,
  migrate,
  openDb,
  planNodes,
  RefusedError,
  setGoal,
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

test("M-07 a goal keeps its criterion", () => {
  const { db, sessionId } = lesson();
  const at = fixedClock("2026-03-01T09:00:00Z");
  const goal = setGoal(db, { sessionId, aim: "  разобраться в энтропии  ", readyWhen: "  сформулирует сам  ", now: at });

  assert.equal(goal.aim, "разобраться в энтропии");
  assert.equal(goal.ready_when, "сформулирует сам");
  assert.deepEqual(getGoal(db, goal.id), goal);
  assert.equal(currentGoal(db, sessionId)?.id, goal.id);

  const later = setGoal(db, { sessionId, aim: "энтропия в жизни", readyWhen: "приведёт два примера", now: fixedClock("2026-03-01T09:05:00Z") });
  assert.equal(currentGoal(db, sessionId)?.id, later.id, "цель можно переопределить, держится последняя");
  assert.deepEqual(
    listEvents(db, sessionId).map((row) => row.type),
    ["goal", "goal"],
  );
});

test("M-07 a goal without a criterion is not a goal", () => {
  const { db, sessionId } = lesson();
  assert.equal(code(() => setGoal(db, { sessionId, aim: "энтропия", readyWhen: "  " })), "goal_needs_ready_when");
  assert.equal(code(() => setGoal(db, { sessionId, aim: "", readyWhen: "сформулирует" })), "goal_aim_missing");
  assert.equal(currentGoal(db, sessionId), null);
});

test("M-07 a plan node keeps its purpose and its place", () => {
  const { db, sessionId } = lesson();
  const root = addPlanNode(db, { sessionId, title: "что считается беспорядком", why: "иначе «хаос» звучит как оценка", readyWhen: "назовёт пример" });
  const child = addPlanNode(db, { sessionId, title: "формула", why: "чтобы считать, а не угадывать", readyWhen: "посчитает", parentId: root.id });

  assert.equal(root.parent_id, null);
  assert.equal(root.position, 1);
  assert.deepEqual(getPlanNode(db, child.id), child);
  assert.equal(child.parent_id, root.id);
  assert.equal(child.position, 2);

  addPlanNode(db, { sessionId, title: "границы", why: "зачем", readyWhen: "как" });
  assert.deepEqual(
    planNodes(db, sessionId).map((node) => [node.position, node.title]),
    [
      [1, "что считается беспорядком"],
      [2, "формула"],
      [3, "границы"],
    ],
  );
});

test("M-07 a node without «зачем» is a table of contents", () => {
  const { db, sessionId } = lesson();
  assert.equal(code(() => addPlanNode(db, { sessionId, title: "  ", why: "зачем", readyWhen: "как" })), "plan_title_missing");
  assert.equal(code(() => addPlanNode(db, { sessionId, title: "узел", why: "   ", readyWhen: "как" })), "plan_needs_purpose");
  assert.equal(code(() => addPlanNode(db, { sessionId, title: "узел", why: "зачем", readyWhen: "" })), "plan_needs_ready_when");
  assert.deepEqual(planNodes(db, sessionId), []);
});

test("M-07 a node hangs off a node of the same lesson", () => {
  const { db, sessionId } = lesson();
  const other = lesson();
  const foreign = addPlanNode(other.db, { sessionId: other.sessionId, title: "чужой", why: "зачем", readyWhen: "как" });

  assert.equal(code(() => addPlanNode(db, { sessionId, title: "узел", why: "зачем", readyWhen: "как", parentId: foreign.id })), "plan_parent_missing");
  assert.equal(code(() => addPlanNode(db, { sessionId, title: "узел", why: "зачем", readyWhen: "как", parentId: "pln_нет" })), "plan_parent_missing");
});

test("the plan of another lesson stays invisible", () => {
  const { db, sessionId } = lesson();
  const other = lesson();
  addPlanNode(db, { sessionId, title: "свой", why: "зачем", readyWhen: "как" });
  assert.deepEqual(planNodes(other.db, other.sessionId), []);
  assert.equal(currentGoal(other.db, other.sessionId), null);
});
