import { LEAK_MIN_TOKENS, longestSharedTokenRun, newId, optionOrder, systemClock, verdictForChoice, verdictWire, wordsKey, type Clock, type VerdictWire } from "@lth/domain";
import { createHash } from "node:crypto";
import { RefusedError } from "../errors.ts";
import type { Db } from "../db.ts";
import { appendEvent } from "./events.ts";
import { rescheduleOnVerdict } from "./reviews.ts";

export type CheckKind = "choice" | "explain";

export type StoredCheck = {
  id: string;
  session_id: string;
  step_id: string;
  kind: CheckKind;
  stem: string;
  correct_choice: number | null;
  reference: string | null;
  reference_hash: string | null;
  /**
   * The node this check is about, when the teacher named one (M-16: a
   * repetition is an ordinary check that named its node). Null means «the
   * check is not about one particular node» — every step check and every
   * pre-migration row lives like that.
   */
  claim_id: string | null;
  created_at: string;
  answered_at: string | null;
  closed_at: string | null;
};

/** What the window is allowed to see: never the key, never the reference. */
/** Card ceiling: the answer card is arrow-navigated, so a longer list is a bad question, not a UI problem. */
export const MAX_CHOICE_OPTIONS = 8;

/** Ceiling for the grader's detail: the teacher's transcript line is not a
 * place where the grader gets to monologue. Server-side only — never a wire. */
export const VERDICT_DETAIL_LIMIT = 600;

export type CheckView = { id: string; kind: CheckKind; stem: string; options: string[] };

export type AnswerInput = {
  checkId: string;
  chosen?: number;
  text?: string;
  unknown?: boolean;
  confidence: number;
  now?: Clock;
};

export type AnswerResult = {
  answerId: string;
  verdict: VerdictWire | null;
  needsJudge: boolean;
};

const SELECT = `select id, session_id, step_id, kind, stem, correct_choice, reference, reference_hash, claim_id,
  created_at, answered_at, closed_at from "check"`;

function hash(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

export function getCheck(db: Db, id: string): StoredCheck | null {
  return (db.prepare(`${SELECT} where id = ?`).get(id) as StoredCheck | undefined) ?? null;
}

export function openCheckOf(db: Db, sessionId: string): StoredCheck | null {
  return (db.prepare(`${SELECT} where session_id = ? and closed_at is null order by created_at limit 1`).get(sessionId) as
    | StoredCheck
    | undefined) ?? null;
}

/** Presentation order of the stored options, derived from the check id (M-04). */
export function viewOf(db: Db, check: StoredCheck): CheckView {
  if (check.kind === "explain") return { id: check.id, kind: check.kind, stem: check.stem, options: [] };
  const stored = db
    .prepare("select position, text from check_option where check_id = ? order by position")
    .all(check.id) as { position: number; text: string }[];
  const order = optionOrder(check.id, stored.length);
  return { id: check.id, kind: check.kind, stem: check.stem, options: order.map((index) => stored[index]!.text) };
}

/**
 * Opens a check with its key or reference already stored (M-03, M-05). There is
 * no method here that changes either afterwards, and the partial unique index
 * makes a second open check impossible even if this code forgot to look.
 *
 * `claimId` names the node the check is about (M-16): the verdict will
 * reschedule that node, so a repetition does not have to give birth to a copy
 * of what the learner already holds. An unknown id is refused; and a question
 * that quotes the node itself is refused too — a check that repeats the node's
 * words asks nothing (`check_leaks_claim`, the leak rule of the stage).
 */
export function openCheck(
  db: Db,
  input: {
    sessionId: string;
    stepId: string;
    kind: CheckKind;
    stem: string;
    options?: string[];
    correct?: number;
    reference?: string;
    claimId?: string;
    now?: Clock;
  },
): { check: StoredCheck; view: CheckView } {
  const now = (input.now ?? systemClock)().toISOString();
  const id = newId("chk");

  return db.transaction(() => {
    if (input.stem.trim() === "") throw new RefusedError("check_stem_missing", "у проверки должен быть вопрос");
    const step = db.prepare("select status from step where id = ? and session_id = ?").get(input.stepId, input.sessionId) as
      | { status: string }
      | undefined;
    if (!step) throw new RefusedError("step_missing", `шага ${input.stepId} в этом уроке нет`);
    if (step.status !== "open") throw new RefusedError("step_not_open", `шаг ${input.stepId} уже ${step.status}`);
    if (openCheckOf(db, input.sessionId)) {
      throw new RefusedError("check_already_open", "ученик ещё отвечает на предыдущую проверку");
    }

    if (input.claimId !== undefined) {
      // The graph is one, not per lesson: the queue offers nodes of past
      // lessons too, and a repetition of an old node is the point of naming it.
      const named = db.prepare("select text from claim where id = ?").get(input.claimId) as { text: string } | undefined;
      if (!named) throw new RefusedError("claim_missing", `узла ${input.claimId} в графе нет: возьми id из очереди повторения`);
      // Both sides are already question-sized (stem ≤ MODEL_FIELD_LIMITS.stem, node text
      // ≤ MODEL_FIELD_LIMITS.text), so the token LCS stays in the thousands of cells.
      const shared = longestSharedTokenRun(wordsKey(input.stem), wordsKey(named.text));
      if (shared >= LEAK_MIN_TOKENS) {
        throw new RefusedError(
          "check_leaks_claim",
          `вопрос повторяет сам узел ${input.claimId}: ${shared} слов подряд его текстом. Спроси своими словами, а не цитатой`,
        );
      }
    }

    let correctChoice: number | null = null;
    let reference: string | null = null;
    const options: string[] = [];

    if (input.kind === "choice") {
      options.push(...(input.options ?? []).map((text) => text.trim()).filter((text) => text !== ""));
      if (options.length < 2) throw new RefusedError("check_needs_options", "у проверки с выбором нужно два варианта");
      // The list is never silently trimmed: the key is a position in the
      // model's own list, and a dropped option would eat the key (class B3).
      if (options.length > MAX_CHOICE_OPTIONS) {
        throw new RefusedError("check_too_many_options", `вариантов нужно от 2 до ${MAX_CHOICE_OPTIONS} — перезапроси короче`);
      }
      if (input.correct === undefined || !Number.isInteger(input.correct) || input.correct < 0 || input.correct >= options.length) {
        throw new RefusedError("check_key_missing", "проверка с выбором обязана знать правильный вариант");
      }
      correctChoice = input.correct;
    } else {
      if (!input.reference || input.reference.trim() === "") {
        throw new RefusedError("check_reference_missing", "проверка со свободным ответом обязана иметь эталон");
      }
      reference = input.reference.trim();
    }

    db.prepare(
      `insert into "check" (id, session_id, step_id, kind, stem, correct_choice, reference, reference_hash, claim_id, created_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.sessionId,
      input.stepId,
      input.kind,
      input.stem.trim(),
      correctChoice,
      reference,
      reference === null ? null : hash(reference),
      input.claimId ?? null,
      now,
    );

    options.forEach((text, position) => {
      db.prepare("insert into check_option (check_id, position, text) values (?, ?, ?)").run(id, position, text);
    });

    const check = getCheck(db, id)!;
    const shown = viewOf(db, check);
    appendEvent(db, {
      sessionId: input.sessionId,
      type: "check_opened",
      actor: "teacher",
      // Options in the order the learner sees them: the card needs their texts,
      // and the key/reference stay in the row, not in this payload (M-04/M-05).
      // `claim_id` stays in the row too: the payload is the contract screen reads,
      // and it names the node nowhere — the node is the check's fact, not the
      // learner's. (M-16: the reschedule reads the row, not the journal.)
      payload: { check_id: id, step_id: input.stepId, kind: input.kind, stem: check.stem, options: shown.options },
      ...(input.now ? { now: input.now } : {}),
    });
    return { check, view: viewOf(db, check) };
  })();
}

/**
 * Records the learner's answer as it came (M-12) and decides a choice answer
 * against the stored key. A free answer waits for the grader: the check stays
 * open until a verdict exists.
 */
export function recordAnswer(db: Db, input: AnswerInput): AnswerResult {
  const check = getCheck(db, input.checkId);
  if (!check) throw new RefusedError("check_missing", `проверки ${input.checkId} нет`);
  if (check.closed_at !== null) throw new RefusedError("check_closed", "на эту проверку уже есть вердикт");
  if (check.answered_at !== null) throw new RefusedError("check_answered", "на эту проверку уже отвечали");

  const unknown = input.unknown ?? false;
  if (!unknown) {
    if (check.kind === "choice") {
      const chosen = input.chosen;
      if (chosen === undefined || !Number.isInteger(chosen) || chosen < 0) {
        throw new RefusedError("answer_choice_missing", "нужно выбрать вариант или признать, что ответа нет");
      }
      const count = (db.prepare("select count(*) as n from check_option where check_id = ?").get(check.id) as { n: number }).n;
      if (chosen >= count) throw new RefusedError("answer_choice_out_of_range", `варианта ${chosen} в проверке нет`);
    } else if (!input.text || input.text.trim() === "") {
      throw new RefusedError("answer_text_missing", "нужно написать ответ или признать, что ответа нет");
    }
  }

  const now = (input.now ?? systemClock)().toISOString();
  const answerId = newId("ans");

  return db.transaction(() => {
    const storedChoice =
      check.kind === "choice" && !unknown && input.chosen !== undefined ? optionOrder(check.id, optionCount(db, check.id))[input.chosen]! : null;

    db.prepare(
      "insert into answer (id, check_id, chosen_position, text, unknown, confidence, created_at) values (?, ?, ?, ?, ?, ?, ?)",
    ).run(
      answerId,
      check.id,
      storedChoice,
      check.kind === "explain" && !unknown ? input.text!.trim() : null,
      unknown ? 1 : 0,
      unknown ? 0 : input.confidence,
      now,
    );

    const shown =
      check.kind === "choice" && !unknown && input.chosen !== undefined
        ? (viewOf(db, check).options[input.chosen] ?? null)
        : null;

    appendEvent(db, {
      sessionId: check.session_id,
      type: "answer",
      actor: "learner",
      payload: {
        // Payload version, pinned before the first live lessons: rows written
        // before the verdict wire carries no `v` and read as version 0.
        v: 1,
        check_id: check.id,
        answer_id: answerId,
        // Coordinates the learner and the teacher both see (M-06): the shown
        // number and its text, never the stored position of the shuffle.
        chosen: check.kind === "choice" && !unknown ? (input.chosen ?? null) : null,
        option: shown,
        text: check.kind === "explain" && !unknown ? input.text!.trim() : null,
        unknown,
        confidence: unknown ? 0 : input.confidence,
      },
      ...(input.now ? { now: input.now } : {}),
    });

    if (check.kind === "explain") {
      if (unknown) {
        // M-10: «не знаю» is an answer, not a hang. There is nothing to grade, so
        // the server closes the check itself with the reason it can vouch for.
        const verdict = verdictWire({ status: "not_yet", reason: "learner_unknown" });
        closeWithVerdict(db, check, verdict, now);
        return { answerId, verdict, needsJudge: false };
      }
      db.prepare('update "check" set answered_at = ? where id = ?').run(now, check.id);
      return { answerId, verdict: null, needsJudge: true };
    }

    const verdict = verdictWire(verdictForChoice(check.correct_choice!, storedChoice, unknown));
    closeWithVerdict(db, check, verdict, now);
    return { answerId, verdict, needsJudge: false };
  })();
}

/** Server-side verdict for a free answer, produced by the grader. */
export function recordVerdict(
  db: Db,
  input: {
    checkId: string;
    status: "passed" | "not_yet";
    reason: string;
    detail?: string;
    detailCounts?: { items: number; echoes: number };
    now?: Clock;
  },
): void {
  const check = getCheck(db, input.checkId);
  if (!check) throw new RefusedError("check_missing", `проверки ${input.checkId} нет`);
  if (check.closed_at !== null) throw new RefusedError("check_closed", "у этой проверки уже есть вердикт");
  if (check.answered_at === null) throw new RefusedError("answer_missing", "сначала нужен ответ ученика");
  if (input.reason.trim() === "") throw new RefusedError("verdict_reason_missing", "вердикт обязан называть причину");

  const detail = input.detail === undefined ? null : input.detail.trim().slice(0, VERDICT_DETAIL_LIMIT);
  // One fact, not a half of it: the verdict, the closed check and the memory
  // consequence of the verdict land together or not at all. `recordAnswer` and
  // `acceptStep` in this file are wrapped for the same reason.
  db.transaction(() => {
    closeWithVerdict(
      db,
      check,
      { status: input.status, reason: input.reason.trim() },
      (input.now ?? systemClock)().toISOString(),
      detail,
      input.detailCounts ?? null,
    );
  })();
}

/**
 * The grader's own words about what was missing (server-side only). They are
 * not the wire's `reason`: they may quote the reference, so they go to the
 * teacher's transcript and nowhere a learner's screen can reach.
 */
export function verdictDetail(db: Db, checkId: string): string | null {
  const row = db.prepare("select detail from verdict where check_id = ?").get(checkId) as { detail: string | null } | undefined;
  return row?.detail ?? null;
}

/** Item/echo counts behind a `reference_item` verdict (server-side only). */
export function verdictCounts(db: Db, checkId: string): { items: number; echoes: number } | null {
  const row = db
    .prepare("select detail_items as items, detail_echoes as echoes from verdict where check_id = ?")
    .get(checkId) as { items: number | null; echoes: number | null } | undefined;
  return row?.items === null || row?.items === undefined || row?.echoes == null ? null : { items: row.items, echoes: row.echoes };
}

export function verdictOf(db: Db, checkId: string): { status: "passed" | "not_yet"; reason: string } | null {
  const row = db.prepare("select status, reason from verdict where check_id = ?").get(checkId) as
    | { status: "passed" | "not_yet"; reason: string }
    | undefined;
  return row ?? null;
}

/**
 * The last answer on a check, as it was recorded (M-12). The retry path of a
 * failed grader grades these words, so a lesson cannot be locked by saying
 * the same true thing twice.
 */
export function lastAnswerOf(
  db: Db,
  checkId: string,
): { id: string; text: string | null; unknown: boolean; confidence: number } | null {
  const row = db
    .prepare("select id, text, unknown, confidence from answer where check_id = ? order by created_at desc, rowid desc limit 1")
    .get(checkId) as { id: string; text: string | null; unknown: number; confidence: number } | undefined;
  return row === undefined ? null : { id: row.id, text: row.text, unknown: row.unknown === 1, confidence: row.confidence };
}

function optionCount(db: Db, checkId: string): number {
  return (db.prepare("select count(*) as n from check_option where check_id = ?").get(checkId) as { n: number }).n;
}

function closeWithVerdict(
  db: Db,
  check: StoredCheck,
  verdict: { status: "passed" | "not_yet"; reason: string },
  now: string,
  detail: string | null = null,
  counts: { items: number; echoes: number } | null = null,
): void {
  db.prepare(
    "insert into verdict (id, check_id, status, reason, detail, detail_items, detail_echoes, created_at) values (?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    newId("vrd"),
    check.id,
    verdict.status,
    verdict.reason,
    detail,
    counts?.items ?? null,
    counts?.echoes ?? null,
    now,
  );
  db.prepare('update "check" set closed_at = ? where id = ?').run(now, check.id);
  appendEvent(db, {
    sessionId: check.session_id,
    type: "verdict",
    actor: "server",
    payload: { check_id: check.id, ...verdictWire(verdict) },
  });

  // The verdict is also a memory event — for the node this check named, when
  // one was named. (A node born of this step is rescheduled at its birth,
  // `recordClaim`: the lesson cannot produce the check before that node exists.)
  // Measured from the learner's answer, not from the grader's late minute;
  // unreadable memory dates make a named `review_skipped`, never a lost verdict
  // and never a silent gap (`rescheduleOnVerdict`).
  if (check.claim_id !== null) {
    const answer = lastAnswerOf(db, check.id);
    rescheduleOnVerdict(db, {
      claimId: check.claim_id,
      status: verdict.status,
      unknown: answer?.unknown ?? true,
      confidence: answer?.confidence ?? 0,
      at: check.answered_at ?? now,
    });
  }
}
