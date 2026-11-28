export type Session = { id: string; title: string; phase: string; created_at: string };
export type ModelLine = { configured: boolean; endpoint?: string; model?: string; keyPresent?: boolean };

export type ApiConfig = { token: string | null; base: string };

export type FailureKind = "offline" | "notoken" | "http" | "parse";

/** A request that did not succeed, said in one of four ways the screen can show. */
export class ApiError extends Error {
  readonly kind: FailureKind;

  constructor(kind: FailureKind, message: string) {
    super(message);
    this.name = "ApiError";
    this.kind = kind;
  }
}

declare global {
  /** Injected by the server into index.html; null when opened some other way. */
  var __LTH__: { token?: string | null; api?: string } | undefined;
}

export function readConfig(): ApiConfig {
  const injected = globalThis.__LTH__;
  return { token: typeof injected?.token === "string" && injected.token !== "" ? injected.token : null, base: injected?.api ?? "" };
}

export function endpointOf(config: ApiConfig): string {
  if (config.base !== "") return config.base;
  return typeof globalThis.location === "undefined" ? "" : globalThis.location.origin;
}

export function failureFromResponse(status: number, body: string): ApiError {
  const excerpt = body.replace(/\s+/g, " ").trim().slice(0, 200);
  if (status === 401 || status === 403) {
    return new ApiError("notoken", "сервер не признал токен доступа");
  }
  return new ApiError("http", `сервер ответил ${status}${excerpt === "" ? "" : `: ${excerpt}`}`);
}

export function failureFromError(error: unknown, endpoint: string): ApiError {
  if (error instanceof Error && error.name === "AbortError") {
    return new ApiError("offline", `запрос отменён: ${endpoint}`);
  }
  return new ApiError("offline", `сервер не отвечает: ${endpoint}`);
}

async function call<T>(config: ApiConfig, path: string, init: RequestInit): Promise<T> {
  if (config.token === null) {
    throw new ApiError("notoken", "токен доступа не передан");
  }
  if (!/^[!-~]+$/.test(config.token)) {
    // Same rule the server checks on the way in: the header cannot carry it.
    throw new ApiError("notoken", "токен доступа не перевозится заголовком: нужны ASCII-символы без пробелов");
  }
  let response: Response;
  try {
    response = await fetch(`${config.base}${path}`, {
      ...init,
      headers: {
        accept: "application/json",
        authorization: `Bearer ${config.token}`,
        ...(init.headers ?? {}),
      },
    });
  } catch (error) {
    throw failureFromError(error, endpointOf(config));
  }

  const text = await response.text();
  if (!response.ok) throw failureFromResponse(response.status, text);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError("parse", `сервер ответил не JSON (${response.status}): ${text.replace(/\s+/g, " ").slice(0, 120)}`);
  }
}

export function isFailure(value: unknown): value is ApiError {
  return value instanceof ApiError;
}

export function listSessions(config: ApiConfig): Promise<{ sessions: Session[] }> {
  return call<{ sessions: Session[] }>(config, "/api/sessions", { method: "GET" });
}

export function createSession(config: ApiConfig, title: string): Promise<{ session: Session }> {
  return call<{ session: Session }>(config, "/api/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title }),
  });
}

export function modelInfo(config: ApiConfig): Promise<ModelLine> {
  return call<ModelLine>(config, "/api/model", { method: "GET" });
}
