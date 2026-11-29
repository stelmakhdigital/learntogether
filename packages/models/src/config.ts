import { DEFAULT_TIMEOUT_MS } from "./transport.ts";

export type ModelConfig = {
  baseUrl: string;
  model: string;
  /** Never logged, never shown: presence is reported, the value is not. */
  apiKey: string | undefined;
  timeoutMs: number;
  /** Ask the stream for its usage chunk (LLM_STREAM_USAGE=0 for endpoints that refuse the field). */
  streamUsage?: boolean;
  /** LLM_KEEP_THINKING=1: never send chat_template_kwargs and let the grader think. */
  keepThinking?: boolean;
  /** LLM_NO_THINKING=1: every request (the teacher too) asks for thinking off. */
  noThinking?: boolean;
};

/**
 * Reads the model endpoint from the environment and refuses to invent one.
 * A wrong URL is caught here rather than as a confusing network error later.
 */
export function configFromEnv(env: Record<string, string | undefined>): ModelConfig {
  const raw = env.LLM_BASE_URL?.trim() ?? "";
  if (raw === "") throw new Error("не задан LLM_BASE_URL: адрес эндпоинта вида http://127.0.0.1:8000/v1");

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`LLM_BASE_URL не адрес: ${raw}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`LLM_BASE_URL ждёт http или https, а не ${url.protocol}`);
  }

  const model = env.LLM_MODEL?.trim() ?? "";
  if (model === "") throw new Error("не задан LLM_MODEL: назови модель, иначе нечем объяснить ответ");

  const timeoutMs = env.LLM_TIMEOUT_MS?.trim() ? Number(env.LLM_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`LLM_TIMEOUT_MS должно быть числом миллисекунд, а не ${env.LLM_TIMEOUT_MS}`);
  }

  const key = env.LLM_API_KEY?.trim() ?? "";
  const usageOff = ["0", "off", "false"].includes((env.LLM_STREAM_USAGE ?? "").trim().toLowerCase());
  const keepThinking = ["1", "on", "true"].includes((env.LLM_KEEP_THINKING ?? "").trim().toLowerCase());
  const noThinking = ["1", "on", "true"].includes((env.LLM_NO_THINKING ?? "").trim().toLowerCase());
  return {
    baseUrl: raw.replace(/\/+$/, ""),
    model,
    apiKey: key === "" ? undefined : key,
    timeoutMs,
    streamUsage: !usageOff,
    keepThinking,
    noThinking,
  };
}

/** What the user is allowed to see about the endpoint: where, what, key or not. */
export function describeModel(config: ModelConfig): { endpoint: string; model: string; keyPresent: boolean } {
  const url = new URL(config.baseUrl);
  return {
    endpoint: `${url.protocol}//${url.host}${url.pathname}`,
    model: config.model,
    keyPresent: config.apiKey !== undefined,
  };
}
