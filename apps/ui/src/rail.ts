import type { Journal } from "./api.ts";

export type PlanNodeRow = Journal["state"]["rail"]["plan"][number];

/**
 * The rail has no inner scroll — two scrollbars on one screen is a failure
 * (docs wave2-rail). Past the ceiling the list shows a head and says how many
 * more there are, in the same words the facts block uses.
 */
export const RAIL_PLAN_CEILING = 12;
export const RAIL_PLAN_SHOWN = 10;

export function trimPlan(nodes: PlanNodeRow[]): { rows: PlanNodeRow[]; more: number } {
  if (nodes.length <= RAIL_PLAN_CEILING) return { rows: nodes, more: 0 };
  return { rows: nodes.slice(0, RAIL_PLAN_SHOWN), more: nodes.length - RAIL_PLAN_SHOWN };
}
