// Tools of the lesson floor: open a step, put a check in front of the
// learner, accept the step once the check has passed.
import { acceptStep, MAX_CHOICE_OPTIONS, openCheck, openStep } from "@lth/data";
import { MODEL_FIELD_LIMITS } from "@lth/domain";
import { requiredChoice, requiredIndex, requiredList, requiredText, optionalText } from "../args.ts";
import { capField, object, stepOrCurrent, STRING, withNow, type ToolSpec } from "./shared.ts";

export const lessonTools: readonly ToolSpec[] = [
  {
    name: "step_open",
    capability: "step.write",
    purpose: "открыть шаг для узла плана этого урока",
    parameters: object({ planNodeId: STRING }, ["planNodeId"]),
    run: (db, ctx) => {
      const step = openStep(
        db,
        withNow({ sessionId: ctx.sessionId, planNodeId: requiredText(ctx.args, "planNodeId") }, ctx.now),
      );
      return { step_id: step.id, plan_node_id: step.plan_node_id };
    },
  },
  {
    name: "check_ask",
    capability: "check.write",
    purpose:
      "задать ученику проверку: choice со списком вариантов и правильным номером либо explain с эталоном; " +
      "эталон и правильный вариант ученику не показываются; " +
      "claimId — узел, про который проверка (id из очереди повторения): вердикт пересчитает его срок, " +
      "вопрос не может повторять текст узла",
    parameters: object(
      {
        stepId: STRING,
        kind: { type: "string", enum: ["choice", "explain"] },
        stem: STRING,
        // 2..8, refused not trimmed: the key is a position in this very list.
        options: { type: "array", items: STRING, minItems: 2, maxItems: MAX_CHOICE_OPTIONS },
        correct: { type: "integer", minimum: 0 },
        reference: STRING,
        claimId: STRING,
      },
      ["kind", "stem"],
    ),
    run: (db, ctx) => {
      const step = stepOrCurrent(db, ctx.sessionId, ctx.args);
      const kind = requiredChoice(ctx.args, "kind", ["choice", "explain"] as const);
      // Model-written text hits the base under length ceilings (MODEL_FIELD_LIMITS).
      const stem = capField(requiredText(ctx.args, "stem"), MODEL_FIELD_LIMITS.stem);
      const shared = withNow({ sessionId: ctx.sessionId, stepId: step.id, stem }, ctx.now);
      const claimId = optionalText(ctx.args, "claimId");

      // The key is a position in the model's own list, so it is validated
      // against that list before anything is written.
      const opened =
        kind === "choice"
          ? (() => {
              const options = requiredList(ctx.args, "options").map((one) => capField(one, MODEL_FIELD_LIMITS.option));
              const correct = requiredIndex(ctx.args, "correct", options.length);
              return openCheck(db, { ...shared, kind, options, correct, ...(claimId === undefined ? {} : { claimId }) });
            })()
          : openCheck(db, {
              ...shared,
              kind,
              reference: capField(requiredText(ctx.args, "reference"), MODEL_FIELD_LIMITS.reference),
              ...(claimId === undefined ? {} : { claimId }),
            });

      return {
        check_id: opened.check.id,
        step_id: step.id,
        kind: opened.check.kind,
        stem: opened.check.stem,
        options: opened.view.options,
        ...(opened.check.claim_id === null ? {} : { claim_id: opened.check.claim_id }),
      };
    },
  },
  {
    name: "step_accept",
    capability: "step.accept",
    purpose: "принять шаг; сервер примет только тот, у которого проверка кончилась вердиктом passed",
    parameters: object({ stepId: STRING }),
    run: (db, ctx) => {
      const step = stepOrCurrent(db, ctx.sessionId, ctx.args);
      const accepted = acceptStep(db, withNow({ sessionId: ctx.sessionId, stepId: step.id }, ctx.now));
      return {
        step_id: accepted.id,
        plan_node_id: accepted.plan_node_id,
        status: accepted.status,
        // The call belongs here, not in the system block: the node is born in
        // this moment or, measured, never (item 46).
        hint: "запиши узел: node_record(text — что держит ученик, dependsOn — узлы-опоры)",
      };
    },
  },
];
