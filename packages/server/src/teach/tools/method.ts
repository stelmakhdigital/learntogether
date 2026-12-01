// Tools of the method: the phase the lesson stands in, the goal, the plan,
// and the record of what the learner's answers actually showed.
import { MODEL_FIELD_LIMITS, PHASES } from "@lth/domain";
import { addPlanNode, MAX_PROBE_OBSERVATIONS, recordObservations, setGoal, transitionPhase, type ObservationInput } from "@lth/data";
import { optionalText, requiredChoice, requiredObjects, requiredText } from "../args.ts";
import { capField, object, STRING, withNow, type ToolSpec } from "./shared.ts";

export const methodTools: readonly ToolSpec[] = [
  {
    name: "set_phase",
    capability: "phase.write",
    purpose: "перевести урок в другую фазу; вперёд — на одну фазу с выполненным условием",
    parameters: object({ to: { type: "string", enum: [...PHASES] }, reason: STRING }, ["to", "reason"]),
    run: (db, ctx) => {
      const to = requiredChoice(ctx.args, "to", PHASES);
      const result = transitionPhase(
        db,
        withNow({ sessionId: ctx.sessionId, to, reason: requiredText(ctx.args, "reason") }, ctx.now),
      );
      return { from: result.from, phase: result.phase, capabilities: [...result.capabilities] };
    },
  },
  {
    name: "goal_set",
    capability: "plan.write",
    purpose: "записать цель урока и то, по чему видно, что он достигнут",
    parameters: object({ aim: STRING, readyWhen: STRING }, ["aim", "readyWhen"]),
    run: (db, ctx) => {
      const goal = setGoal(
        db,
        withNow({
          sessionId: ctx.sessionId,
          aim: capField(requiredText(ctx.args, "aim"), MODEL_FIELD_LIMITS.aim),
          readyWhen: capField(requiredText(ctx.args, "readyWhen"), MODEL_FIELD_LIMITS.readyWhen),
        }, ctx.now),
      );
      return { goal_id: goal.id, aim: goal.aim, ready_when: goal.ready_when };
    },
  },
  {
    name: "plan_add",
    capability: "plan.write",
    purpose: "добавить узел плана; «зачем» и «готово когда» обязательны",
    parameters: object({ title: STRING, why: STRING, readyWhen: STRING, parentId: STRING }, ["title", "why", "readyWhen"]),
    run: (db, ctx) => {
      const parentId = optionalText(ctx.args, "parentId");
      const node = addPlanNode(
        db,
        withNow({
          sessionId: ctx.sessionId,
          title: capField(requiredText(ctx.args, "title"), MODEL_FIELD_LIMITS.title),
          why: capField(requiredText(ctx.args, "why"), MODEL_FIELD_LIMITS.why),
          readyWhen: capField(requiredText(ctx.args, "readyWhen"), MODEL_FIELD_LIMITS.readyWhen),
          ...(parentId !== undefined ? { parentId } : {}),
        }, ctx.now),
      );
      return { plan_node_id: node.id, position: node.position };
    },
  },
  {
    name: "probe_record",
    capability: "probe.write",
    purpose:
      "записать замер: что увидела в ответах ученика. relation: holds (держит), partial (держит с подсказки), " +
      "absent (нет), confused (держит неверное — с этим работают иначе, чем с пустотой)",
    parameters: object(
      {
        observations: {
          type: "array",
          maxItems: MAX_PROBE_OBSERVATIONS,
          items: object({ sign: STRING, relation: { type: "string", enum: ["holds", "partial", "absent", "confused"] }, note: STRING }, ["sign", "relation"]),
        },
      },
      ["observations"],
    ),
    run: (db, ctx) => {
      const rows = requiredObjects(ctx.args, "observations").map((row): ObservationInput => {
        const note = optionalText(row, "note");
        return {
          sign: capField(requiredText(row, "sign"), MODEL_FIELD_LIMITS.sign),
          relation: requiredChoice(row, "relation", ["holds", "partial", "absent", "confused"] as const),
          ...(note === undefined ? {} : { note: capField(note, MODEL_FIELD_LIMITS.note) }),
        };
      });
      const written = recordObservations(db, withNow({ sessionId: ctx.sessionId, observations: rows }, ctx.now));
      return { recorded: written.length, relations: written.map((row) => row.relation) };
    },
  },
];
