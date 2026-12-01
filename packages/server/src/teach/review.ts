import {
  appendEvent,
  freshSession,
  getCard,
  getNode,
  recordCardResult,
  reviewNode,
  type Db,
} from "@lth/data";
import {
  DEFAULT_FSRS_SETTINGS,
  capField,
  MODEL_FIELD_LIMITS,
  parseEvaluatorVerdict,
  type Clock,
  type Verdict,
} from "@lth/domain";
import type { Transport } from "@lth/models";

/** One session carries every review verdict: the transcript of repetitions
 * is one narrative, not one per card. The title is data; the UI names it. */
export const REVIEWS_TITLE = "повторения";

export function reviewSession(db: Db): string {
  const row = db.prepare("select id from session where title = ? limit 1").get(REVIEWS_TITLE) as
    | { id: string }
    | undefined;
  return row?.id ?? freshSession(db, REVIEWS_TITLE).id;
}

export type ReviewOutcome =
  | { ok: true; verdict: string; why: string }
  | { ok: false; status: 400 | 404 | 503; error: string };

/** A review is a free check against the card's points, graded by the same
 * evaluator over the same transport. The verdict moves the node — the card
 * is a window onto the node's schedule, not a second schedule (M-13). */
export async function answerReview(
  db: Db,
  cardId: string,
  answer: string,
  evaluator: Transport,
  meta?: { confidence?: number; now?: Clock },
): Promise<ReviewOutcome> {
  const card = getCard(db, cardId);
  if (card === undefined) return { ok: false, status: 404, error: "нет такой карточки" };
  if (answer.trim() === "") return { ok: false, status: 400, error: "нужен текст ответа" };
  const node = getNode(db, card.node_id);
  if (node === undefined) return { ok: false, status: 404, error: "узел карчки пропал" };

  const sessionId = reviewSession(db);
  const reply = await evaluator.chat({
    messages: [
      {
        role: "system",
        content:
          'Ты оценщик ответа ученика. Сопоставь ответ с пунктами. Ответь строго JSON вида {"ok": true|false, "why": "одно предложение"} — ок только если покрыты все пункты.',
      },
      {
        role: "user",
        content: `Вопрос: ${card.cue}\nПункты: ${card.points.join("; ")}\nОтвет ученика: ${answer}`,
      },
    ],
  });
  const parsed = parseEvaluatorVerdict(reply.text);
  if (parsed === undefined) {
    appendEvent(db, {
      sessionId,
      type: "tool_failed",
      actor: "server",
      payload: { tool: "evaluator", why: "оценщик ответил не-JSON", card_id: cardId },
    });
    return { ok: false, status: 503, error: "оценщик ответил непонятно, карточка осталась в очереди" };
  }
  const verdict: Verdict = parsed.verdict;
  appendEvent(db, {
    sessionId,
    type: "say",
    actor: "learner",
    payload: { text: capField(answer, MODEL_FIELD_LIMITS.reference) },
  });
  appendEvent(db, {
    sessionId,
    type: "verdict",
    actor: "server",
    payload: {
      card_id: cardId,
      node_id: card.node_id,
      verdict,
      ...(parsed.why === "" ? {} : { why: parsed.why }),
      ...(meta?.confidence === undefined ? {} : { confidence: meta.confidence }),
    },
  });
  reviewNode(db, card.node_id, verdict, DEFAULT_FSRS_SETTINGS, meta?.now);
  recordCardResult(db, cardId, verdict);
  return { ok: true, verdict, why: parsed.why };
}
