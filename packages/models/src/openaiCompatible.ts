import { describeModel, type ModelConfig } from "./config.ts";
import type { ChatRequest, Reply, Transport, Usage } from "./transport.ts";

/** Short, whitespace-collapsed excerpt of an endpoint's answer for an error line. */
function snippet(text: string, limit = 300): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}

function usageFrom(value: unknown): Usage | null {
  if (typeof value !== "object" || value === null) return null;
  const row = value as Record<string, unknown>;
  const input = row.prompt_tokens;
  const output = row.completion_tokens;
  if (typeof input !== "number" || typeof output !== "number") return null;
  const details = row.prompt_tokens_details;
  const cacheRead =
    typeof details === "object" && details !== null && typeof (details as Record<string, unknown>).cached_tokens === "number"
      ? ((details as Record<string, unknown>).cached_tokens as number)
      : 0;
  return { input, output, cacheRead };
}

function replyFrom(payload: unknown, asked: string): Reply {
  const root = (typeof payload === "object" && payload !== null ? payload : {}) as Record<string, unknown>;
  const choices = Array.isArray(root.choices) ? root.choices : [];
  const first = choices[0] as Record<string, unknown> | undefined;
  const message = (first?.message ?? {}) as Record<string, unknown>;
  const text = typeof message.content === "string" ? message.content : "";
  if (choices.length === 0 || text === "") {
    throw new Error(`модель ${asked} не вернула текста: ${snippet(JSON.stringify(payload))}`);
  }
  return {
    text,
    usage: usageFrom(root.usage),
    stop: typeof first?.finish_reason === "string" ? first.finish_reason : null,
    model: typeof root.model === "string" ? root.model : null,
  };
}

/**
 * Talks to any OpenAI-compatible chat endpoint (vLLM, llama.cpp, cloud).
 * Failures name the endpoint and the status: an unexplained hang or a bare
 * "fetch failed" is how a lesson dies without anyone learning why.
 */
export function openAiCompatible(config: ModelConfig): Transport {
  const where = describeModel(config);
  const label = `${where.model} @ ${where.endpoint}`;

  return {
    label,
    async chat(request: ChatRequest): Promise<Reply> {
      const signals = [AbortSignal.timeout(config.timeoutMs)];
      if (request.signal) signals.push(request.signal);

      let response: Response;
      try {
        response = await fetch(`${config.baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(config.apiKey === undefined ? {} : { authorization: `Bearer ${config.apiKey}` }),
          },
          body: JSON.stringify({
            model: request.model ?? config.model,
            messages: request.messages,
            stream: false,
            ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
            ...(request.maxTokens === undefined ? {} : { max_tokens: request.maxTokens }),
          }),
          signal: AbortSignal.any(signals),
        });
      } catch (cause) {
        const name = cause instanceof Error || cause instanceof DOMException ? cause.name : "";
        const reason =
          name === "TimeoutError"
            ? `нет ответа за ${config.timeoutMs} мс`
            : name === "AbortError"
              ? "запрос остановлен по команде"
              : "эндпоинт не отвечает";
        throw new Error(`${reason}: ${label}`, { cause });
      }

      const body = await response.text();
      if (!response.ok) throw new Error(`модель ответила ${response.status}: ${snippet(body)}`);

      let payload: unknown;
      try {
        payload = JSON.parse(body);
      } catch {
        throw new Error(`модель вернула не JSON (${response.status}): ${snippet(body)}`);
      }
      return replyFrom(payload, request.model ?? config.model);
    },
  };
}
