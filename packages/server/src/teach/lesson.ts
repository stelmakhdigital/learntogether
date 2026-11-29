import {
  appendEvent,
  getCheck,
  lastAnswerOf,
  openCheckOf,
  recordAnswer,
  recordSelfExplanation,
  recordVerdict,
  RefusedError,
  verdictOf,
  viewOf,
  type AnswerResult,
  type CheckView,
  type Db,
} from "@lth/data";
import type { Clock, Verdict, VerdictWire } from "@lth/domain";
import { MODEL_FIELD_LIMITS, verdictWire } from "@lth/domain";
import type { Transport, Usage } from "@lth/models";
import { gradeAnswer } from "./judge.ts";
import { lessonFactsAndState, teacherPrompt, TRANSCRIPT_CAP, type Prompt } from "./prompt.ts";
import { runTurn, type TurnEvent, type TurnOutcome } from "./turn.ts";
import { capField, toolJournal, toolJournalCount } from "./tools.ts";

/** A turn of the teacher: what it said, what it called, what it cost. */
export async function teacherTurn(
  db: Db,
  input: { sessionId: string; transport: Transport; now?: Clock; signal?: AbortSignal; onEvent?: (event: TurnEvent) => void },
): Promise<TurnOutcome & Prompt["events"]> {
  const prompt = teacherPrompt(db, input.sessionId);
  const outcome = await runTurn(db, {
    sessionId: input.sessionId,
    transport: input.transport,
    messages: prompt.messages,
    ...(input.now ? { now: input.now } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.onEvent ? { onEvent: input.onEvent } : {}),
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
  /** Open while the check waits for a verdict; the screen keeps the answer visible. */
  check: CheckView | null;
  usage: Usage | null;
  /** Set when the request body carried words the server did not take (M-12). */
  notice?: string;
};

/**
 * Record a verdict; when a concurrent retry closed the check first, the verdict
 * already on the record wins — the caller gets it instead of a 500, so two
 * «grade again» clicks cannot hurt the lesson.
 */
function closeVerdict(
  db: Db,
  checkId: string,
  verdict: Verdict,
  graded: { detail: string | null; counts: { items: number; echoes: number } | null },
  now?: Clock,
): VerdictWire {
  try {
    recordVerdict(db, {
      checkId,
      status: verdict.status,
      reason: verdict.reason,
      ...(graded.detail === null ? {} : { detail: graded.detail }),
      ...(graded.counts === null ? {} : { detailCounts: graded.counts }),
      ...(now ? { now } : {}),
    });
  } catch (error) {
    if (error instanceof RefusedError && error.code === "check_closed") {
      const recorded = verdictOf(db, checkId);
      if (recorded !== null) return verdictWire(recorded);
    }
    throw error;
  }
  return verdictWire(verdict);
}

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
  if (open === null) return { ok: false, code: "check_not_open", hint: "открытой проверки нет: дождись нового вопроса учителя, свободные слова — в /say" };

  // A dead grader must not lock the lesson. An explain that is answered but
  // still without a verdict is re-graded from the recorded words (M-12: the
  // answer stands exactly as it was said, so the retry must not record a
  // second one); whatever the caller sends in the body now is not an answer
  // to this check — free words belong to /say.
  if (open.kind === "explain" && open.answered_at !== null && verdictOf(db, open.id) === null) {
    if (input.transport === undefined) {
      return {
        ok: false,
        code: "judge_unavailable",
        hint: "модель не настроена: свободный ответ некому оценить, проверка осталась открытой",
      };
    }
    const stored = lastAnswerOf(db, open.id);
    if (stored === null) {
      return { ok: false, code: "answer_missing", hint: "записанного ответа не нашлось: проверка осталась открытой" };
    }
    let retried;
    try {
      retried = await gradeAnswer(input.transport, {
        stem: open.stem,
        reference: open.reference ?? "",
        answer: stored.text ?? "",
      });
    } catch (error) {
      return {
        ok: false,
        code: "judge_failed",
        hint: `оценщик не ответил: ${error instanceof Error ? error.message : String(error)}; ответ записан, проверка осталась открытой`,
      };
    }
    if (!retried.ok) return retried;
    // M-11: «how I reasoned» is the learner's own words, not a second answer —
    // a retry body may carry it, and it is recorded even though the answer is not.
    if (input.reasoning !== undefined && input.reasoning.trim() !== "") {
      recordSelfExplanation(db, {
        sessionId: input.sessionId,
        text: input.reasoning,
        ...(input.now ? { now: input.now } : {}),
      });
    }
    // M-12: the words graded are the ones recorded; anything else the body
    // carried is said out loud to be ignored, not ignored in silence.
    const redo = input.text !== undefined || input.chosen !== undefined || input.unknown === true;
    const verdict = closeVerdict(db, open.id, retried.verdict, retried, input.now);
    const after = openCheckOf(db, input.sessionId);
    return {
      answerId: stored.id,
      verdict,
      check: after === null ? null : viewOf(db, after),
      usage: retried.usage,
      ...(redo
        ? { notice: "ответ был записан раньше; новые слова запроса не приняты — свободные реплики идут в /say" }
        : {}),
    };
  }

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
  let verdict: AnswerResult["verdict"] = result.verdict;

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
    verdict = closeVerdict(db, open.id, graded.verdict, graded, input.now);
  }

  const next = openCheckOf(db, input.sessionId);
  return {
    answerId: result.answerId,
    verdict,
    check: next === null ? null : viewOf(db, next),
    usage,
  };
}

/** How much a learner is allowed to say at once. Named here, tested below. */
export const SAY_LIMIT = 4000;

/** The same ceiling for an answer and for «how I reasoned» (N1, tested by the /answer route). */
export const ANSWER_TEXT_LIMIT = 4000;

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
 * The argument fields a screen may see, by tool. The call log stores what the
 * model asked for verbatim — including a check's correct index and reference —
 * so the wire to the learner repeats only these names; anything unnamed here
 * shows up as nothing.
 */
const SCREEN_ARG_KEYS: Record<string, readonly string[]> = {
  set_phase: ["to", "reason"],
  goal_set: ["aim", "readyWhen"],
  plan_add: ["title", "why", "readyWhen", "parentId"],
  step_open: ["planNodeId"],
  check_ask: ["kind", "stem"], // plus the number of options, never their texts or the key
  step_accept: ["stepId"],
  probe_record: ["observations"],
  node_record: ["text", "dependsOn", "isRoot", "originStepId"],
  contradiction_open: ["claimId", "againstClaimId", "evidence"],
  contradiction_resolve: ["contradictionId", "outcome"],
  graph_lookup: ["limit"],
  graph_search: ["q", "limit"],
};

function screenArgs(name: string, args: unknown): Record<string, unknown> {
  const given = typeof args === "object" && args !== null ? (args as Record<string, unknown>) : {};
  const shown: Record<string, unknown> = {};
  for (const key of SCREEN_ARG_KEYS[name] ?? []) {
    if (given[key] !== undefined) shown[key] = given[key];
  }
  if (name === "check_ask" && Array.isArray(given.options)) shown.options = given.options.length;
  // The model may ramble a search line; the journal repeats it only under the
  // same ceiling the tool itself obeys (MODEL_FIELD_LIMITS.q).
  if (name === "graph_search" && typeof shown.q === "string") shown.q = capField(shown.q, MODEL_FIELD_LIMITS.q);
  return shown;
}

/**
 * The lesson as a person inspects it: the same facts the teacher was given, the
 * service calls with their refusals, and how much of the transcript a turn saw.
 * Neither the key nor the reference is in here: call arguments pass the
 * whitelist above, and the test on the actual /journal body holds that.
 */
export function lessonJournal(db: Db, sessionId: string, limit = 50): Record<string, unknown> {
  const facts = lessonFactsAndState(db, sessionId);
  return {
    facts: facts.lines,
    // The same numbers the prose speaks of, so the screen builds its own line
    // from an i18n template instead of printing the block written for a model.
    state: facts.state,
    calls: toolJournal(db, sessionId, limit).map((row) => ({
      name: row.name,
      args: screenArgs(row.name, row.args),
      denial: row.denial,
      created_at: row.created_at,
    })),
    calls_total: toolJournalCount(db, sessionId),
    limit,
    transcript_cap: TRANSCRIPT_CAP,
    // The composer must name its limit before refusing, so the journal says it.
    say_limit: SAY_LIMIT,
  };
}
