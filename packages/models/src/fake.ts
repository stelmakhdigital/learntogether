import { EmptyReplyError, type ChatRequest, type Reply, type ScriptedReply, type Transport } from "./transport.ts";

export type Scripted = Transport & { readonly asked: readonly ChatRequest[] };

/** A scripted endpoint: the lesson loop must be testable without a model.
 * Running out of script is an error, not a hang. */
export function scriptedTransport(replies: (string | ScriptedReply)[], label = "подставная модель"): Scripted {
  const queue = [...replies];
  const asked: ChatRequest[] = [];
  return {
    label,
    get asked() {
      return asked;
    },
    describe: () => ({ endpoint: "script", model: label, keyPresent: false }),
    chat(request: ChatRequest): Promise<Reply> {
      asked.push(request);
      const next = queue.shift();
      if (next === undefined)
        return Promise.reject(new Error(`модель ${label} отвечала ${asked.length - 1} раз(а), запросов больше`));
      if (typeof next === "string") {
        if (next === "") return Promise.reject(new EmptyReplyError(`${label}: пустой ответ по сценарию`));
        return Promise.resolve({ text: next, toolCalls: [], usage: null, stop: "stop", model: label });
      }
      return Promise.resolve({ text: "", toolCalls: [], usage: null, stop: "stop", model: label, ...next });
    },
  };
}
