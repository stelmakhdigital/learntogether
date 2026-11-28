import { appendEvent, type Db } from "@lth/data";
import { limitHit, type Clock, type TurnState } from "@lth/domain";
import type { Message, Transport, Usage } from "@lth/models";
import { executeTool, toolSchemas } from "./tools.ts";

export type TurnOutcome = {
  /** The teacher's last spoken line, empty if it only worked. */
  text: string;
  calls: { name: string; ok: boolean; code: string | null }[];
  /** Summed from what the endpoint reported. Null when it reported nothing. */
  usage: Usage | null;
  stopped: "model_finished" | "limit";
  limit: "tool_calls" | "context" | null;
};

function addUsage(held: Usage | null, next: Usage | null): Usage | null {
  if (held === null && next === null) return null;
  const a = held ?? { input: 0, output: 0, cacheRead: 0 };
  const b = next ?? { input: 0, output: 0, cacheRead: 0 };
  return { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead };
}

/**
 * One turn of the teacher: ask, run what it asked to run, answer back, ask
 * again. The model decides what to say and call; every call passes the
 * registry's capability and rule checks, and a resource limit is a recorded
 * event with a name — never a silent cut, and never a truncated context.
 */
export async function runTurn(
  db: Db,
  input: { sessionId: string; transport: Transport; messages: Message[]; now?: Clock },
): Promise<TurnOutcome> {
  const messages: Message[] = [...input.messages];
  const calls: TurnOutcome["calls"] = [];
  const clock = input.now;
  let usage: Usage | null = null;
  let text = "";

  for (;;) {
    const reply = await input.transport.chat({
      messages,
      tools: toolSchemas(db, input.sessionId),
    });
    usage = addUsage(usage, reply.usage);

    if (reply.text !== "") {
      text = reply.text;
      appendEvent(db, {
        sessionId: input.sessionId,
        type: "teacher_text",
        actor: "teacher",
        payload: { text: reply.text },
        ...(clock ? { now: clock } : {}),
      });
    }

    if (reply.toolCalls.length === 0) {
      return { text, calls, usage, stopped: "model_finished", limit: null };
    }

    messages.push({ role: "assistant", content: reply.text, toolCalls: reply.toolCalls });
    const inputTokens = reply.usage?.input ?? null;

    for (let index = 0; index < reply.toolCalls.length; index += 1) {
      const state: TurnState = { toolCalls: calls.length + 1, contextTokens: inputTokens };
      const limit = limitHit(state);
      if (limit !== null) {
        // Every call the model made still gets an answer, or the transcript is
        // malformed for the next request and the endpoint blames our messages.
        for (const call of reply.toolCalls.slice(index)) {
          messages.push({
            role: "tool",
            toolCallId: call.id,
            content: JSON.stringify({ ok: false, code: "limit_hit", hint: "ход остановлен по пределу; продолжи новым ходом" }),
          });
        }
        appendEvent(db, {
          sessionId: input.sessionId,
          type: "limit_hit",
          actor: "server",
          payload: { limit, tool_calls: calls.length, context_tokens: inputTokens },
          ...(clock ? { now: clock } : {}),
        });
        return { text, calls, usage, stopped: "limit", limit };
      }

      const call = reply.toolCalls[index]!;
      const outcome = executeTool(db, {
        sessionId: input.sessionId,
        name: call.name,
        args: call.args,
        ...(clock ? { now: clock } : {}),
      });
      calls.push({ name: call.name, ok: outcome.ok, code: outcome.ok ? null : outcome.code });
      messages.push({ role: "tool", toolCallId: call.id, content: JSON.stringify(outcome) });
    }
  }
}
