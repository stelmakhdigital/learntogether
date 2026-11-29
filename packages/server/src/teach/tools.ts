import type { ToolSpec as ToolSchema } from "@lth/models";
import {
  newId,
  PHASE_CAPABILITIES,
  PHASES,
  type Capability,
  type Clock,
} from "@lth/domain";
import {
  acceptStep,
  addPlanNode,
  currentStep,
  getStep,
  hasCapability,
  heldClaims,
  openCheck,
  openContradiction,
  openStep,
  recordClaim,
  recordObservations,
  RefusedError,
  resolveContradiction,
  setGoal,
  steps,
  transitionPhase,
  type ClaimView,
  type Db,
  type ObservationInput,
} from "@lth/data";
import {
  optionalFlag,
  optionalList,
  optionalText,
  requiredChoice,
  requiredIndex,
  requiredList,
  requiredObjects,
  requiredText,
  type Args,
} from "./args.ts";

export type ToolEffect = Record<string, unknown>;

export type ToolOutcome =
  | { ok: true; tool: string; effect: ToolEffect }
  | { ok: false; tool: string; code: string; hint: string };

export type ToolSpec = {
  name: string;
  capability: Capability;
  /** What the model is told the tool does. */
  purpose: string;
  /** JSON Schema of the arguments, as the endpoint expects them. */
  parameters: Record<string, unknown>;
  run: (db: Db, ctx: { sessionId: string; args: Args; now?: Clock }) => ToolEffect;
};

const STRING = { type: "string" } as const;

function object(properties: Record<string, unknown>, required: readonly string[] = []): Record<string, unknown> {
  return { type: "object", properties, required, additionalProperties: false };
}

/** How many nodes one reading of the graph returns. Fixed here, tested below. */
export const GRAPH_LOOKUP_LIMIT = 200;

/** The newest accepted step: what a claim is usually born from. */
function lastAcceptedStep(db: Db, sessionId: string) {
  return steps(db, sessionId).filter((step) => step.status === "accepted").at(-1) ?? null;
}

/** The step a call refers to: the named one, or the lesson's current open step. */
function stepOrCurrent(db: Db, sessionId: string, args: Args) {
  const given = optionalText(args, "stepId");
  if (given !== undefined) {
    const step = getStep(db, given);
    if (!step) throw new RefusedError("step_missing", `шага ${given} нет`);
    return step;
  }
  const step = currentStep(db, sessionId);
  if (!step) throw new RefusedError("no_open_step", "откройте шаг: step_open(plan_node_id)");
  return step;
}

export const TOOLS: readonly ToolSpec[] = [
  {
    name: "set_phase",
    capability: "phase.write",
    purpose: "перевести урок в другую фазу; вперёд — на одну фазу с выполненным условием",
    parameters: object({ to: { type: "string", enum: [...PHASES] }, reason: STRING }, ["to", "reason"]),
    run: (db, ctx) => {
      const to = requiredChoice(ctx.args, "to", PHASES);
      const result = transitionPhase(db, {
        sessionId: ctx.sessionId,
        to,
        reason: requiredText(ctx.args, "reason"),
        ...(ctx.now ? { now: ctx.now } : {}),
      });
      return { from: result.from, phase: result.phase, capabilities: [...result.capabilities] };
    },
  },
  {
    name: "goal_set",
    capability: "plan.write",
    purpose: "записать цель урока и то, по чему видно, что он достигнут",
    parameters: object({ aim: STRING, readyWhen: STRING }, ["aim", "readyWhen"]),
    run: (db, ctx) => {
      const goal = setGoal(db, {
        sessionId: ctx.sessionId,
        aim: requiredText(ctx.args, "aim"),
        readyWhen: requiredText(ctx.args, "readyWhen"),
        ...(ctx.now ? { now: ctx.now } : {}),
      });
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
      const node = addPlanNode(db, {
        sessionId: ctx.sessionId,
        title: requiredText(ctx.args, "title"),
        why: requiredText(ctx.args, "why"),
        readyWhen: requiredText(ctx.args, "readyWhen"),
        ...(parentId !== undefined ? { parentId } : {}),
        ...(ctx.now ? { now: ctx.now } : {}),
      });
      return { plan_node_id: node.id, position: node.position };
    },
  },
  {
    name: "step_open",
    capability: "step.write",
    purpose: "открыть шаг для узла плана этого урока",
    parameters: object({ planNodeId: STRING }, ["planNodeId"]),
    run: (db, ctx) => {
      const step = openStep(db, {
        sessionId: ctx.sessionId,
        planNodeId: requiredText(ctx.args, "planNodeId"),
        ...(ctx.now ? { now: ctx.now } : {}),
      });
      return { step_id: step.id, plan_node_id: step.plan_node_id };
    },
  },
  {
    name: "check_ask",
    capability: "check.write",
    purpose:
      "задать ученику проверку: choice со списком вариантов и правильным номером либо explain с эталоном; " +
      "эталон и правильный вариант ученику не показываются",
    parameters: object(
      {
        stepId: STRING,
        kind: { type: "string", enum: ["choice", "explain"] },
        stem: STRING,
        options: { type: "array", items: STRING },
        correct: { type: "integer", minimum: 0 },
        reference: STRING,
      },
      ["kind", "stem"],
    ),
    run: (db, ctx) => {
      const step = stepOrCurrent(db, ctx.sessionId, ctx.args);
      const kind = requiredChoice(ctx.args, "kind", ["choice", "explain"] as const);
      const stem = requiredText(ctx.args, "stem");
      const shared = {
        sessionId: ctx.sessionId,
        stepId: step.id,
        stem,
        ...(ctx.now ? { now: ctx.now } : {}),
      };

      // The key is a position in the model's own list, so it is validated
      // against that list before anything is written.
      const opened =
        kind === "choice"
          ? (() => {
              const options = requiredList(ctx.args, "options");
              const correct = requiredIndex(ctx.args, "correct", options.length);
              return openCheck(db, { ...shared, kind, options, correct });
            })()
          : openCheck(db, { ...shared, kind, reference: requiredText(ctx.args, "reference") });

      return {
        check_id: opened.check.id,
        step_id: step.id,
        kind: opened.check.kind,
        stem: opened.check.stem,
        options: opened.view.options,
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
      const accepted = acceptStep(db, {
        sessionId: ctx.sessionId,
        stepId: step.id,
        ...(ctx.now ? { now: ctx.now } : {}),
      });
      return { step_id: accepted.id, plan_node_id: accepted.plan_node_id, status: accepted.status };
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
          items: object({ sign: STRING, relation: { type: "string", enum: ["holds", "partial", "absent", "confused"] }, note: STRING }, ["sign", "relation"]),
        },
      },
      ["observations"],
    ),
    run: (db, ctx) => {
      const rows = requiredObjects(ctx.args, "observations").map((row): ObservationInput => {
        const note = optionalText(row, "note");
        return {
          sign: requiredText(row, "sign"),
          relation: requiredChoice(row, "relation", ["holds", "partial", "absent", "confused"] as const),
          ...(note === undefined ? {} : { note }),
        };
      });
      const written = recordObservations(db, {
        sessionId: ctx.sessionId,
        observations: rows,
        ...(ctx.now ? { now: ctx.now } : {}),
      });
      return { recorded: written.length, relations: written.map((row) => row.relation) };
    },
  },
  {
    name: "node_record",
    capability: "graph.write",
    purpose: "записать узел знания из принятого шага; у не-корня обязательны опоры",
    parameters: object({ text: STRING, dependsOn: { type: "array", items: STRING }, isRoot: { type: "boolean" }, originStepId: STRING }, ["text"]),
    run: (db, ctx) => {
      const given = optionalText(ctx.args, "originStepId");
      const originStepId = given ?? lastAcceptedStep(db, ctx.sessionId)?.id ?? "";
      if (originStepId === "") {
        throw new RefusedError("claim_needs_accepted_step", "примите шаг: узел знания рождается из принятого шага");
      }
      const claim = recordClaim(db, {
        sessionId: ctx.sessionId,
        text: requiredText(ctx.args, "text"),
        dependsOn: optionalList(ctx.args, "dependsOn"),
        isRoot: optionalFlag(ctx.args, "isRoot"),
        originStepId,
        ...(ctx.now ? { now: ctx.now } : {}),
      });
      return { claim_id: claim.id, text: claim.text, depends_on: claim.depends_on, is_root: claim.is_root === 1 };
    },
  },
  {
    name: "contradiction_open",
    capability: "graph.write",
    purpose: "записать противоречие между двумя узлами с основанием в ответах ученика",
    parameters: object({ claimId: STRING, againstClaimId: STRING, evidence: STRING }, ["claimId", "againstClaimId", "evidence"]),
    run: (db, ctx) => {
      const clash = openContradiction(db, {
        sessionId: ctx.sessionId,
        claimId: requiredText(ctx.args, "claimId"),
        againstClaimId: requiredText(ctx.args, "againstClaimId"),
        evidence: requiredText(ctx.args, "evidence"),
        ...(ctx.now ? { now: ctx.now } : {}),
      });
      return { contradiction_id: clash.id, claim_id: clash.claim_id, against_claim_id: clash.against_claim_id };
    },
  },
  {
    name: "contradiction_resolve",
    capability: "graph.write",
    purpose: "закрыть противоречие с исходом: kept (оставили прежний узел) или replaced (заменили)",
    parameters: object({ contradictionId: STRING, outcome: { type: "string", enum: ["kept", "replaced"] } }, ["contradictionId", "outcome"]),
    run: (db, ctx) => {
      const resolved = resolveContradiction(db, {
        id: requiredText(ctx.args, "contradictionId"),
        outcome: requiredChoice(ctx.args, "outcome", ["kept", "replaced"] as const),
        ...(ctx.now ? { now: ctx.now } : {}),
      });
      return { contradiction_id: resolved.id, outcome: resolved.outcome, resolved_at: resolved.resolved_at };
    },
  },
  {
    name: "graph_lookup",
    capability: "graph.read",
    purpose: "посмотреть, что человек уже удерживает; узлы с открытым противоречием сюда не попадают",
    parameters: object({ limit: { type: "integer", minimum: 1 } }),
    run: (db, ctx) => {
      const asked = ctx.args.limit;
      if (asked !== undefined && (typeof asked !== "number" || !Number.isInteger(asked) || asked < 1)) {
        throw new RefusedError("bad_args", "поле «limit»: нужно целое число от 1");
      }
      const limit = Math.min(typeof asked === "number" ? asked : GRAPH_LOOKUP_LIMIT, GRAPH_LOOKUP_LIMIT);
      const rows: ClaimView[] = heldClaims(db, ctx.sessionId);
      return {
        claims: rows.slice(0, limit).map((claim) => ({ id: claim.id, text: claim.text, depends_on: claim.depends_on })),
        shown: Math.min(rows.length, limit),
        total: rows.length,
        cap: GRAPH_LOOKUP_LIMIT,
      };
    },
  },
];

export function toolByName(name: string): ToolSpec | undefined {
  return TOOLS.find((tool) => tool.name === name);
}

/** The tools this lesson may be offered right now, by the capabilities it holds. */
export function availableTools(db: Db, sessionId: string): string[] {
  return TOOLS.filter((tool) => hasCapability(db, sessionId, tool.capability)).map((tool) => tool.name);
}

/** The same list in the shape an endpoint wants: name, description, argument schema. */
export function toolSchemas(db: Db, sessionId: string): ToolSchema[] {
  const offered = new Set(availableTools(db, sessionId));
  return TOOLS.filter((tool) => offered.has(tool.name)).map((tool) => ({
    name: tool.name,
    description: tool.purpose,
    parameters: tool.parameters,
  }));
}

export type ToolJournalRow = { id: string; name: string; args: unknown; denial: string | null; created_at: string };

/** The service work a person can inspect: what was called, with what, and what stopped it. */
export function toolJournal(db: Db, sessionId: string, limit = 50): ToolJournalRow[] {
  const rows = db
    .prepare("select id, name, args, denial, created_at from tool_call where session_id = ? order by rowid desc limit ?")
    .all(sessionId, limit) as { id: string; name: string; args: string; denial: string | null; created_at: string }[];
  return rows.map((row) => ({ ...row, args: JSON.parse(row.args) as unknown }));
}

/** How many calls a lesson made, counted in the base rather than fetched (N6). */
export function toolJournalCount(db: Db, sessionId: string): number {
  return (db.prepare("select count(*) as n from tool_call where session_id = ?").get(sessionId) as { n: number }).n;
}

/**
 * Runs one tool call. Capability is checked here and not only in the list
 * handed to the model, so a made-up call cannot walk around the phase rules.
 * A refusal is a result with a code; a program bug is still an exception.
 */
export function executeTool(
  db: Db,
  input: { sessionId: string; name: string; args?: unknown; now?: Clock },
): ToolOutcome {
  const args: Args = typeof input.args === "object" && input.args !== null ? (input.args as Args) : {};
  const tool = toolByName(input.name);

  const journal = (denial: string | null) => {
    const at = (input.now ?? (() => new Date()))().toISOString();
    db.prepare("insert into tool_call (id, session_id, name, args, denial, created_at) values (?, ?, ?, ?, ?, ?)").run(
      newId("tcl"),
      input.sessionId,
      input.name,
      JSON.stringify(args),
      denial,
      at,
    );
  };

  if (!tool) {
    journal("unknown_tool");
    return { ok: false, tool: input.name, code: "unknown_tool", hint: `инструмента «${input.name}» нет` };
  }

  if (!hasCapability(db, input.sessionId, tool.capability)) {
    const phases = PHASES.filter((phase) => (PHASE_CAPABILITIES[phase] as readonly Capability[]).includes(tool.capability));
    journal("no_capability");
    return {
      ok: false,
      tool: tool.name,
      code: "no_capability",
      hint: `нужна возможность «${tool.capability}» — она есть в фазах ${phases.join(", ")}`,
    };
  }

  try {
    const effect = tool.run(db, { sessionId: input.sessionId, args, ...(input.now ? { now: input.now } : {}) });
    journal(null);
    return { ok: true, tool: tool.name, effect };
  } catch (error) {
    if (error instanceof RefusedError) {
      journal(error.code);
      return { ok: false, tool: tool.name, code: error.code, hint: error.message };
    }
    throw error;
  }
}
