import { EmptyReplyError } from "./errors.ts";
import type { ChatRequest, Reply, ToolCall, Transport, Usage } from "./transport.ts";

export type Scripted = Transport & { readonly asked: readonly ChatRequest[] };

/**
 * A model that answers from a script, so the lesson loop is testable offline.
 * Running out of scripted answers is an error, not a hang: a test that waits
 * for a reply nobody wrote looks exactly like a bug in the loop.
 */
export function scriptedTransport(replies: (string | Partial<Reply>)[], label = "подставная модель"): Scripted {
  const queue = [...replies];
  const asked: ChatRequest[] = [];

  return {
    label,
    get asked() {
      return asked;
    },
    async chat(request: ChatRequest): Promise<Reply> {
      asked.push(request);
      const next = queue.shift();
      if (next === undefined) {
        throw new Error(`подставная модель отвечала ${asked.length - 1} раз(а), запросов больше: добавь ещё ответ в сценарий`);
      }
      return typeof next === "string"
        ? { text: next, toolCalls: [], usage: null, stop: "stop", model: label }
        : { text: "", toolCalls: [], usage: null, stop: null, model: null, ...next };
    },
  };
}

export type ScriptedStream = {
  /** Text pieces handed over one by one, as an endpoint would deliver them. */
  deltas: string[];
  toolCalls?: ToolCall[];
  usage?: Usage | null;
  /** Words of a mid-stream breakdown: the answer dies after the deltas, like a dropped connection. */
  fail?: string;
};

/**
 * A streaming stand-in model: deltas land one at a time (abort can arrive
 * between them), then the reply is assembled or the stream breaks on script.
 */
export function scriptedStream(steps: ScriptedStream[], label = "подставная стрим-модель"): Scripted {
  const queue = [...steps];
  const asked: ChatRequest[] = [];

  async function chatStream(request: ChatRequest, onDelta: (text: string) => void): Promise<Reply> {
    asked.push(request);
    const step = queue.shift();
    if (step === undefined) {
      throw new Error(`подставная модель отвечала ${asked.length - 1} раз(а), запросов больше: добавь ещё шаг в сценарий`);
    }
    for (const delta of step.deltas) {
      if (request.signal?.aborted === true) throw new Error(`запрос остановлен по команде: ${label}`);
      // Yield one macrotask per delta: an abort raised from the outside lands
      // between deltas, the way it does against a live endpoint.
      await new Promise((resolve) => setTimeout(resolve, 0));
      onDelta(delta);
    }
    if (step.fail !== undefined) throw new Error(step.fail);
    const text = step.deltas.join("");
    const toolCalls = step.toolCalls ?? [];
    if (text === "" && toolCalls.length === 0) throw new EmptyReplyError(`модель ${label} не вернула ни текста, ни вызова`);
    return { text, toolCalls, usage: step.usage ?? null, stop: "stop", model: label };
  }

  return {
    label,
    get asked() {
      return asked;
    },
    chat: (request) => chatStream(request, () => undefined),
    chatStream,
  };
}
