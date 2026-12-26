import type { EventRow } from "../api.ts";

/** Feed items are a pure map over server events — the component renders these,
 * never raw payloads, so the states and the text rules are testable without DOM. */
export type FeedItem =
  | { kind: "say"; actor: "teacher" | "learner"; text: string; seq: number }
  | { kind: "aim"; aim: string; ready: string; seq: number }
  | { kind: "node"; title: string; seq: number }
  | {
      kind: "check";
      checkId: string;
      prompt: string;
      options: string[];
      free: boolean;
      /** «отметь все верные»: ряд принимает несколько отметок и ответ
       * «верных нет». Ленты без поля читаются как обычный один вариант. */
      multi: boolean;
      planNode: string;
      /** зачем вопрос: проб уровня, предсказание до объяснения, проверка
       * пониманием. Старые ленты без поля читаются как understand. */
      purpose: CheckPurpose;
      seq: number;
    }
  /** План-путь: дерево шагов от того, что ученик держит, до цели. Версия
   * растёт при переписывании; старая версия остаётся в ленте как факт урока. */
  | { kind: "plan"; version: number; nodes: { id: string; title: string; summary: string }[]; edges: [string, string][]; seq: number }
  | { kind: "chain"; premises: string[]; conclusion: string; note: string; seq: number }
  | { kind: "extract"; nodes: number; chains: number; seq: number }
  | { kind: "sidechat"; quote: string; question: string; answer: string; seq: number }
  | {
      kind: "verdict";
      verdict: string;
      checkId: string;
      why: string;
      confidence: number;
      reference: string;
      /** What the learner pointed at, in shown order — a number for one
       * option, a list of them for «отметь все верные» (empty for «верных
       * нет»), the free text, or pass/unknown. Older transcripts carry nothing. */
      answer: number | number[] | string | null;
      /** The key in the same shown order; revealed only with the verdict.
       * A list for a multi question, empty when none of the options is right. */
      correct: number | number[] | null;
      /** The learner's own words about the answer, carried by `reasoning_of`. */
      reasoning: string;
      /** The transcript line those words came from, so the feed does not show
       * the same sentence twice — once bare, once under the card. */
      reasoningSeq: number | null;
      seq: number;
    }
  /** Причина отказа — закрытый список ключей, а не текст: как отказ назвать,
   * решает словарь. `why` — то, что сказал сервер (данные), а не строка интерфейса. */
  | { kind: "refused"; reason: RefusalReason; why: string; seq: number }
  | { kind: "thinking"; text: string; seq: number }
  | { kind: "material"; name: string; chars: number; preview: string; seq: number }
  | { kind: "job"; instruction: string; seq: number }
  | { kind: "cards_added"; created: number; skipped: number; seq: number }
  | { kind: "trace"; tool: string; note: string; seq: number }
  | { kind: "phase"; phase: string; seq: number }
  | { kind: "demo"; title: string; html: string; seq: number }
  /** An event type this build does not know yet. Shown on the quiet line with the
   * type left readable, so a person comparing the sheet with the log can name it. */
  | { kind: "unknown"; type: string; seq: number }
  /** A conflict, and its end. One item with a flag: the two lines are read
   * together, and a resolved conflict must stay visible where it happened. */
  | { kind: "contradiction"; between: [string, string]; why: string; resolved: boolean; seq: number };

export type RefusalReason = "tool_failed" | "tool_denied" | "limit_hit" | "turn_stopped" | "turn_failed";

/** Only what the server said rides along. Inventing a Russian word here would put
 * a screen string into a pure function, where the i18n gate would never see it. */
function refusalWhy(event: EventRow): string {
  const why = event.payload["why"];
  if (typeof why === "string" && why !== "") return why;
  const tool = event.payload["tool"];
  return typeof tool === "string" ? tool : "";
}

export function toFeed(events: readonly EventRow[]): FeedItem[] {
  const items: FeedItem[] = [];
  // The reasoning behind an answer is its own line in the transcript; the card
  // needs it too, so the seq it was written under is looked up, not copied.
  const said = new Map<number, string>();
  for (const event of events) {
    if (event.type === "say" && event.actor === "learner" && typeof event.payload["text"] === "string") {
      said.set(event.seq, event.payload["text"]);
    }
  }
  const asText = (value: unknown): string =>
    typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value) ?? "";
  let lastPhase = "";
  for (const event of events) {
    if (event.type === "say" && (event.actor === "teacher" || event.actor === "learner")) {
      items.push({ kind: "say", actor: event.actor, text: asText(event.payload["text"]), seq: event.seq });
    } else if (event.type === "check") {
      const rawOptions = Array.isArray(event.payload["options"]) ? event.payload["options"] : [];
      items.push({
        kind: "check",
        checkId: asText(event.payload["check_id"]),
        prompt: asText(event.payload["prompt"]),
        options: rawOptions.map(asText),
        free: event.payload["free"] === true,
        multi: event.payload["multi"] === true,
        planNode: asText(event.payload["plan_node"]),
        purpose: purposeOf(event.payload["purpose"]),
        seq: event.seq,
      });
    } else if (event.type === "verdict") {
      items.push({
        kind: "verdict",
        verdict: asText(event.payload["verdict"]),
        checkId: asText(event.payload["check_id"]),
        why: asText(event.payload["why"]),
        confidence: typeof event.payload["confidence"] === "number" ? event.payload["confidence"] : 0,
        reference: asText(event.payload["reference"]),
        answer: markOf(event.payload["answer"]),
        correct: keyOf(event.payload["correct"]),
        reasoningSeq: typeof event.payload["reasoning_of"] === "number" ? event.payload["reasoning_of"] : null,
        reasoning:
          typeof event.payload["reasoning_of"] === "number"
            ? said.get(event.payload["reasoning_of"]) ?? ""
            : "",
        seq: event.seq,
      });
    } else if (event.type === "sidechat") {
      items.push({
        kind: "sidechat",
        quote: asText(event.payload["quote"]),
        question: asText(event.payload["question"]),
        answer: asText(event.payload["answer"]),
        seq: event.seq,
      });
    } else if (event.type === "aim") {
      items.push({
        kind: "aim",
        aim: asText(event.payload["aim"]),
        ready: asText(event.payload["ready_when"]),
        seq: event.seq,
      });
    } else if (event.type === "job") {
      items.push({ kind: "job", instruction: asText(event.payload["instruction"]), seq: event.seq });
    } else if (event.type === "cards_added") {
      items.push({
        kind: "cards_added",
        created: Number(event.payload["created"]) || 0,
        skipped: Number(event.payload["skipped"]) || 0,
        seq: event.seq,
      });
    } else if (event.type === "contradiction" || event.type === "contradiction_resolved") {
      const raw = Array.isArray(event.payload["between"]) ? event.payload["between"] : [];
      items.push({
        kind: "contradiction",
        between: [asText(raw[0]), asText(raw[1])],
        why: asText(event.payload["why"]),
        resolved: event.type === "contradiction_resolved",
        seq: event.seq,
      });
    } else if (event.type === "material") {
      const text = asText(event.payload["text"]);
      items.push({
        kind: "material",
        name: asText(event.payload["name"]),
        chars: text.length,
        preview: text.slice(0, 200),
        seq: event.seq,
      });
    } else if (event.type === "plan") {
      const rawNodes = Array.isArray(event.payload["nodes"]) ? (event.payload["nodes"] as Record<string, unknown>[]) : [];
      items.push({
        kind: "plan",
        version: Number(event.payload["version"]) || 1,
        nodes: rawNodes.map((n) => ({ id: asText(n["id"]), title: asText(n["title"]), summary: asText(n["summary"]) })),
        edges: (Array.isArray(event.payload["edges"]) ? (event.payload["edges"] as unknown[]) : [])
          .filter((e): e is unknown[] => Array.isArray(e) && e.length === 2)
          .map((e) => [asText(e[0]), asText(e[1])] as [string, string]),
        seq: event.seq,
      });
    } else if (event.type === "chain") {
      const raw = Array.isArray(event.payload["premises"]) ? (event.payload["premises"] as unknown[]) : [];
      items.push({
        kind: "chain",
        premises: raw.map(asText),
        conclusion: asText(event.payload["conclusion"]),
        note: asText(event.payload["note"]),
        seq: event.seq,
      });
    } else if (event.type === "extract") {
      items.push({
        kind: "extract",
        nodes: Number(event.payload["nodes"]) || 0,
        chains: Number(event.payload["chains"]) || 0,
        seq: event.seq,
      });
    } else if (event.type === "node_add") {
      items.push({ kind: "node", title: asText(event.payload["title"]), seq: event.seq });
    } else if (event.type === "thinking") {
      items.push({ kind: "thinking", text: asText(event.payload["text"]), seq: event.seq });
    } else if (event.type === "node") {
      // A born node must read as a fact of the lesson, not as a raw event name.
      items.push({ kind: "node", title: asText(event.payload["title"]), seq: event.seq });
    } else if (event.type === "demo") {
      items.push({ kind: "demo", title: asText(event.payload["title"]), html: asText(event.payload["html"]), seq: event.seq });
    } else if (event.type === "phase") {
      // Фаза — шов транскрипта: разделитель в ленте, а не молчаливое
      // состояние шапки. Повтор той же фазы подряд — один шов.
      const phase = asText(event.payload["phase"]);
      if (phase !== "" && phase !== lastPhase) {
        lastPhase = phase;
        items.push({ kind: "phase", phase, seq: event.seq });
      }
    } else if (event.type === "turn_stopped") {
      items.push({ kind: "refused", reason: "turn_stopped", why: "", seq: event.seq });
    } else if (event.type === "turn_failed") {
      // A turn the model never answered: its own line, visible after a reload too.
      items.push({ kind: "refused", reason: "turn_failed", why: asText(event.payload["why"]), seq: event.seq });
    } else if (event.type === "tool_failed" || event.type === "tool_denied" || event.type === "limit_hit") {
      items.push({ kind: "refused", reason: event.type as RefusalReason, why: refusalWhy(event), seq: event.seq });
    } else if (event.type === "tool") {
      // the act line: what the teacher just did, in the server's result words
      items.push({ kind: "trace", tool: asText(event.payload["tool"]), note: asText(event.payload["note"]), seq: event.seq });
    } else if (event.type === "card") {
      // One card born is the same fact as a batch of cards added.
      items.push({ kind: "cards_added", created: 1, skipped: 0, seq: event.seq });
    } else {
      items.push({ kind: "unknown", type: event.type, seq: event.seq });
    }
  }
  // Identical refusals in a row are one line with a count: eight clones of the
  // same mistake are noise that hides the lesson.
  const collapsed: FeedItem[] = [];
  for (const item of items) {
    const last = collapsed[collapsed.length - 1];
    if (item.kind === "refused" && last?.kind === "refused" && last.reason === item.reason && last.why === item.why) {
      continue;
    }
    if (item.kind === "thinking" && last?.kind === "thinking") {
      // Several rounds of reasoning in one turn read as one collapsed block.
      collapsed[collapsed.length - 1] = { ...last, text: `${last.text}\n\n${item.text}` };
      continue;
    }
    collapsed.push(item);
  }
  return collapsed;
}

/** What a check card looks like: an answer form, a graded echo, or history.
 * Decided from the transcript, so a reload shows the same card it showed before
 * — the picture of an answer must not live in component state. */
export function checkState(
  feed: readonly FeedItem[],
  checkId: string,
): "graded" | "open" | "history" {
  if (feed.some((item) => item.kind === "verdict" && item.checkId === checkId)) return "graded";
  return openCheckId(feed) === checkId ? "open" : "history";
}

/** Only the newest unanswered check takes input — older cards are history. */
export function openCheckId(feed: readonly FeedItem[]): string | null {
  const answered = new Set(feed.flatMap((item) => (item.kind === "verdict" ? [item.checkId] : [])));
  for (let i = feed.length - 1; i >= 0; i -= 1) {
    const item = feed[i]!;
    if (item.kind === "check" && !answered.has(item.checkId)) return item.checkId;
  }
  return null;
}

/**
 * Join two readings of one transcript. `seq` is dense and unique per session,
 * so it is the key: a live reader merges the tail it just fetched, and a page
 * of history is merged the same way from the other end.
 */
export function mergeBySeq(existing: EventRow[], incoming: EventRow[]): EventRow[] {
  const bySeq = new Map<number, EventRow>();
  for (const row of existing) bySeq.set(row.seq, row);
  for (const row of incoming) bySeq.set(row.seq, row);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/** Зачем задан вопрос. Совпадает со списком сервера (check_ask.purpose);
 * UI не тянет пакет domain — слой ленты держит свой тип. */
export const CHECK_PURPOSES = ["probe", "predict", "understand"] as const;
export type CheckPurpose = (typeof CHECK_PURPOSES)[number];

/** A mark read off the wire: one position, a list of positions, or the
 * learner's own words. Lists arrive sorted and de-duplicated from the server;
 * a mixed junk list is treated as no mark rather than as a partial answer. */
function markOf(value: unknown): number | number[] | string | null {
  if (typeof value === "number") return value;
  if (Array.isArray(value)) {
    const list = value.filter((item): item is number => typeof item === "number");
    return list.length === value.length ? list : null;
  }
  if (typeof value === "string") return value;
  return null;
}

/** The key is positions only: a string there means an older transcript that
 * carried nothing, and nothing must not turn into a fake correct answer. */
function keyOf(value: unknown): number | number[] | null {
  const mark = markOf(value);
  return typeof mark === "string" ? null : mark;
}

function purposeOf(value: unknown): CheckPurpose {
  const text = typeof value === "string" ? value : "";
  return (CHECK_PURPOSES as readonly string[]).includes(text) ? (text as CheckPurpose) : "understand";
}

/** Строка пробов: вопрос и вердикт по нему. Проб без вердикта (ещё ждёт
 * ответа) в строку не попадает — границу рисуют только оценённые вопросы. */
export type ProbeRow = { checkId: string; prompt: string; held: boolean; seq: number };

export function probeRows(feed: readonly FeedItem[]): ProbeRow[] {
  const graded = new Map<string, string>();
  for (const item of feed) if (item.kind === "verdict") graded.set(item.checkId, item.verdict);
  const rows: ProbeRow[] = [];
  for (const item of feed) {
    if (item.kind !== "check" || item.purpose !== "probe") continue;
    const verdict = graded.get(item.checkId);
    if (verdict === undefined) continue;
    rows.push({ checkId: item.checkId, prompt: item.prompt, held: verdict === "correct", seq: item.seq });
  }
  return rows;
}

/** Индекс границы — первого пролома: до него ученик держит, с него понимание
 * обрывается. -1 — держит всё, о чём спрашивали. */
export function probeBoundary(rows: readonly ProbeRow[]): number {
  return rows.findIndex((row) => !row.held);
}

/** Состояние шага пути. Выводится из вердиктов сервера по проверкам,
 * помеченным этим шагом: последний оценённый ответ решает. Слова учителя
 * состояние не меняют — узел «казалось понятым» остаётся нетронутым. */
export type PlanNodeState = "held" | "miss" | "untouched";

export function planNodeStates(feed: readonly FeedItem[]): Map<string, PlanNodeState> {
  const verdicts = new Map<string, string>();
  for (const item of feed) {
    if (item.kind !== "verdict") continue;
    verdicts.set(item.checkId, item.verdict);
  }
  const states = new Map<string, PlanNodeState>();
  for (const item of feed) {
    if (item.kind !== "check") continue;
    /* Шаг пути — это slug ([a-z0-9-]{2,30}), то же правило держит сервер:
       слова учителя про «вне плана» сюда не попадают, и экранный текст в
       исходнике ленты не живёт. */
    const node = /^[a-z0-9-]{2,30}$/.test(item.planNode.trim()) ? item.planNode.trim() : "";
    if (node === "") continue;
    const verdict = verdicts.get(item.checkId);
    if (verdict === undefined) continue;
    // один и тот же шаг могут спрашивать дважды: решает последний вердикт
    states.set(node, verdict === "correct" ? "held" : "miss");
  }
  return states;
}
