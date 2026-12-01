import {
  EmptyReplyError,
  ModelTimeoutError,
  type ChatRequest,
  type Message,
  type Reply,
  type Stop,
  type Transport,
  type Usage,
} from "./transport.ts";

export type EndpointConfig = {
  /** Base address without a trailing slash, e.g. http://127.0.0.1:8000/v1 */
  baseUrl: string;
  model: string;
  apiKey?: string;
  /** Default request timeout; per-request timeoutMs wins. */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
};

/**
 * OpenAI-compatible /chat/completions. The reply keeps everything the app is
 * allowed to claim: text, tool calls, usage as the endpoint reported it, and
 * the stop reason — a cut-off answer must not look like a finished one.
 */
export function openaiCompatible(config: EndpointConfig): Transport {
  const key = config.apiKey?.trim() ?? "";
  return {
    label: `${config.model} @ ${config.baseUrl}`,
    describe: () => ({ endpoint: config.baseUrl, model: config.model, keyPresent: key !== "" }),
    async chat(request: ChatRequest): Promise<Reply> {
      const timeoutMs = request.timeoutMs ?? config.timeoutMs ?? 120_000;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new ModelTimeoutError(`модель молчит дольше ${timeoutMs} мс`)), timeoutMs);
      const onAbort = (): void => controller.abort(request.signal?.reason);
      request.signal?.addEventListener("abort", onAbort);
      try {
        const response = await (config.fetchImpl ?? fetch)(`${config.baseUrl}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", ...(key === "" ? {} : { authorization: `Bearer ${key}` }) },
          body: JSON.stringify({
            model: config.model,
            messages: request.messages.map(toWire),
            ...(request.tools && request.tools.length > 0 ? { tools: request.tools } : {}),
            // vLLM switches Qwen reasoning with a template kwarg. Levels beyond
            // on/off are not wired into budgets yet — thinking any-but-off means on.
            ...(request.thinking === undefined
              ? {}
              : { chat_template_kwargs: { enable_thinking: request.thinking !== "off" } }),
            // no stream_options: in a non-stream reply usage rides along, and
            // vLLM rejects the option unless stream=true.
          }),
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`эндпоинт ответил ${response.status}: ${(await response.text()).slice(0, 200)}`);
        }
        const body = (await response.json()) as WireResponse;
        const choice = body.choices?.[0];
        const message = choice?.message;
        const toolCalls = (message?.tool_calls ?? []).map((call) => ({
          id: call.id,
          name: call.function.name,
          args: parseArgs(call.function.arguments),
        }));
        const text = message?.content ?? "";
        const reasoning = message?.reasoning_content ?? "";
        if (text === "" && reasoning === "" && toolCalls.length === 0) {
          throw new EmptyReplyError(`модель ${config.model} не вернула ни текста, ни вызова`);
        }
        return {
          text,
          ...(reasoning === "" ? {} : { reasoning }),
          toolCalls,
          usage: toUsage(body.usage),
          stop: toStop(choice?.finish_reason),
          model: body.model ?? config.model,
        };
      } catch (error) {
        if (request.signal?.aborted === true) {
          return { text: "", toolCalls: [], usage: null, stop: "aborted", model: null };
        }
        if (controller.signal.aborted) throw new ModelTimeoutError(`модель молчит дольше ${timeoutMs} мс`);
        throw error;
      } finally {
        clearTimeout(timer);
        request.signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}

type WireResponse = {
  model?: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  choices?: { message?: { content?: string; reasoning_content?: string; tool_calls?: { id: string; function: { name: string; arguments: string } }[] }; finish_reason?: string }[];
};

function toWire(message: Message): { role: string; content: string; tool_calls?: unknown } {
  return {
    role: message.role,
    content: message.content,
    ...(message.toolCalls && message.toolCalls.length > 0
      ? {
          tool_calls: message.toolCalls.map((call) => ({
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) },
          })),
        }
      : {}),
  };
}

function parseArgs(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return { _raw: raw };
  }
}

function toUsage(usage: WireResponse["usage"]): Usage | null {
  if (typeof usage?.prompt_tokens !== "number" || typeof usage?.completion_tokens !== "number") return null;
  return { input: usage.prompt_tokens, output: usage.completion_tokens };
}

function toStop(reason: string | undefined): Stop {
  if (reason === "stop") return "stop";
  if (reason === "length") return "length";
  return "unknown";
}
