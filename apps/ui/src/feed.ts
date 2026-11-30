import type { LessonEvent } from "./api.ts";
import { verdictReason, type CheckVerdict } from "./card.ts";
import type { Key } from "./i18n.ts";

/** Records rendered at a time; older ones wait behind the show-more button. */
export const FEED_PAGE = 100;

/** One fetch from the server, pinned to the cap of GET /events (tested). */
export const FEED_MAX = 500;

/** A teacher line longer than this folds behind a <details> (M: long speech). */
export const LONG_SPEECH = 1200;

/** The fold preview is one glance long; the whole line lives under the summary. */
export const FEED_PREVIEW_MAX = 160;

/** A server line the screen quotes (a verdict reason it cannot name) stops here. */
export const FEED_QUOTE_MAX = 120;

/**
 * Trim to one line: the ellipsis says text was cut, the full words stay
 * where they belong for a quote the learner did not write — in the title.
 * Counts code points, not UTF-16 units: a cut must not split a surrogate
 * pair, or a stray half-glyph lands in the screen reader's text.
 */
// Graphemes, not code points: a ZWJ family (👨‍👩‍👧) must survive the cut whole.
// Intl.Segmenter is in every target runtime (node 22, evergreen browsers).
const graphemes = new Intl.Segmenter("und", { granularity: "grapheme" });

export function clip(text: string, max: number): string {
  const chars = [...graphemes.segment(text)];
  return chars.length <= max ? text : chars.slice(0, max).map((g) => g.segment).join("").trimEnd() + "…";
}

/** The composer shows its counter only once this many characters are left. */
export const COUNTER_TAIL = 200;

/** How often an open lesson quietly asks the server whether the lesson moved. */
export const CATCH_UP_MS = 4000;

/**
 * A catch-up poll runs only when it cannot step on the learner: not while this
 * screen streams a turn, not while a say is in flight, not while the tab is
 * hidden — the poll exists for the window that is actually watching.
 */
export function pollDue(input: { speaking: boolean; sending: boolean; hidden: boolean }): boolean {
  return !input.speaking && !input.sending && !input.hidden;
}

/** How many records a page shows: never less than a page, never more than all. */
export function windowOf(total: number, pages: number): { start: number; shown: number } {
  const shown = Math.min(total, Math.max(FEED_PAGE, pages * FEED_PAGE));
  return { start: total - shown, shown };
}

/** The tail the feed renders, and how many older records stay hidden. */
export function visibleEvents<T>(events: readonly T[], pages: number): { hidden: number; items: T[] } {
  const { start, shown } = windowOf(events.length, pages);
  return { hidden: start, items: events.slice(start, start + shown) };
}

/** Reads a payload the way the server wrote it: an object, or nothing. */
export function payloadOf(event: Pick<LessonEvent, "payload">): Record<string, unknown> {
  return typeof event.payload === "object" && event.payload !== null ? (event.payload as Record<string, unknown>) : {};
}

export function payloadText(event: Pick<LessonEvent, "payload">): string {
  const text = payloadOf(event).text;
  return typeof text === "string" ? text : "";
}

/**
 * The teacher writes in markdown; the feed is plain text, so the markup stars
 * are noise — and a preview cut mid-phrase leaves them unclosed. Only `**`
 * goes; a lone star stays, it may be the teacher's own.
 * Fact, not a promise: this covers stars only. Other syntax the parser does
 * not claim (~~strike~~, [links](…), images) still reaches the fold preview
 * as the author's characters — that belongs to the parser, not to a strip.
 */
export function stripEmphasis(text: string): string {
  return text.replaceAll("**", "");
}

/**
 * Ids on the screen: no more than seven leading characters + «…», the full one
 * lives in the title. A uuid is neither clickable nor checkable for a learner;
 * it is evidence, and evidence belongs in a title, not in the reader's way.
 */
const ID_TEXT = /(?:[a-z]+_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export function idParts(line: string): (string | { full: string; short: string })[] {
  const parts: (string | { full: string; short: string })[] = [];
  let last = 0;
  for (const match of line.matchAll(ID_TEXT)) {
    const start = match.index ?? 0;
    if (start > last) parts.push(line.slice(last, start));
    parts.push({ full: match[0], short: `${match[0].slice(0, 7)}…` });
    last = start + match[0].length;
  }
  if (last < line.length) parts.push(line.slice(last));
  return parts;
}

/**
 * The check the learner has not been given a verdict for. It is read from the
 * transcript rather than guessed: an answered-but-ungraded check stays open.
 */
export function openCheckId(events: readonly Pick<LessonEvent, "type" | "payload">[]): string | null {
  let open: string | null = null;
  for (const event of events) {
    const checkId = payloadOf(event).check_id;
    const id = typeof checkId === "string" ? checkId : "";
    if (event.type === "check_opened") open = id;
    else if (event.type === "verdict" && id !== "" && id === open) open = null;
  }
  return open;
}

/** Server events that are neither speech nor a check, by their transcript type. */
export const NOTE_LABELS: Record<string, Key> = {
  plan_node: "feed.note.plan_node",
  goal: "feed.note.goal",
  phase: "feed.note.phase",
  step_opened: "feed.note.step_opened",
  step_accepted: "feed.note.step_accepted",
  claim: "feed.note.claim",
  review: "feed.note.review",
  review_skipped: "feed.note.review_skipped",
  probe: "feed.note.probe",
  limit_hit: "feed.note.limit_hit",
  contradiction_opened: "feed.note.contradiction",
  contradiction_resolved: "feed.note.contradiction",
  turn_stopped: "feed.note.turn_stopped",
};

export function foldsSpeech(length: number): boolean {
  return length > LONG_SPEECH;
}

/** `(key, params) => string`, the shape every screen passes as `t`. */
export type Translate = (key: Key, params?: Record<string, string | number>) => string;

/**
 * Days a review is set for, read the way the server wrote it. A payload that
 * does not name a number names no term: the line then says so instead of
 * inventing «today» or quoting a bare code at the learner.
 */
export function reviewIntervalDays(event: Pick<LessonEvent, "type" | "payload">): number | null {
  const days = payloadOf(event).interval_days;
  return typeof days === "number" && Number.isFinite(days) && days >= 0 ? Math.round(days) : null;
}

/**
 * Why the server wrote a verdict but left the node's date alone, read the way
 * the server wrote it: a non-blank string, or nothing. The `reason` is the
 * server's own readable code, not the screen's word — a code we renamed would
 * be our claim, not the server's — so it is quoted, clamped like every other
 * server line the screen quotes. A payload that names no reason gets no reason:
 * the honest line then says the date did not move, and stops there.
 */
export function reviewSkipReason(event: Pick<LessonEvent, "type" | "payload">): string | null {
  const reason = payloadOf(event).reason;
  if (typeof reason !== "string" || reason.trim() === "") return null;
  return clip(reason.trim(), FEED_QUOTE_MAX);
}

/**
 * The caption of a server note. A known type speaks the screen's dictionary;
 * the review line also names the term the scheduler chose, because «a review
 * happened» without a date is a fact the learner cannot act on, and the skip
 * line names the server's reason, because «the date did not move» without a
 * why reads like a bug. An unknown type still shows its own code — a label we
 * guessed would be a lie.
 */
export function noteLabel(event: Pick<LessonEvent, "type" | "payload">, t: Translate): string {
  const key = NOTE_LABELS[event.type];
  if (key === undefined) return event.type;
  if (event.type === "review") {
    const days = reviewIntervalDays(event);
    return days === null ? t("feed.note.review.nodays") : t(key, { days });
  }
  if (event.type === "review_skipped") {
    const reason = reviewSkipReason(event);
    return reason === null ? t("feed.note.review_skipped.noreason") : t(key, { reason });
  }
  return t(key);
}

/**
 * The verdict row's own words, decided the way the card decides them
 * (card.ts owns the wording): a known reason_code speaks the screen's
 * dictionary; the grader's text (judge_note) or a code this screen has not
 * met is a clamped quote — raw server text is no decoration, the whole line
 * and the code wait in the title. Silence stays silence. The server's
 * passed/not_yet travels along: the row reads its fact from here, once.
 */
export function verdictQuote(payload: Record<string, unknown>): {
  passed: boolean;
} & (
  | { kind: "none" }
  | { kind: "key"; key: Key }
  | { kind: "raw"; text: string; full: string; code: string | null }
) {
  const code = typeof payload.reason_code === "string" ? payload.reason_code : null;
  const data =
    typeof payload.reason_data === "object" && payload.reason_data !== null
      ? (payload.reason_data as { text?: string })
      : undefined;
  const verdict: CheckVerdict = {
    status: payload.status === "passed" ? "passed" : "not_yet",
    reason: typeof payload.reason === "string" ? payload.reason : "",
    ...(code === null ? {} : { reason_code: code }),
    ...(data === undefined ? {} : { reason_data: data }),
  };
  const passed = verdict.status === "passed";
  const line = verdictReason(verdict);
  if (line.kind !== "raw") return { passed, ...line };
  if (line.text === "") return { passed, kind: "none" };
  return { passed, kind: "raw", text: clip(line.text, FEED_QUOTE_MAX), full: line.text, code };
}

export function showCounter(length: number, limit: number): boolean {
  return limit - length <= COUNTER_TAIL;
}
