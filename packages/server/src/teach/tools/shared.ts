// Shared shape of the tool book: what a tool is, the schema shorthand every
// definition uses, and the two step lookups several tools need.
import type { Capability, Clock } from "@lth/domain";
import { currentStep, getStep, RefusedError, steps, type Db, type Step } from "@lth/data";
import { optionalText, type Args } from "../args.ts";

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

export const STRING = { type: "string" } as const;

export function object(properties: Record<string, unknown>, required: readonly string[] = []): Record<string, unknown> {
  return { type: "object", properties, required, additionalProperties: false };
}

/**
 * Attaches the turn's clock to a domain input once, instead of a conditional
 * spread at every call site. `now: undefined` means the wall clock to the
 * domain layer — the same thing omitting the key always meant.
 */
export function withNow<T extends object>(input: T, now?: Clock): T & { now?: Clock } {
  // exactOptionalPropertyTypes: passing `now: undefined` is not the same as
  // the key being absent, so the key is only added when there is a clock.
  return now ? { ...input, now } : input;
}

/** How many nodes one reading of the graph returns. Fixed here, tested below. */
export const GRAPH_LOOKUP_LIMIT = 200;

/**
 * Length ceilings for the text a model writes into the base. Without them a
 * verbose model inflated the fact block past any transcript trimming (Sentry
 * probe: 10 188 characters in one lesson's facts), and the turn budget again
 * decided everything. A cut field keeps the head and says «…».
 */
export function capField(text: string, cap: number): string {
  return text.length <= cap ? text : `${text.slice(0, cap)}…`;
}

/** The newest accepted step: what a claim is usually born from. */
export function lastAcceptedStep(db: Db, sessionId: string): Step | null {
  return steps(db, sessionId).filter((step) => step.status === "accepted").at(-1) ?? null;
}

/** The step a call refers to: the named one, or the lesson's current open step. */
export function stepOrCurrent(db: Db, sessionId: string, args: Args): Step {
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
