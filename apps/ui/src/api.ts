import { translate, translateCode, type Lang } from "./i18n.ts";
// The only door to the server. Token lives in sessionStorage: dev links carry
// it in the query, the desktop shell injects it into the window URL.
const TOKEN_KEY = "lth.token";

export function readTokenFromUrl(): void {
  const url = new URL(window.location.href);
  const token = url.searchParams.get("token");
  if (token !== null) {
    sessionStorage.setItem(TOKEN_KEY, token);
    url.searchParams.delete("token");
    window.history.replaceState(null, "", url);
  }
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | null;

  /** A refusal with a known code speaks the learner's language; the raw server
   * text stays as the fallback, the status only as the last resort. */
  constructor(status: number, serverText: string | null = null, code: string | null = null) {
    const lang = (globalThis.localStorage?.getItem("lth.lang") as Lang | null) ?? "ru";
    super(
      (code === null ? null : translateCode(lang, code)) ??
        serverText ??
        translate(lang, "api.error_status", { status: String(status) }),
    );
    this.status = status;
    this.code = code;
  }
}

async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  // A half-dead server (dev proxy included) can hold a socket open forever.
  // Reads are idempotent, so they carry a deadline: a hung poll that never
  // dies eats one of the six browser sockets, and six of them freeze the
  // whole screen — the feed stops following and «Стоп» outlives the server.
  const readSignal = method === "GET" && signal === undefined ? AbortSignal.timeout(15_000) : signal;
  const token = sessionStorage.getItem(TOKEN_KEY) ?? "";
  const response = await fetch(path, {
    method,
    headers: {
      // content-type lies about a bodyless DELETE: Fastify answers 400 to it.
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token === "" ? {} : { authorization: `Bearer ${token}` }),
    },
    ...(readSignal === undefined ? {} : { signal: readSignal }),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: unknown; code?: unknown } | null;
    throw new ApiError(
      response.status,
      typeof body?.error === "string" ? body.error : null,
      typeof body?.code === "string" ? body.code : null,
    );
  }
  return (await response.json()) as T;
}

export type SessionRow = { id: string; title: string; created_at: string; updated_at: string; phase: string; kind: "teach" | "practice"; waiting: 0 | 1 };
export type LessonRow = { session_id: string; phase: string; kind: "teach" | "practice"; aim: string | null; ready_when: string | null; model: string | null; thinking: "off" | "low" | "medium" | "high" | null; preset: string | null };
export type EventRow = {
  id: string;
  seq: number;
  type: string;
  actor: string;
  payload: Record<string, unknown>;
  created_at: string;
};
export type TurnResult = {
  tail: number;
  usage: { input: number; output: number };
  stop: string;
  limitHit: boolean;
  source: string;
  cost: { in: number; out: number } | null;
};
export type GraphData = {
  nodes: { id: string; kind: string; title: string; summary: string; rating: number; due_at: string | null; x: number; y: number; session: string }[];
  edges: { id: string; from_node: string; to_node: string; kind: string; weight: number }[];  chains?: { id: string; conclusion: string; conclusionTitle: string; premises: { id: string; title: string }[]; note: string; session: string }[];
};

export const api = {
  sessions: (): Promise<SessionRow[]> => request("GET", "/v1/sessions"),
  renameSession: (id: string, title: string): Promise<{ ok: boolean }> =>
    request("PATCH", `/v1/sessions/${id}`, { title }),
  deleteSession: (id: string): Promise<{ ok: boolean }> => request("DELETE", `/v1/sessions/${id}`),
  createSession: (title: string, kind?: "teach" | "practice"): Promise<{ id: string }> =>
    request("POST", "/v1/sessions", kind === undefined ? { title } : { title, kind }),
  session: (id: string): Promise<{ session: SessionRow; lesson: LessonRow }> => request("GET", `/v1/sessions/${id}`),
  /** Three readings of one transcript (docs/architecture.md): open at the end
   * (`last`), follow the tail (`afterSeq`), page back through history
   * (`beforeSeq`). `head`/`truncated` tell the screen whether it holds the
   * whole lesson — a page must never be presented as the lesson. */
  events: (
    id: string,
    opts: { last?: boolean; afterSeq?: number; beforeSeq?: number } = {},
  ): Promise<{ events: EventRow[]; tail: number; head: number; truncated: boolean }> => {
    const q = new URLSearchParams();
    if (opts.last === true) q.set("last", "1");
    if (opts.afterSeq !== undefined) q.set("afterSeq", String(opts.afterSeq));
    if (opts.beforeSeq !== undefined) q.set("beforeSeq", String(opts.beforeSeq));
    const qs = q.toString();
    return request("GET", `/v1/sessions/${id}/events${qs === "" ? "" : `?${qs}`}`);
  },
  say: (id: string, text: string): Promise<{ seq: number }> => request("POST", `/v1/sessions/${id}/say`, { text }),
  turn: (id: string, signal?: AbortSignal): Promise<TurnResult> => request("POST", `/v1/sessions/${id}/turn`, undefined, signal),
  answer: (
    id: string,
    checkId: string,
    answer: number | number[] | string,
    meta?: { reasoning?: string; confidence?: number },
  ): Promise<{ verdict: string }> =>
    request("POST", `/v1/sessions/${id}/answer`, { check_id: checkId, answer, ...meta }),
  material: (id: string, name: string, text: string): Promise<{ seq: number }> =>
    request("POST", `/v1/sessions/${id}/material`, { name, text }),
  graph: (): Promise<GraphData> => request("GET", "/v1/graph"),
  graphExtract: (): Promise<{ enabled: boolean }> => request("GET", "/v1/settings/graph-extract"),
  setGraphExtract: (enabled: boolean): Promise<{ ok: true }> => request("PUT", "/v1/settings/graph-extract", { enabled }),
  graphPositions: (positions: { id: string; x: number; y: number }[]): Promise<{ ok: boolean }> =>
    request("POST", "/v1/graph/positions", { positions }),
  relayout: (
    spread: number,
    apply = false,
    params: Record<string, number> = {},
  ): Promise<{ positions: { id: string; x: number; y: number }[]; applied: boolean }> =>
    request("POST", "/v1/graph/relayout", { spread, apply, params }),
  node: (id: string): Promise<NodeScreen> => request("GET", `/v1/nodes/${encodeURIComponent(id)}`),
  chains: (): Promise<{ chains: ChainRow[] }> => request("GET", "/v1/chains"),
  roadmaps: (): Promise<{ roadmaps: RoadmapRow[] }> => request("GET", "/v1/roadmaps"),
  createRoadmap: (title: string, goal: string): Promise<RoadmapRow> =>
    request("POST", "/v1/roadmaps", { title, goal }),
  deleteRoadmap: (id: string): Promise<{ ok: boolean }> =>
    request("DELETE", `/v1/roadmaps/${encodeURIComponent(id)}`),
  /** Coverage comes from the server's rows: the number and the uncovered list
   * are the same query, so the header cannot promise what the list denies. */
  coverage: (id: string): Promise<{ materials: CoverageView[] }> => request("GET", `/v1/sessions/${id}/coverage`),
  /** A person raises a conflict through the same server rules as the teacher's
   * tool (M-21); a refusal comes back as an error the dock has to show. */
  contradict: (id: string, body: { node: string; other: string; why: string }): Promise<{ seq: number }> =>
    request("POST", `/v1/sessions/${id}/contradiction`, body),
  sidechat: (id: string, quote: string, question: string): Promise<{ answer: string; seq: number }> =>
    request("POST", `/v1/sessions/${id}/sidechat`, { quote, question }),
  carrySidechat: (id: string, seq: number): Promise<{ ok: true }> =>
    request("POST", `/v1/sessions/${id}/sidechat/carry`, { seq }),
  provider: (): Promise<{ provider: ProviderView | null }> => request("GET", "/v1/settings/provider"),
  saveProvider: (
    base: string,
    model: string,
    apiKey: string,
    cheap: string,
    priceIn: number,
    priceOut: number,
  ): Promise<{ provider: ProviderView }> =>
    request("PUT", "/v1/settings/provider", { base, model, apiKey, cheap, priceIn, priceOut }),
  models: (): Promise<{ models: string[] }> => request("GET", "/v1/settings/models"),
  setModel: (
    id: string,
    model: string | null,
    thinking: string | null,
    preset?: string | null,
  ): Promise<{ model: string | null; thinking: string | null; preset: string | null }> =>
    request("POST", `/v1/sessions/${id}/model`, { model, thinking, ...(preset === undefined ? {} : { preset }) }),
  testProvider: (): Promise<{ ok: true; stop: string }> => request("POST", "/v1/settings/provider/test"),
  // Presets (D-006). A key goes one way only: written on save, never read back —
  // `hasKey` is all the screen gets, and an empty field means «keep the stored».
  /** Which build answered. A copy of the base and a file «from another
   * machine» only mean something against a named version and schema. */
  health: (): Promise<{ ok: true; version: string; schema: number }> => request<{ ok: true; version: string; schema: number }>("GET", "/health"),
  providers: (): Promise<{ active: string; presets: PresetView[] }> => request("GET", "/v1/providers"),
  saveProviders: (
    active: string,
    presets: { id?: string; name: string; base: string; model: string; cheap?: string; priceIn?: number; priceOut?: number; apiKey?: string | null }[],
  ): Promise<{ active: string; presets: PresetView[] }> => request("PUT", "/v1/providers", { active, presets }),
  testPreset: (id: string): Promise<{ ok: true; stop: string }> =>
    request("POST", `/v1/providers/${encodeURIComponent(id)}/test`),
  /** Counts of the next call for one lesson; without a lesson there is nothing
   * to count, and the screen says that instead of showing zeroes. */
  outbound: (sessionId: string): Promise<OutboundView> => request("GET", `/v1/sessions/${encodeURIComponent(sessionId)}/outbound`),
  jobs: (): Promise<{ jobs: JobView[] }> => request("GET", "/v1/jobs"),
  research: (id: string, instruction = ""): Promise<{ job: { id: string; status: string } }> =>
    request("POST", `/v1/sessions/${id}/research`, { instruction }),
  themes: (): Promise<{ presets: ThemePreset[] }> => request("GET", "/v1/settings/themes"),
  saveThemes: (presets: ThemePreset[]): Promise<{ presets: ThemePreset[] }> =>
    request("PUT", "/v1/settings/themes", { presets }),
  plugins: (): Promise<{ dir?: string; plugins: PluginView[] }> => request("GET", "/v1/plugins"),
  installPlugin: (url: string): Promise<{ plugin: { name: string; commit: string | null } }> =>
    request("POST", "/v1/plugins/install", { url }),
  removePlugin: (name: string): Promise<{ ok: true }> => request("DELETE", `/v1/plugins/${encodeURIComponent(name)}`),
  /** Whole database as one file. The token cannot ride a download link, so the
   * header request reads the body and hands it over as a real file. */
  /** A dump is counted before it is written: `?dry=1` runs the same rules and
   * rolls the transaction back, so the preview cannot drift from the real act. */
  importPreview: (dump: unknown): Promise<ImportReport> => request("POST", "/v1/import?dry=1", dump),
  importDump: (dump: unknown): Promise<ImportReport> => request("POST", "/v1/import", dump),
  extract: (id: string, deck?: string): Promise<{ job_id: string }> =>
    request("POST", `/v1/sessions/${encodeURIComponent(id)}/extract`, deck === undefined ? {} : { deck }),
  updatesCheck: (url: string): Promise<{ current: string; available: string; updateAvailable: boolean }> =>
    request("POST", "/v1/updates/check", { url }),
  dictation: (): Promise<{ dictation: { base: string; model: string; hasKey: boolean } | null }> =>
    request("GET", "/v1/settings/dictation"),
  setDictation: (
    base: string,
    model: string,
    apiKey: string,
  ): Promise<{ dictation: { base: string; model: string; hasKey: boolean } | null }> =>
    request("POST", "/v1/settings/dictation", { base, model, apiKey }),
  async dictate(bytes: ArrayBuffer, mime: string): Promise<{ text: string }> {
    const tok = sessionStorage.getItem(TOKEN_KEY) ?? "";
    const response = await fetch("/v1/dictate", {
      method: "POST",
      headers: { "content-type": mime, authorization: `Bearer ${tok}` },
      body: bytes,
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: unknown; code?: unknown } | null;
      throw new ApiError(
        response.status,
        typeof body?.error === "string" ? body.error : response.statusText,
        typeof body?.code === "string" ? body.code : undefined,
      );
    }
    return (await response.json()) as { text: string };
  },
  async attachPdf(id: string, name: string, bytes: ArrayBuffer): Promise<{ seq: number; truncated: boolean }> {
    const token = sessionStorage.getItem(TOKEN_KEY) ?? "";
    const response = await fetch(`/v1/sessions/${id}/material/pdf?name=${encodeURIComponent(name)}`, {
      method: "POST",
      headers: {
        "content-type": "application/pdf",
        ...(token === "" ? {} : { authorization: `Bearer ${token}` }),
      },
      body: bytes,
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: unknown; code?: unknown } | null;
      throw new ApiError(
        response.status,
        typeof body?.error === "string" ? body.error : null,
        typeof body?.code === "string" ? body.code : null,
      );
    }
    return (await response.json()) as { seq: number; truncated: boolean };
  },
  async downloadExport(): Promise<void> {
    const token = sessionStorage.getItem(TOKEN_KEY) ?? "";
    const response = await fetch("/v1/export", { headers: { authorization: `Bearer ${token}` } });
    if (!response.ok) throw new ApiError(response.status);
    const blob = await response.blob();
    const href = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = href;
    link.download = `learntogether-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(href);
  },
  reviewQueue: (
    deckId?: string,
    window: ReviewWindow = "today",
  ): Promise<{ cards: ReviewCard[]; meta?: ReviewQueueMeta }> =>
    request(
      "GET",
      `/v1/reviews/queue?window=${window}${deckId === undefined ? "" : `&deck=${encodeURIComponent(deckId)}`}`,
    ),
  fsrs: (): Promise<{ fsrs: FsrsSettings }> => request<{ fsrs: FsrsSettings }>("GET", "/v1/settings/fsrs"),
  setFsrs: (body: FsrsSettings): Promise<{ fsrs: FsrsSettings }> =>
    request<{ fsrs: FsrsSettings }>("PUT", "/v1/settings/fsrs", body),
  practiceNodes: (sessionId: string): Promise<{ nodes: { id: string; title: string }[] }> =>
    request("GET", `/v1/sessions/${encodeURIComponent(sessionId)}/practice/nodes`),
  addPracticeNode: (sessionId: string, nodeId: string): Promise<{ nodes: { id: string; title: string }[] }> =>
    request("POST", `/v1/sessions/${encodeURIComponent(sessionId)}/practice/nodes`, { nodeId }),
  removePracticeNode: (sessionId: string, nodeId: string): Promise<{ nodes: { id: string; title: string }[] }> =>
    request("DELETE", `/v1/sessions/${encodeURIComponent(sessionId)}/practice/nodes/${encodeURIComponent(nodeId)}`),
  strings: (): Promise<Record<string, Record<string, string>>> => request("GET", "/v1/strings"),
  prompts: (): Promise<{ prompts: PromptView[] }> => request<{ prompts: PromptView[] }>("GET", "/v1/settings/prompts"),
  setPrompt: (role: string, text: string): Promise<{ role: string; text: string; isOverride: boolean }> =>
    request("PUT", `/v1/settings/prompts/${encodeURIComponent(role)}`, { text }),
  reviewStats: (): Promise<ReviewStats> => request("GET", "/v1/reviews/stats"),
  decks: (): Promise<{ decks: DeckSummary[] }> => request("GET", "/v1/decks"),
  importCards: (deckId: string, text: string): Promise<{ created: number; skipped: number }> =>
    request("POST", `/v1/decks/${encodeURIComponent(deckId)}/cards/import`, { text }),
  createDeck: (title: string): Promise<{ deck: { id: string; title: string } }> =>
    request("POST", "/v1/decks", { title }),
  deleteDeck: (deckId: string): Promise<{ ok: boolean }> =>
    request("DELETE", `/v1/decks/${encodeURIComponent(deckId)}`),
  reviewAnswer: (cardId: string, answer: string, meta?: { confidence?: number }): Promise<{ verdict: string; why?: string }> =>
    request("POST", "/v1/reviews/answer", { card_id: cardId, answer, ...meta }),
  reviewCount: (): Promise<{ due: number }> => request("GET", "/v1/reviews/count"),
  search: (q: string): Promise<{ results?: SearchResult[]; error?: string }> =>
    request("GET", `/v1/search?q=${encodeURIComponent(q)}`),
};

export type ReviewWindow = "today" | "week" | "all";

/** The repetition band's numbers, counted by the same query that fills the queue. */
export type ReviewQueueMeta = { due: number; closedToday: number; total: number };

export type ReviewCard = {
  id: string;
  cue: string;
  variants: string[];
  points: string[];
  reason: "due" | "questioned" | "new";
  node_title: string;
  rating: number;
  reps: number;
  /** пустой у карточки, которую ещё ни разу не знакомил */
  due_at: string | null;
  deck_id: string | null;
};

export type PromptView = {
  role: string;
  text: string;
  isOverride: boolean;
  default: string;
  max: number;
};

export type FsrsSettings = {
  desiredRetention: number;
  learningStepsMin: number[];
  relearningStepsMin: number[];
  dayStartHour: number;
};

export type ReviewStats = {
  states: { new: number; learning: number; review: number; relearning: number };
  dueToday: number;
  forecast: { day: number; count: number }[];
};

export type DeckSummary = { id: string; title: string; cards: number; due: number; news: number };

export type JobView = {
  id: string;
  kind: string;
  session_id: string;
  instruction: string;
  status: "queued" | "running" | "done" | "failed";
  detail: string;
  created_at: string;
  finished_at: string | null;
  session_title: string | null;
};

export type ThemePreset = { name: string; tokens: Record<string, string> };

export type PluginView = {
  name: string;
  version: string;
  description: { ru?: string; en?: string };
  tool: string;
  requires: string[];
  commit: string | null;
};

export type ProviderView = {
  base: string;
  model: string;
  cheap: string;
  priceIn: number;
  priceOut: number;
  hasKey: boolean;
};

export type PresetView = ProviderView & { id: string; name: string };

/** Путь к цели: steps идут от предков к потомку; done считается на сервере
 * из FSRS-состояния узла, здесь только отображается. */
export type RoadmapRow = {
  id: string;
  title: string;
  goal: string;
  goalTitle: string;
  steps: { id: string; title: string; done: boolean; nodes: number }[];
  created_at: string;
};

export type ChainRow = {
  node: { id: string; title: string; kind: string; rating: number; summary: string };
  created: string;
  session: { id: string; title: string } | null;
  premises: { id: string; title: string; kind: string; link: string }[];
};

/** What the next teacher call would carry, counted by the server from the very
 * builders that assemble it. Parts are a closed list: the screen iterates what
 * the server names, so a new thing leaving the app shows up as a row, not as a
 * silent gap between two lists kept in step by hand. */
export type OutboundView = { parts: { part: string; count: number; chars: number }[]; chars: number };

export type ImportTable = { table: string; inserted: number; skipped: number };
export type ImportReport = {
  report: ImportTable[];
  applied: boolean;
  schema: number;
  /** Where the base was copied before the file was written into it (null when
   * there is no file to copy, or when nothing was written). */
  backup: string | null;
};

export type SearchResult = { id: string; kind: string; title: string };

export type NodeScreen = {
  seen_in?: { id: string; title: string }[];
  node: { id: string; kind: string; title: string; summary: string; rating: number; due_at: string | null };
  links: { kind: string; direction: "out" | "in"; node: { id: string; kind: string; title: string } }[];
  calibration: { n: number; meanConfidence: number; accuracy: number; brier: number } | null;
  fragments: { id: string; material_seq: number; heading: string; excerpt: string }[];
  contradictions: { other_id: string; other_title: string; note: string }[];
};

export type CoverageView = {
  materialSeq: number;
  name: string;
  fragments: number;
  covered: number;
  capped: boolean;
  uncovered: { id: string; heading: string; excerpt: string }[];
};
