/** One rule, read the same way by the answer bar and by the server.
 *
 * A check answers with one mark, or — when the question asks for every right
 * option — with the whole set of them, or with the deliberate «верных нет».
 * And only while it is open and the teacher is not mid-turn. When the bar
 * offers «отправить ответ» without anything marked, the person pressing it sees
 * a dead button; when the server is the one that notices, they see a red error.
 * Both are the same lie, so the rule lives here and gets tested here — the
 * trap of «nothing picked», «two picked» and «sent by accident» is a rule, not
 * a vibe (2026-12-25, multi 2026-12-26).
 */
export type CheckStatus = "open" | "graded" | "history";

export type AnswerGateInput = {
  /** choice: marks by position; free: the learner's own words. */
  kind: "choice" | "free";
  /** marked positions in the shown order; empty means nothing marked yet */
  picks: number[];
  /** the explicit «ни один вариант не верен» — a mark of its own, not an
   * absence: an empty set is what the trap pays for, so it has to be a click */
  none: boolean;
  /** the words on the line: composer draft for a docked card, its own field otherwise */
  words: string;
  status: CheckStatus;
  /** ход учителя идёт: ввод ждёт, а не притворяется мёртвым */
  busy: boolean;
  /** сколько вариантов на экране: выбор вне этого списка выбором не считается */
  options: number;
  /** «отметь все верные»: ряд принимает несколько отметок */
  multi?: boolean;
};

export type AnswerGate = {
  /** вопрос закрыт (оценён или уехал в историю): поля и варианты не отвечают */
  locked: boolean;
  /** отправка ждёт: ход учителя идёт или вопроса уже нет */
  waiting: boolean;
  /** кнопка «отправить ответ» имеет право быть живой */
  ready: boolean;
};

/** Two doors, not one. Marking an answer is the learner's own move and has no
 * reason to wait for the teacher — while a turn runs, disabling the options is
 * what makes the card feel dead («кнопки не прожимаются», and a stalled turn
 * keeps it dead until a reload). Sending is the move that waits, and it says
 * so: «Ход идёт», полоса «Учитель думает…» и «Стоп» на виду. */
export function answerGate(input: AnswerGateInput): AnswerGate {
  const locked = input.status !== "open";
  const waiting = locked || input.busy;
  /* «Отправить» живёт только тогда, когда есть что отправить. Пустой ряд при
     мультивыборе кнопкой не отправляется: «верных нет» — это клик по своему
     ряду, а не случайный Enter с пустой строкой. Свободный ответ судят по
     словам, отметки ему ничего не значат. */
  const marked =
    input.kind === "free"
      ? input.words.trim() !== ""
      : input.none
        ? true
        : input.picks.length > 0 && allMarks(input.picks, input.options);
  const ready = !waiting && marked;
  return { locked, waiting, ready };
}

/** A mark is a position in the list that is actually on screen. Nothing marked
 * is not a mark, and neither is an index past the last card — a stale tab that
 * kept an old check open would otherwise send `4` to a three-option question. */
export function isMark(picked: number, options: number): boolean {
  return Number.isInteger(picked) && picked >= 0 && picked < options;
}

/** Every mark on screen is a mark; one index outside the list poisons the set,
 * because the server would refuse the whole answer for it. */
export function allMarks(picks: readonly number[], options: number): boolean {
  return picks.every((picked) => isMark(picked, options));
}

/** Radio semantics: the next press replaces the previous pick, it never adds to
 * it. There is no «unpick» either — «не знаю» and «пропустить» are separate
 * acts, and a card with nothing on it is a card nobody can answer. */
export function pickOption(next: number, options: number): number[] {
  return isMark(next, options) ? [next] : [];
}

/** Checkbox semantics: the press adds a mark or lifts it off, and «верных нет»
 * cannot live next to marked options — the answer is either a set of them or
 * the claim that the set is empty. The result is sorted, so the same answer
 * always looks the same to the server and to the summary line. */
export function toggleOption(
  next: number,
  options: number,
  current: readonly number[],
): { picks: number[]; none: false } | null {
  if (!isMark(next, options)) return null;
  const next_ = current.includes(next)
    ? current.filter((value) => value !== next)
    : [...current, next];
  return { picks: next_.sort((a, b) => a - b), none: false };
}

/** The empty-set answer: it clears the marked options and stays the only mark
 * while it holds. */
export function markNone(): { picks: number[]; none: true } {
  return { picks: [], none: true };
}
