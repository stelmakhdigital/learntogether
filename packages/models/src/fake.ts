import type { ChatRequest, Reply, Transport } from "./transport.ts";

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
