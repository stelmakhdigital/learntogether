// The registry and the one door through which every tool call passes:
// capability checked here (not only in the list handed to the model), the
// call journalled either way, a refusal turned into a code + hint.
import { newId, PHASE_CAPABILITIES, PHASES, type Capability, type Clock } from "@lth/domain";
import { hasCapability, RefusedError, type Db } from "@lth/data";
import type { ToolSpec as ToolSchema } from "@lth/models";
import type { Args } from "../args.ts";
import { graphTools } from "./graph.ts";
import { lessonTools } from "./lesson.ts";
import { methodTools } from "./method.ts";
import type { ToolOutcome, ToolSpec } from "./shared.ts";

export const TOOLS: readonly ToolSpec[] = [...methodTools, ...lessonTools, ...graphTools];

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
