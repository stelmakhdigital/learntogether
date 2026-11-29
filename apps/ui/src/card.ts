import type { AnswerRequest, LessonEvent } from "./api.ts";
import type { Key } from "./i18n.ts";

/**
 * Confidence is a stepped choice, not a slider: exactly the stops the design
 * names, sent as the number the server receives.
 */
export const CONFIDENCE_STOPS = [0, 30, 50, 70, 90, 100] as const;

/** The design's resting value: pre-chosen, so «ответить» needs only the answer. */
export const DEFAULT_CONFIDENCE: number = 70;

export type CheckOption = string;

export type CheckAnswer = {
  unknown: boolean;
  confidence: number;
  /** The option's own words when the answer named one. */
  option: string | null;
  /** Index in the shown order, when the answer was a choice. */
  chosen: number | null;
  text: string | null;
};

export type CheckVerdict = {
  status: "passed" | "not_yet";
  /** Raw server string — kept for the title and for codes the UI has no words for. */
  reason: string;
  reason_code?: string;
  reason_data?: { text?: string };
};

/** One check as the transcript shows it, with everything after its question. */
export type CheckCard = {
  id: string;
  kind: "choice" | "explain";
  stem: string;
  options: CheckOption[];
  answer: CheckAnswer | null;
  verdict: CheckVerdict | null;
  /** Open while the transcript holds no verdict for this check. */
  open: boolean;
  seq: number;
};

function fields(event: LessonEvent): Record<string, unknown> {
  return typeof event.payload === "object" && event.payload !== null ? (event.payload as Record<string, unknown>) : {};
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * Groups the transcript by check: the card is built where the check was asked
 * and carries its answer and verdict. Their feed rows are absorbed into the
 * card — the learner sees question, answer and outcome in one place (ui.md).
 */
export function buildChecks(events: readonly LessonEvent[]): { cards: CheckCard[]; absorbedEventIds: Set<string> } {
  const cards = new Map<string, CheckCard>();
  const absorbed = new Set<string>();

  for (const event of events) {
    const data = fields(event);
    const checkId = typeof data.check_id === "string" ? data.check_id : "";

    if (event.type === "check_opened" && checkId !== "") {
      const options = Array.isArray(data.options) ? data.options.filter((one): one is string => typeof one === "string") : [];
      cards.set(checkId, {
        id: checkId,
        kind: data.kind === "explain" ? "explain" : "choice",
        stem: optionalString(data.stem) ?? "",
        options,
        answer: null,
        verdict: null,
        open: true,
        seq: event.seq,
      });
      absorbed.add(event.id);
    } else if (event.type === "answer" && checkId !== "" && cards.has(checkId)) {
      cards.get(checkId)!.answer = {
        unknown: data.unknown === true,
        confidence: typeof data.confidence === "number" ? data.confidence : 0,
        option: optionalString(data.option),
        chosen: typeof data.chosen === "number" ? data.chosen : null,
        text: optionalString(data.text),
      };
      absorbed.add(event.id);
    } else if (event.type === "verdict" && checkId !== "" && cards.has(checkId)) {
      const card = cards.get(checkId)!;
      card.verdict = {
        status: data.status === "passed" ? "passed" : "not_yet",
        reason: optionalString(data.reason) ?? "",
        ...(() => {
          const code = optionalString(data.reason_code);
          return code === null ? {} : { reason_code: code };
        })(),
        ...(typeof data.reason_data === "object" && data.reason_data !== null
          ? { reason_data: data.reason_data as { text?: string } }
          : {}),
      };
      card.open = false;
      absorbed.add(event.id);
    }
  }

  return { cards: [...cards.values()], absorbedEventIds: absorbed };
}

/**
 * Where the card stands, from the transcript plus the outcome the server just
 * returned (which wins until the refetched transcript catches up).
 *
 * - form: still answerable.
 * - pending: sent, waiting for this very response.
 * - awaitingJudge: answered but open — the grader failed; B2 re-grades the
 *   same words, the card must let the learner ask for it again.
 * - closed: a verdict exists; passed and not_yet read it apart.
 */
export type CardPhase = "form" | "pending" | "awaitingJudge" | "passed" | "notYet";

export function cardPhase(card: CheckCard | null, pending: boolean, fresh: CheckVerdict | null): CardPhase {
  if (card === null) return "form";
  if (pending) return "pending";
  const verdict = fresh ?? card.verdict;
  if (verdict !== null) return verdict.status === "passed" ? "passed" : "notYet";
  if (card.answer !== null && card.open) return "awaitingJudge";
  return "form";
}

/** The caption of what the learner answered, in words the learner used. */
/**
 * The human line under a verdict, decided from the server's reason_code. The
 * screen owns the wording; the code `matched`/`reference_covered` needs no line
 * at all. An unknown code (server ahead of this dictionary) shows the raw
 * reason rather than inventing a translation.
 */
export function verdictReason(
  verdict: CheckVerdict,
): { kind: "none" } | { kind: "key"; key: Key } | { kind: "raw"; text: string } {
  switch (verdict.reason_code) {
    case "matched":
    case "reference_covered":
      return { kind: "none" };
    case "mismatched":
      return { kind: "key", key: "card.reason.mismatched" };
    case "unknown_admitted":
      return { kind: "key", key: "card.reason.unknown" };
    case "reference_item":
      // The grader only echoed the reference; the words here are the screen's.
      return { kind: "key", key: "card.reason.reference-item" };
    case "no_answer":
      return { kind: "key", key: "card.reason.no_answer" };
    case "judge_note":
      return { kind: "raw", text: verdict.reason_data?.text ?? verdict.reason };
    default:
      return verdict.reason === "" ? { kind: "none" } : { kind: "raw", text: verdict.reason };
  }
}

export function answeredWords(
  answer: CheckAnswer,
  keys: { unknown: Key; option: Key; choice: Key },
): { key?: Key; params?: Record<string, string | number>; words?: string } {
  if (answer.unknown) return { key: keys.unknown };
  if (answer.text !== null) return { words: answer.text };
  if (answer.option !== null) return { words: answer.option };
  if (answer.chosen !== null) return { key: keys.choice, params: { n: answer.chosen + 1 } };
  return { key: keys.option };
}

/**
 * What the card posts. «Не знаю» is honest: unknown with zero confidence, no
 * chosen option and no free text — the server records it as its own answer.
 */
export function answerRequest(input: {
  kind: "choice" | "explain";
  chosen: number | null;
  text: string;
  reasoning: string;
  confidence: number;
  unknown: boolean;
}): AnswerRequest {
  const reasoning = input.reasoning.trim();
  const base: AnswerRequest = input.unknown
    ? { unknown: true, confidence: 0 }
    : { confidence: input.confidence, ...(input.kind === "choice" ? { chosen: input.chosen ?? 0 } : { text: input.text }) };
  return reasoning === "" ? base : { ...base, reasoning };
}

/** Whether the refusal belongs to the grader, not to the learner or the form. */
export function isJudgeCode(code: string | null): boolean {
  return code !== null && code.startsWith("judge_");
}
