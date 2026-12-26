import {
  newId,
  systemClock,
  canMove,
  gradeChoice,
  normalizeMark,
  shownOrder,
  type CheckPurpose,
  type ChoiceMark,
  type Phase,
  type Verdict,
} from "@lth/domain";
import type { Db } from "../migrate.ts";

export type LessonKind = "teach" | "practice";

export type LessonRow = {
  session_id: string;
  phase: Phase;
  kind: LessonKind;
  aim: string | null;
  ready_when: string | null;
  /** Per-lesson model, thinking and preset; null means the provider default. */
  model: string | null;
  thinking: "off" | "low" | "medium" | "high" | null;
  preset: string | null;
};

export function ensureLesson(db: Db, sessionId: string, now = systemClock, kind: LessonKind = "teach"): LessonRow {
  const existing = db.prepare("select * from lesson where session_id = ?").get(sessionId) as LessonRow | undefined;
  if (existing !== undefined) return existing;
  db.prepare("insert into lesson (session_id, phase, kind, updated_at) values (?, 'start', ?, ?)").run(
    sessionId,
    kind,
    now().toISOString(),
  );
  return getLesson(db, sessionId);
}

export function getLesson(db: Db, sessionId: string): LessonRow {
  const row = db.prepare("select * from lesson where session_id = ?").get(sessionId) as LessonRow | undefined;
  if (row === undefined) throw new Error(`урока нет у сессии ${sessionId}`);
  return row;
}

export function setPhase(db: Db, sessionId: string, to: Phase, now = systemClock): LessonRow {
  const lesson = getLesson(db, sessionId);
  if (lesson.phase === to) return lesson;
  if (!canMove(lesson.phase, to)) {
    throw new Error(`ход ${lesson.phase} -> ${to} запрещён методом`);
  }
  db.prepare("update lesson set phase = ?, updated_at = ? where session_id = ?").run(
    to,
    now().toISOString(),
    sessionId,
  );
  return getLesson(db, sessionId);
}

/** M-07: an aim without a readiness criterion is not accepted. */
export function setAim(db: Db, sessionId: string, aim: string, readyWhen: string, now = systemClock): LessonRow {
  if (aim.trim() === "" || readyWhen.trim() === "") {
    throw new Error("цель без критерия готовности не принимается");
  }
  db.prepare("update lesson set aim = ?, ready_when = ?, updated_at = ? where session_id = ?").run(
    aim.trim(),
    readyWhen.trim(),
    now().toISOString(),
    sessionId,
  );
  return getLesson(db, sessionId);
}

export type CheckRow = {
  id: string;
  session_id: string;
  prompt: string;
  kind: "choice" | "free";
  /** choice: the shown options; free: the required points. */
  options: string[];
  /** The question asks for every right option: the learner marks a subset
   * (possibly none) instead of one radio. False for free answers. */
  multi: boolean;
  verdict: Verdict | null;
  /** Reference explanation, written before the question was shown. */
  reference: string;
  /** Slug узла плана, про который этот вопрос ('' — вне пути). Прогресс по
   * пути нигде не хранится: visited/current выводятся из ленты проверок. */
  plan_node: string;
  /** Для чего вопрос: проб уровня, предсказание до объяснения или проверка
   * пониманием после. По нему метод держит двери фаз. */
  purpose: CheckPurpose;
};

/** The row plus its key: `correct` is the set of option indices the reference
 * asserts — one, several, or none for the «верных нет» trap. */
export type OpenCheck = CheckRow & { correct: number[] };

type CreateCheckInput =
  | {
      sessionId: string;
      prompt: string;
      reference: string;
      kind?: "choice";
      options: string[];
      /** Indices the reference asserts. One element for a usual question. */
      correct: number[];
      /** Marks the question as «отметь все верные»; off for a single answer. */
      multi?: boolean;
      planNode?: string;
      purpose?: CheckPurpose;
    }
  | { sessionId: string; prompt: string; reference: string; kind: "free"; points: string[]; planNode?: string; purpose?: CheckPurpose };

/** The key stays in the base; callers get the row without it. */
export function createCheck(db: Db, input: CreateCheckInput, now = systemClock): CheckRow {
  const id = newId("chk");
  if (input.kind === "free") {
    const points = input.points.map((p) => p.trim()).filter((p) => p !== "");
    if (points.length === 0) throw new Error("проверка свободного ответа требует хотя бы одного пункта");
    db.prepare(
      "insert into check_item (id, session_id, prompt, options, correct_index, kind, points, reference_text, plan_node, purpose, created_at) values (?, ?, ?, ?, 0, 'free', ?, ?, ?, ?, ?)",
    ).run(id, input.sessionId, input.prompt, "[]", JSON.stringify(points), input.reference, input.planNode ?? "", input.purpose ?? "understand", now().toISOString());
    return getCheck(db, id) as CheckRow;
  }
  if (input.options.length < 2) throw new Error("проверка выбора требует двух вариантов");
  /* Ключ — набор, поэтому проверяется каждая позиция, а не одна: под «верных
     нет» индекса нет вовсе, и correct_index получает зеркало -1, а не первый
     дистрактор, который старый показ показал бы как правильный ответ. */
  const correct = normalizeMark(input.correct);
  if (correct.length !== new Set(input.correct).size) {
    throw new Error("ключ проверки содержит повторы или нецелые позиции");
  }
  if (correct.some((value) => value < 0 || value >= input.options.length)) {
    throw new Error(`ключ проверки вне списка вариантов: на экране ${input.options.length}`);
  }
  if (correct.length === input.options.length) {
    throw new Error("верны все варианты — это не проверка, оставьте дистрактор");
  }
  if (correct.length === 0 && input.multi !== true) {
    throw new Error("пустой ключ бывает только у вопроса «отметь все верные» (multi)");
  }
  const multi = input.multi === true;
  db.prepare(
    "insert into check_item (id, session_id, prompt, options, correct_index, correct_indices, multi, kind, reference_text, plan_node, purpose, created_at) values (?, ?, ?, ?, ?, ?, ?, 'choice', ?, ?, ?, ?)",
  ).run(
    id,
    input.sessionId,
    input.prompt,
    JSON.stringify(input.options),
    correct[0] ?? -1,
    JSON.stringify(correct),
    multi ? 1 : 0,
    input.reference,
    input.planNode ?? "",
    input.purpose ?? "understand",
    now().toISOString(),
  );
  return getCheck(db, id) as CheckRow;
}

export function getCheck(db: Db, id: string, withKey = false): CheckRow | OpenCheck | undefined {
  const row = db.prepare("select * from check_item where id = ?").get(id) as
    | { id: string; session_id: string; prompt: string; options: string; correct_index: number; correct_indices?: string | null; multi?: number | null; kind: "choice" | "free"; points: string | null; verdict: Verdict | null; reference_text: string | null; plan_node: string; purpose: CheckPurpose }
    | undefined;
  if (row === undefined) return undefined;
  const base: CheckRow = {
    id: row.id,
    session_id: row.session_id,
    prompt: row.prompt,
    kind: row.kind,
    options: row.kind === "free" ? (JSON.parse(row.points ?? "[]") as string[]) : (JSON.parse(row.options) as string[]),
    multi: row.kind === "choice" && row.multi === 1,
    verdict: row.verdict,
    reference: row.reference_text ?? "",
    plan_node: row.plan_node ?? "",
    purpose: row.purpose ?? "understand",
  };
  if (!withKey) return base;
  /* Строки, заведённые до 025, несут только correct_index: для них ключ —
     ровно он. newer rows keep the set in correct_indices, empty for the trap. */
  const stored = row.correct_indices;
  const correct =
    stored === undefined || stored === null || stored === "[]"
      ? row.kind === "choice" && row.correct_index >= 0
        ? [row.correct_index]
        : []
      : (JSON.parse(stored) as number[]);
  return { ...base, correct };
}

export function gradedCheckCount(db: Db, sessionId: string): number {
  return (db.prepare("select count(*) as n from check_item where session_id = ? and verdict is not null").get(sessionId) as { n: number }).n;
}

/** Сколько пробов уровня уже оценено. Проб — вопрос, на который ученик
 * ответил до объяснения; по его вердикту рисуется граница понимания. */
export function gradedPurposeCount(db: Db, sessionId: string, purpose: CheckPurpose): number {
  return (
    db
      .prepare("select count(*) as n from check_item where session_id = ? and verdict is not null and purpose = ?")
      .get(sessionId, purpose) as { n: number }
  ).n;
}

/** Был ли по этому шагу пути уже оценённый вопрос с нужным смыслом.
 * Дверь «сначала предсказание, потом объяснение» смотрит сюда. */
export function hasGradedPurposeOnNode(db: Db, sessionId: string, purpose: CheckPurpose, planNode: string): boolean {
  return (
    db
      .prepare(
        "select 1 as x from check_item where session_id = ? and verdict is not null and purpose = ? and plan_node = ? limit 1",
      )
      .get(sessionId, purpose, planNode) !== undefined
  );
}

/** The open check is the one the learner last saw: the newest without a
 * verdict. The screen enables exactly that card (lib/feed.ts openCheckId), and
 * picking the *oldest* here made every repeated question unanswerable — the
 * server answered its own refusal «эта проверка не открыта» to a card it had
 * itself drawn as open. One rule, read the same way on both sides. */
export function openCheckOf(db: Db, sessionId: string): OpenCheck | undefined {
  const row = db
    .prepare("select id from check_item where session_id = ? and verdict is null order by created_at desc, id desc limit 1")
    .get(sessionId) as { id: string } | undefined;
  return row === undefined ? undefined : (getCheck(db, row.id, true) as OpenCheck);
}

/** M-02: the verdict is computed from the stored key, never accepted from the wire. */
export function gradeCheck(
  db: Db,
  checkId: string,
  answer: "pass" | "unknown" | ChoiceMark,
  now = systemClock,
): CheckRow & { verdict: Verdict } {
  const open = getCheck(db, checkId, true) as OpenCheck | undefined;
  if (open === undefined) throw new Error(`проверки ${checkId} нет`);
  if (open.verdict !== null) throw new Error("проверка уже оценена");
  if (open.kind === "free") throw new Error("свободный ответ оценивает оценщик, не индекс");
  /* Индекс вне экрана — это не «неверно», это сломанный клиент: устаревшая
     вкладка с прошлой проверкой, доклик по карточке, которой уже нет. Молча
     засчитать такое «incorrect» значило бы испортить и вердикт, и калибровку. */
  const marked = answer === "pass" || answer === "unknown" ? null : normalizeMark(answer);
  if (marked !== null) {
    if (Array.isArray(answer) !== open.multi) {
      throw new Error(
        open.multi
          ? "здесь отмечают все верные варианты: пришли список отмеченных позиций"
          : `эта проверка ждёт один вариант, а не список из ${marked.length}`,
      );
    }
    if (marked.length !== (Array.isArray(answer) ? answer.length : 1)) {
      throw new Error("отметка содержит повторы или нецелые позиции");
    }
    const wild = marked.find((value) => value < 0 || value >= open.options.length);
    if (wild !== undefined) {
      throw new Error(
        `варианта ${wild} нет: на экране ${open.options.length}, отметь один из них`,
      );
    }
  }
  // The learner points at a position in the shown (id-seeded shuffled) order;
  // the key is stored in creation order. Grade the mapped position, or every
  // non-identity shuffle flips correct and incorrect.
  const order = shownOrder(checkId, open.options.length);
  const stored: "pass" | "unknown" | ChoiceMark =
    marked === null
      ? answer
      : marked.map((position) => order[position] ?? position);
  const verdict = gradeChoice({ correctIndices: open.correct, multi: open.multi, options: open.options }, stored);
  db.prepare("update check_item set verdict = ?, graded_at = ? where id = ?").run(verdict, now().toISOString(), checkId);
  return getCheck(db, checkId) as CheckRow & { verdict: Verdict };
}

/** Free-text verdict: computed server-side by the evaluator, written here.
 * The evaluator never talks to the database directly (M-02). */
export function gradeFreeCheck(
  db: Db,
  checkId: string,
  verdict: Verdict,
  now = systemClock,
): CheckRow & { verdict: Verdict } {
  const open = getCheck(db, checkId) as CheckRow | undefined;
  if (open === undefined) throw new Error(`проверки ${checkId} нет`);
  if (open.verdict !== null) throw new Error("проверка уже оценена");
  if (open.kind !== "free") throw new Error("только свободные ответы оценщик оценивает");
  db.prepare("update check_item set verdict = ?, graded_at = ? where id = ?").run(verdict, now().toISOString(), checkId);
  return getCheck(db, checkId) as CheckRow & { verdict: Verdict };
}

const THINKING = new Set(["off", "low", "medium", "high"]);

export function setModel(
  db: Db,
  sessionId: string,
  model: string | null,
  thinking: string | null,
  preset: string | null = null,
  now = systemClock,
): LessonRow {
  if (thinking !== null && !THINKING.has(thinking)) throw new Error("уровень думать: off/low/medium/high");
  getLesson(db, sessionId);
  db.prepare("update lesson set model = ?, thinking = ?, preset = ?, updated_at = ? where session_id = ?").run(
    model,
    thinking,
    preset,
    now().toISOString(),
    sessionId,
  );
  return getLesson(db, sessionId);
}

/** Rename is a title swap only: the transcript and the phase stay untouched. */
function requireSession(db: Db, sessionId: string): void {
  if (db.prepare("select 1 from session where id = ?").get(sessionId) === undefined) {
    throw new Error(`сессии нет: ${sessionId}`);
  }
}

export function renameSession(db: Db, sessionId: string, title: string): void {
  requireSession(db, sessionId);
  db.prepare("update session set title = ? where id = ?").run(title, sessionId);
}

/**
 * Deleting a session removes the lesson and its transcript, never the
 * knowledge the lesson produced: nodes, cards and reviews outlive a lesson.
 * Surviving nodes lose the pointer to a session that no longer exists.
 */
export function deleteSession(db: Db, sessionId: string): void {
  requireSession(db, sessionId);
  const wipe = db.transaction(() => {
    db.prepare("update node set source_session = null where source_session = ?").run(sessionId);
    for (const sql of [
      "delete from job where session_id = ?",
      "delete from check_item where session_id = ?",
      "delete from fragment where session_id = ?",
      "delete from material where session_id = ?",
      "delete from event where session_id = ?",
      "delete from lesson where session_id = ?",
      "delete from session where id = ?",
    ]) {
      db.prepare(sql).run(sessionId);
    }
  });
  wipe();
}
