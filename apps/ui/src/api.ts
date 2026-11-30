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
  /** The three numbers the turn line is built from, each with its source fact. */
  state: {
    plan: { value: number; source: string };
    held: { value: number; source: string };
    expectation: { code: "open_check" | "open_step" | "phase"; phase: string; source: string };
    rail: {
      plan: { id: string; title: string; why: string; status: "done" | "now" | "queue" }[];
      held: string[];
    };
  };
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

export type AnswerVerdict = {
  status: "passed" | "not_yet";
  reason: string;
  reason_code?: string;
  reason_data?: { text?: string };
} | null;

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

/** A guard the other calls share: a token must exist and be header-safe. */
function guarded(config: ApiConfig): void {
  if (config.token === null) throw new ApiError("notoken", "токен доступа не передан");
  if (!/^[!-~]+$/.test(config.token)) {
    throw new ApiError("notoken", "токен доступа не перевозится заголовком: нужны ASCII-символы без пробелов");
  }
}

/** Outcome of one teacher turn, as the SSE `done` frame reports it. */
export type TurnResult = {
  text: string;
  calls: unknown[];
  usage: unknown;
  stopped: "model_finished" | "limit" | "stopped";
  limit: string | null;
  /** Unreadable stream lines the turn stepped over. */
  noise: number;
};

export type TurnProgress = { kind: "delta"; text: string } | { kind: "tool"; name: string; ok: boolean; code: string | null };

/** One `event: X\ndata: Y` SSE frame, the way the turn endpoint writes them. */
function parseSseFrame(frame: string): { event: string; data: unknown } | null {
  let event = "message";
  let dataLine = "";
  for (const line of frame.split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) dataLine += (dataLine === "" ? "" : "\n") + line.slice(5).trimStart();
  }
  if (dataLine === "") return null;
  try {
    return { event, data: JSON.parse(dataLine) as unknown };
  } catch {
    return null;
  }
}

/**
 * One teacher turn over SSE: text arrives in deltas handed to onProgress, the
 * promise resolves with the server's `done` outcome. A stop (the signal firing)
 * is not a failure: it returns null, having closed the connection so the server
 * records the turn as stopped. A refusal before the stream opens — no model, no
 * lesson — is a plain JSON failure; a server `error` frame rejects with its words.
 */
export async function runTurn(
  config: ApiConfig,
  sessionId: string,
  onProgress: (event: TurnProgress) => void,
  signal: AbortSignal,
): Promise<TurnResult | null> {
  guarded(config);
  let response: Response;
  try {
    response = await fetch(`${config.base}/api/sessions/${sessionId}/turn`, {
      method: "POST",
      headers: {
        accept: "text/event-stream",
        authorization: `Bearer ${config.token}`,
        "content-type": "application/json",
      },
      body: "{}",
      signal,
    });
  } catch (error) {
    if (signal.aborted) return null;
    throw failureFromError(error, endpointOf(config));
  }

  if (!response.ok || response.body === null) {
    const text = await response.text().catch(() => "");
    if (signal.aborted) return null;
    throw failureFromResponse(response.status, text);
  }

  // One object, not two lets: a closure writes these, and TS must not narrow
  // a plain `let` to its empty initial value across the reading loop.
  const outcome: { done: TurnResult | null; refusal: { error: string; code: string | null } | null } = {
    done: null,
    refusal: null,
  };

  const consume = (frame: string): void => {
    const parsed = parseSseFrame(frame);
    if (parsed === null) return;
    const row = (parsed.data ?? {}) as Record<string, unknown>;
    if (parsed.event === "delta" && typeof row.text === "string") onProgress({ kind: "delta", text: row.text });
    if (parsed.event === "tool") {
      onProgress({ kind: "tool", name: String(row.name ?? ""), ok: row.ok === true, code: typeof row.code === "string" ? row.code : null });
    }
    if (parsed.event === "done") {
      outcome.done = {
        text: String(row.text ?? ""),
        calls: Array.isArray(row.calls) ? row.calls : [],
        usage: row.usage ?? null,
        stopped: row.stopped === "limit" || row.stopped === "stopped" ? row.stopped : "model_finished",
        limit: typeof row.limit === "string" ? row.limit : null,
        noise: typeof row.noise === "number" ? row.noise : 0,
      };
    }
    if (parsed.event === "error") {
      outcome.refusal = { error: String(row.error ?? "учитель не ответил"), code: typeof row.code === "string" ? row.code : null };
    }
  };

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch (error) {
      if (signal.aborted) return null;
      throw failureFromError(error, endpointOf(config));
    }
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    let cut = buffer.indexOf("\n\n");
    while (cut >= 0) {
      consume(buffer.slice(0, cut));
      buffer = buffer.slice(cut + 2);
      cut = buffer.indexOf("\n\n");
    }
  }
  if (buffer.trim() !== "") consume(buffer);

  if (signal.aborted) return null;
  if (outcome.refusal !== null) throw new ApiError("http", outcome.refusal.error, outcome.refusal.code);
  if (outcome.done === null) throw new ApiError("parse", `ход оборвался без итога: ${endpointOf(config)}`);
  return outcome.done;
}

/* ---------- карта графа (Этап 3): только то, что сервер уже умеет ---------- */

export type MapNode = { id: string; text: string; session_id: string; session_title: string; x: number; y: number; layer: number; status: string; group: number | null };
export type LessonColor = { rank: number; title: string };
export type MapEdge = { from: string; to: string; kind: "hold" | "doubt" };
export type MapWindow = { nodes: MapNode[]; edges: MapEdge[]; truncated: boolean; edgesTruncated: boolean; total: number; lessons: LessonColor[] };
export type NodeBrief = { id: string; text: string; evidence?: string };
export type NodeScreen = {
  id: string;
  text: string;
  group: number | null;
  status: string;
  session_id: string;
  session_title: string;
  origin_step_accepted: boolean;
  supports: NodeBrief[];
  supported_by: NodeBrief[];
  doubts: NodeBrief[];
  doubted_by: NodeBrief[];
  /** When the server wants this node repeated; null when nothing is due. */
  review_at: string | null;
  /** Measured memory strength; 0 means «never measured», not «forgotten». */
  stability: number;
};

export function graphWindow(config: ApiConfig, box: { x0: number; y0: number; x1: number; y1: number }, limit = 300): Promise<unknown> {
  const q = new URLSearchParams({ x0: String(box.x0), y0: String(box.y0), x1: String(box.x1), y1: String(box.y1), limit: String(limit) });
  return call<unknown>(config, `/api/graph/window?${q}`, { method: "GET" });
}

export function graphNode(config: ApiConfig, id: string): Promise<unknown> {
  return call<unknown>(config, `/api/graph/node/${encodeURIComponent(id)}`, { method: "GET" });
}

export function moveNode(config: ApiConfig, id: string, x: number, y: number): Promise<unknown> {
  return call<unknown>(config, `/api/graph/node/${encodeURIComponent(id)}/position`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ x, y }),
  });
}

export type SearchHit = { id: string; text: string };

export function searchGraph(config: ApiConfig, q: string): Promise<unknown> {
  return call<unknown>(config, `/api/search?q=${encodeURIComponent(q)}&limit=8`, { method: "GET" });
}

export function parseHits(raw: unknown): SearchHit[] {
  const rows = Array.isArray((raw as Record<string, unknown> | null)?.results) ? ((raw as { results: unknown[] }).results) : [];
  const hits: SearchHit[] = [];
  for (const row of rows) {
    const n = (row ?? {}) as Record<string, unknown>;
    if (typeof n.id === "string" && typeof n.text === "string") hits.push({ id: n.id, text: n.text });
  }
  return hits;
}
