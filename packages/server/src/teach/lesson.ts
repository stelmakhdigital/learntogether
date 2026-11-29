import {
  appendEvent,
  getCheck,
  openCheckOf,
  recordAnswer,
  recordSelfExplanation,
  recordVerdict,
  RefusedError,
  viewOf,
  type AnswerResult,
  type CheckView,
  type Db,
} from "@lth/data";
import type { Clock } from "@lth/domain";
import type { Transport, Usage } from "@lth/models";
import { gradeAnswer } from "./judge.ts";
import { lessonFacts, teacherPrompt, TRANSCRIPT_CAP, type Prompt } from "./prompt.ts";
import { runTurn, type TurnOutcome } from "./turn.ts";
import { toolJournal } from "./tools.ts";

/** A turn of the teacher: what it said, what it called, what it cost. */
export async function teacherTurn(
  db: Db,
  input: { sessionId: string; transport: Transport; now?: Clock },
): Promise<TurnOutcome & Prompt["events"]> {
  const prompt = teacherPrompt(db, input.sessionId);
  const outcome = await runTurn(db, {
    sessionId: input.sessionId,
    transport: input.transport,
    messages: prompt.messages,
    ...(input.now ? { now: input.now } : {}),
  });
  return { ...outcome, ...prompt.events };
}

export type AnswerRequest = {
  sessionId: string;
  chosen?: number;
  text?: string;
  unknown?: boolean;
  confidence: number;
  /** «Как я рассуждал» (M-11) — the learner's words, kept apart from the answer. */
  reasoning?: string;
  now?: Clock;
};

export type AnswerOutcome = {
  answerId: string;
  verdict: AnswerResult["verdict"];
  /** The check still open after this answer (a retry the teacher asked for), if any. */
  check: CheckView | null;
  /** A free answer the grader could not decide: the check is open without a verdict. */
  waitingForVerdict: boolean;
  usage: Usage | null;
};

/**
 * The learner's answer. Only the server writes it — a model has no tool for it,
 * so praise cannot be manufactured out of a wish. A free answer goes to the
 * grader in the same call; if the grader stays silent, the check stays open and
 * the caller is told so rather than being handed an invented verdict.
 */
export async function submitAnswer(
  db: Db,
  input: AnswerRequest & { transport?: Transport },
): Promise<AnswerOutcome | { ok: false; code: string; hint: string }> {
  const open = openCheckOf(db, input.sessionId);
  if (open === null) return { ok: false, code: "check_not_open", hint: "открытой проверки нет: учитель ещё не спросил" };

  let result: AnswerResult;
  try {
    result = recordAnswer(db, {
      checkId: open.id,
      ...(input.chosen === undefined ? {} : { chosen: input.chosen }),
      ...(input.text === undefined ? {} : { text: input.text }),
      ...(input.unknown === undefined ? {} : { unknown: input.unknown }),
      confidence: input.confidence,
      ...(input.now ? { now: input.now } : {}),
    });
  } catch (error) {
    if (error instanceof RefusedError) return { ok: false, code: error.code, hint: error.message };
    throw error;
  }

  if (input.reasoning !== undefined && input.reasoning.trim() !== "") {
    // M-11: the reasoning belongs to the learner and is recorded as such.
    recordSelfExplanation(db, {
      sessionId: input.sessionId,
      text: input.reasoning,
      ...(input.now ? { now: input.now } : {}),
    });
  }

  let usage: Usage | null = null;
  let verdict = result.verdict;

  if (result.needsJudge) {
    const check = getCheck(db, open.id);
    if (input.transport === undefined) {
      return {
        ok: false,
        code: "judge_unavailable",
        hint: "модель не настроена: свободный ответ некому оценить, проверка осталась открытой",
      };
    }
    let graded;
    try {
      graded = await gradeAnswer(input.transport, {
        stem: check?.stem ?? open.stem,
        reference: check?.reference ?? "",
        answer: input.text ?? "",
      });
    } catch (error) {
      // The answer is already recorded and stays recorded; the verdict is simply
      // not there, and the screen is told so instead of a half-written 500.
      return {
        ok: false,
        code: "judge_failed",
        hint: `оценщик не ответил: ${error instanceof Error ? error.message : String(error)}; ответ записан, проверка осталась открытой`,
      };
    }
    if (!graded.ok) return { ok: false, code: graded.code, hint: graded.hint };
    usage = graded.usage;
    verdict = graded.verdict;
    recordVerdict(db, {
      checkId: open.id,
      status: graded.verdict.status,
      reason: graded.verdict.reason,
      ...(input.now ? { now: input.now } : {}),
    });
  }

  const next = openCheckOf(db, input.sessionId);
  return {
    answerId: result.answerId,
    verdict,
    check: next === null ? null : viewOf(db, next),
    waitingForVerdict: next !== null && next.id === open.id && verdict === null,
    usage,
  };
}

/** How much a learner is allowed to say at once. Named here, tested below. */
export const SAY_LIMIT = 4000;

/**
 * The learner says something that is not an answer to a check — in the probing
 * phase that is most of what they say. It is recorded as speech, never as a
 * verdict: what a sentence means for the plan is the teacher's business and the
 * check's, not this route's.
 */
export function learnerSays(db: Db, input: { sessionId: string; text: string; now?: Clock }): { seq: number } {
  const text = input.text.trim();
  if (text === "") throw new RefusedError("say_empty", "пустую реплику записывать нечего");
  if (text.length > SAY_LIMIT) throw new RefusedError("say_too_long", `реплика длиннее ${SAY_LIMIT} знаков`);

  const event = appendEvent(db, {
    sessionId: input.sessionId,
    type: "say",
    actor: "learner",
    payload: { text },
    ...(input.now ? { now: input.now } : {}),
  });
  return { seq: event.seq };
}

/**
 * The lesson as a person inspects it: the same facts the teacher was given, the
 * service calls with their refusals, and how much of the transcript a turn saw.
 * Neither the key nor the reference is in here.
 */
export function lessonJournal(db: Db, sessionId: string, limit = 50): Record<string, unknown> {
  const total = toolJournal(db, sessionId, 100_000).length;
  return {
    facts: lessonFacts(db, sessionId),
    calls: toolJournal(db, sessionId, limit),
    calls_total: total,
    limit,
    transcript_cap: TRANSCRIPT_CAP,
    // The composer must name its limit before refusing, so the journal says it.
    say_limit: SAY_LIMIT,
  };
}
