import { appendEvent, type Db } from "@lth/data";
import { limitHit, tokenRate, TURN_LIMITS, type Clock, type TurnState } from "@lth/domain";
import type { Message, Transport, Usage } from "@lth/models";
import { EmptyReplyError } from "@lth/models";
import { executeTool, toolSchemas } from "./tools.ts";
import { rateOf, setRate } from "./rates.ts";

export type TurnOutcome = {
  /** The teacher's last spoken line, empty if it only worked. */
  text: string;
  calls: { name: string; ok: boolean; code: string | null }[];
  /** Summed from what the endpoint reported. Null when it reported nothing. */
  usage: Usage | null;
  /** "stopped": the turn was cut short (a stop pressed); the events say what was recorded. */
  stopped: "model_finished" | "limit" | "stopped";
  limit: "tool_calls" | "context" | null;
  /** Unreadable stream lines the turn stepped over — visible, never swallowed. */
  noise: number;
};

/** What a watching client sees while the turn runs: text as it grows, tools as they land. */
export type TurnEvent =
  | { kind: "delta"; text: string }
  | { kind: "tool"; name: string; ok: boolean; code: string | null };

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
 *
 * With an `onEvent` callback (and a streaming transport) the text is handed
 * over in deltas as it arrives. An abort cuts the turn short on purpose: the
 * words already streamed are recorded as the teacher's line, and a
 * `turn_stopped` event says the turn was cut — the lesson events decide what
 * was written, and the teacher reads that event on the next turn (docs/tool-contracts).
 */
export async function runTurn(
  db: Db,
  input: {
    sessionId: string;
    transport: Transport;
    messages: Message[];
    now?: Clock;
    signal?: AbortSignal;
    onEvent?: (event: TurnEvent) => void;
  },
): Promise<TurnOutcome> {
  const messages: Message[] = [...input.messages];
  const calls: TurnOutcome["calls"] = [];
  const clock = input.now;
  const signal = input.signal;
  // A signal flips asynchronously; TS would otherwise narrow it to "never aborted".
  const aborted = (): boolean => signal?.aborted === true;
  let usage: Usage | null = null;
  let text = "";
  let noise = 0;
  // A clean answer with neither text nor call is the normal shrug of a
  // reasoning-channel endpoint: ask once more in the same turn, not twice.
  let emptyRetried = false;

  const stoppedOutcome = (partial: string): TurnOutcome => {
    // Only deltas that were not recorded yet arrive as `partial`; a completed
    // reply was already written in its own line. text_len says what the turn
    // actually left on the transcript, never zero over a written sentence.
    if (partial !== "") {
      appendEvent(db, {
        sessionId: input.sessionId,
        type: "teacher_text",
        actor: "teacher",
        payload: { text: partial },
        ...(clock ? { now: clock } : {}),
      });
    }
    const recorded = partial === "" ? text : partial;
    appendEvent(db, {
      sessionId: input.sessionId,
      type: "turn_stopped",
      actor: "server",
      payload: { reason: "stopped", text_len: recorded.length },
      ...(clock ? { now: clock } : {}),
    });
    return { text: recorded, calls, usage, stopped: "stopped", limit: null, noise };
  };

  for (;;) {
    if (aborted()) return stoppedOutcome("");
    const tools = toolSchemas(db, input.sessionId);
    const sentChars = JSON.stringify(messages).length + JSON.stringify(tools).length;
    // Pre-emptive context limit (item 15): a multi-call turn grows with every
    // tool tail, and the endpoint's usage reports the overshoot only after it
    // happened. The estimate of the NEXT request cuts the turn before sending
    // it; every tool answer is already in the transcript, so it stays whole.
    if (calls.length > 0) {
      const estTokens = Math.floor(sentChars / rateOf(input.sessionId));
      if (estTokens > TURN_LIMITS.contextTokens) {
        appendEvent(db, {
          sessionId: input.sessionId,
          type: "limit_hit",
          actor: "server",
          payload: { limit: "context", tool_calls: calls.length, context_tokens: estTokens },
          ...(clock ? { now: clock } : {}),
        });
        return { text, calls, usage, stopped: "limit", limit: "context", noise };
      }
    }
    let partial = "";
    const onDelta = (piece: string): void => {
      partial += piece;
      input.onEvent?.({ kind: "delta", text: piece });
    };
    let reply;
    try {
      reply =
        input.onEvent !== undefined && input.transport.chatStream !== undefined
          ? await input.transport.chatStream({ messages, tools, ...(signal ? { signal } : {}) }, onDelta)
          : await input.transport.chat({ messages, tools, ...(signal ? { signal } : {}) });
    } catch (error) {
      if (aborted()) return stoppedOutcome(partial);
      if (error instanceof EmptyReplyError && !emptyRetried) {
        emptyRetried = true;
        continue;
      }
      throw error;
    }
    usage = addUsage(usage, reply.usage);
    noise += reply.noise ?? 0;
    if (reply.usage !== null) {
      // The course is measured from this very call: what we sent, what the
      // endpoint counted. It steers the next trim, not this one.
      setRate(input.sessionId, tokenRate(sentChars, reply.usage.input));
    }

    if (reply.text !== "") {
      text = reply.text;
      // The JSON path speaks in one whole delta: every watcher gets the same shape.
      if (partial === "") input.onEvent?.({ kind: "delta", text: reply.text });
      appendEvent(db, {
        sessionId: input.sessionId,
        type: "teacher_text",
        actor: "teacher",
        payload: { text: reply.text },
        ...(clock ? { now: clock } : {}),
      });
    }

    if (reply.toolCalls.length === 0) {
      return { text, calls, usage, stopped: "model_finished", limit: null, noise };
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
        return { text, calls, usage, stopped: "limit", limit, noise };
      }

      const call = reply.toolCalls[index]!;
      // «Стоп» means stop: a call the model finished naming is not executed
      // after the learner stopped the turn. It gets an answer of its own, the
      // way a limit does, so the transcript stays well-formed (docs/tool-contracts).
      if (aborted()) {
        for (const pending of reply.toolCalls.slice(index)) {
          messages.push({
            role: "tool",
            toolCallId: pending.id,
            content: JSON.stringify({ ok: false, code: "turn_stopped", hint: "ход остановлен; вызов не исполнен, повтори его следующим ходом, если он ещё нужен" }),
          });
        }
        // The reply that carried these calls was already recorded as a line; here
        // nothing new was heard, so stoppedOutcome records the stop over it.
        return stoppedOutcome("");
      }

      const outcome = executeTool(db, {
        sessionId: input.sessionId,
        name: call.name,
        args: call.args,
        ...(clock ? { now: clock } : {}),
      });
      calls.push({ name: call.name, ok: outcome.ok, code: outcome.ok ? null : outcome.code });
      input.onEvent?.({ kind: "tool", name: call.name, ok: outcome.ok, code: outcome.ok ? null : outcome.code });
      messages.push({ role: "tool", toolCallId: call.id, content: JSON.stringify(outcome) });
    }
  }
}
