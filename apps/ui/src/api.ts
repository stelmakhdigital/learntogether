export type Session = { id: string; title: string; phase: string; created_at: string };
export type ModelLine = { configured: boolean; endpoint?: string; model?: string; keyPresent?: boolean };

/** One transcript row as the server wrote it; payloads stay the server's data. */
export type LessonEvent = {
  id: string;
  seq: number;
  type: string;
  actor: "teacher" | "learner" | "server";
  payload: unknown;
  created_at: string;
};

/** What the lesson is: facts the server vouches for, call journal, limits. */
export type Journal = {
  facts: string[];
  calls: unknown[];
  calls_total: number;
  limit: number;
  transcript_cap: number;
  say_limit: number;
};

export type ApiConfig = { token: string | null; base: string };

export type FailureKind = "offline" | "notoken" | "http" | "parse";

/** A request that did not succeed, said in one of four ways the screen can show. */
export class ApiError extends Error {
  readonly kind: FailureKind;
  /** The machine code the server sent with a refusal, when it named one. */
  readonly code: string | null;

  constructor(kind: FailureKind, message: string, code: string | null = null) {
    super(message);
    this.name = "ApiError";
    this.kind = kind;
    this.code = code;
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

/** The server's own words and machine code, when a refusal is JSON. */
function serverRefusal(body: string): { error: string | null; code: string | null } {
  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed !== null && typeof parsed === "object") {
      const row = parsed as { error?: unknown; code?: unknown };
      return {
        error: typeof row.error === "string" && row.error !== "" ? row.error : null,
        code: typeof row.code === "string" && row.code !== "" ? row.code : null,
      };
    }
  } catch {
    /* a plain-text refusal has no words to pull out */
  }
  return { error: null, code: null };
}

export function failureFromResponse(status: number, body: string): ApiError {
  const excerpt = body.replace(/\s+/g, " ").trim().slice(0, 200);
  if (status === 401 || status === 403) {
    return new ApiError("notoken", "сервер не признал токен доступа");
  }
  // A JSON refusal is quoted verbatim: the screen must show the server's reason,
  // not our guess about it (ui.md: «текст отказа сервера дословно»).
  const refusal = serverRefusal(body);
  if (refusal.error !== null) return new ApiError("http", `сервер ответил ${status}: ${refusal.error}`, refusal.code);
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

export function getJournal(config: ApiConfig, sessionId: string, limit = 100): Promise<Journal> {
  return call<{ journal: Journal }>(config, `/api/sessions/${sessionId}/journal?limit=${limit}`, { method: "GET" }).then(
    (data) => data.journal,
  );
}

export function getEvents(config: ApiConfig, sessionId: string, limit: number): Promise<LessonEvent[]> {
  return call<{ events: LessonEvent[] }>(config, `/api/sessions/${sessionId}/events?limit=${limit}`, { method: "GET" }).then(
    (data) => data.events,
  );
}

/** The learner's free word. A refusal keeps the field: see the composer. */
export function sayToTeacher(config: ApiConfig, sessionId: string, text: string): Promise<{ seq: number }> {
  return call<{ said: { seq: number } }>(config, `/api/sessions/${sessionId}/say`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }),
  }).then((data) => data.said);
}

/** What the learner sends to a check: shown coordinates, never stored ones. */
export type AnswerRequest = {
  chosen?: number;
  text?: string;
  unknown?: boolean;
  confidence: number;
  reasoning?: string;
};

export type AnswerVerdict = { status: "passed" | "not_yet"; reason: string } | null;

export type AnswerResult = {
  answerId: string;
  verdict: AnswerVerdict;
  check: unknown;
  usage: unknown;
};

export function answerToCheck(config: ApiConfig, sessionId: string, request: AnswerRequest): Promise<AnswerResult> {
  return call<{ answer: AnswerResult }>(config, `/api/sessions/${sessionId}/answer`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  }).then((data) => data.answer);
}
