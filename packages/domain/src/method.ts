// The lesson method as pure rules: the server enforces these, the model never
// negotiates them. Rule ids follow docs/method.md (M-nn).

export type Phase = "start" | "probing" | "planned" | "teaching" | "held";

export const PHASES: readonly Phase[] = ["start", "probing", "planned", "teaching", "held"];

/** A capability names what a tool may touch; phases grant capabilities (M: права по фазе). */
export type Capability =
  | "graph.read"
  | "graph.write"
  | "lesson.read"
  | "aim.set"
  | "plan.write"
  | "phase.move"
  | "step.open"
  | "check.ask"
  | "check.grade"
  | "card.create"
  /** Declaring that two positions cannot both stand (M-19). Its own capability on
   * purpose: writing a node and accusing a node are different acts, and a job
   * running unattended must not be able to accuse anything (M-22). */
  | "contradict.raise"
  /** Показ интерактивного демо (однофайловый HTML в песочнице). Только фаза teaching. */
  | "demo.build"
  | "say"
  // Plugin tools run sandboxed and are trusted only for what their manifest
  // declares; the phase grants the right to be offered at all.
  | "plugin";

const PHASE_CAPABILITIES: Record<Phase, readonly Capability[]> = {
  // phase.move is granted everywhere: the phase machine itself (canMove)
  // decides whether a named transition exists — the tool never widens it.
  start: ["say", "graph.read", "lesson.read", "aim.set", "phase.move", "plugin"],
  probing: ["say", "graph.read", "lesson.read", "aim.set", "check.ask", "check.grade", "phase.move", "plugin"],
  planned: ["say", "graph.read", "lesson.read", "plan.write", "phase.move", "plugin"],
  teaching: ["say", "graph.read", "lesson.read", "step.open", "check.ask", "check.grade", "graph.write", "plan.write", "card.create", "contradict.raise", "demo.build", "phase.move", "plugin"],
  held: ["say", "graph.read", "lesson.read", "card.create", "phase.move", "plugin"],
};

export function capabilities(phase: Phase): readonly Capability[] {
  return PHASE_CAPABILITIES[phase];
}

/**
 * A background job is not a phase of the lesson. It may read the map and the
 * transcript and say what it learned — the feed is the whole point of delivery.
 * What it may never do is touch the method: no phase moves, no aims, no checks,
 * no cards, and no accusing a node of contradicting another — a conflict nobody
 * defended is a scar on the map, not a resolution. Reading rights are listed
 * even though no tool carries them today:
 * the day a read tool appears, the job either has it or does not, and that is
 * decided here rather than by whoever added the tool. The list is closed;
 * widening it is a contract change, not a feature.
 */
export const BACKGROUND_CAPABILITIES: readonly Capability[] = ["graph.read", "lesson.read", "say"];

export function canRunInBackground(capability: Capability): boolean {
  return BACKGROUND_CAPABILITIES.includes(capability);
}

export function canUse(phase: Phase, capability: Capability): boolean {
  return PHASE_CAPABILITIES[phase].includes(capability);
}

/** Legal moves between phases; anything else is a refusal, not a silent jump. */
const NEXT_PHASES: Record<Phase, readonly Phase[]> = {
  start: ["probing"],
  probing: ["planned", "start"],
  planned: ["teaching", "probing"],
  teaching: ["held", "probing", "planned"],
  held: ["teaching", "probing"],
};

export function canMove(from: Phase, to: Phase): boolean {
  return NEXT_PHASES[from].includes(to);
}

/** Where the method lets a lesson go from here. A refusal names these: an
 * argument the model can correct beats a rule it can only guess. */
export function nextPhases(from: Phase): readonly Phase[] {
  return NEXT_PHASES[from];
}

/**
 * Server-side verdict for a choice check (M-03): the key never leaves the
 * server, options are shuffled by a seed, and correctness is computed here —
 * never accepted from the caller.
 */
export type ChoiceCheck = {
  /** Indices into options that the reference asserts, chosen at ask time.
   * One index — a usual question; several — «отметь все верные»; an empty
   * list — the trap where none of the options is right. */
  correctIndices: readonly number[];
  /** The question asks for every right option, so the learner may mark
   * several (and, when the key is empty, none at all). */
  multi?: boolean;
  options: readonly string[];
};

/** A mark the learner leaves on a choice question: positions in the shown
 * order. One position for a usual question, any subset for a multi one. */
export type ChoiceMark = number | readonly number[];

export type Verdict = "correct" | "incorrect" | "unknown_admitted" | "no_answer";

/** Deterministic option order shown to the learner: seeded by the check id,
 * so the same check always shows the same order but nobody can guess the
 * right one by position. */
export function shownOrder(checkId: string, count: number): number[] {
  let state = 2166136261;
  for (const ch of checkId) {
    state ^= ch.charCodeAt(0);
    state = Math.imul(state, 16777619);
  }
  const order = [...Array(count).keys()];
  for (let i = order.length - 1; i > 0; i -= 1) {
    state = Math.imul(state ^ (state >>> 15), 2246822507);
    const j = Math.abs(state) % (i + 1);
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return order;
}

/** Marks compared as sets: order on the screen is shuffled, and a multi
 * answer that hits every right option and no wrong one is correct no matter
 * how it was clicked. An empty mark is only correct against an empty key. */
export function gradeChoice(
  check: ChoiceCheck,
  answer: "pass" | "unknown" | ChoiceMark,
): Verdict {
  if (answer === "unknown") return "unknown_admitted";
  if (answer === "pass") return "no_answer";
  const mark = normalizeMark(answer);
  const key = normalizeMark(check.correctIndices);
  if (mark.length !== key.length) return "incorrect";
  return mark.every((value, index) => value === key[index]) ? "correct" : "incorrect";
}

/** Sorted, de-duplicated, integers only — so `[2, 2, 0]` and `[0, 2]` are the
 * same answer and a stray fraction cannot hide a position. */
export function normalizeMark(mark: ChoiceMark): number[] {
  const list: readonly number[] = Array.isArray(mark) ? mark : [mark as number];
  const unique = new Set<number>(list.filter((value) => Number.isInteger(value)));
  return [...unique].sort((a, b) => a - b);
}

/** Free-text verdicts come from an evaluator model, but only through this
 * parser: the server grades from strict JSON, never from free prose. A reply
 * we cannot parse leaves the check open — silence is not a verdict. */
export function parseEvaluatorVerdict(raw: string): { verdict: Verdict; why: string } | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.trim());
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.ok !== "boolean" || typeof obj.why !== "string") return undefined;
  return { verdict: obj.ok ? "correct" : "incorrect", why: obj.why.trim() };
}

/** Repetition rating moves only as a consequence of a server verdict (M-13). */
export function nextRating(rating: number, verdict: Verdict): number {
  switch (verdict) {
    case "correct":
      return Math.min(rating + 1, 5);
    case "incorrect":
      return Math.max(rating - 2, 0);
    case "unknown_admitted":
      return Math.max(rating - 1, 0);
    case "no_answer":
      return rating;
  }
}

/** A verdict answers FSRS in its own alphabet. An honest "I don't know" is
 * Hard (seen, not recalled); no answer is not an answer and schedules nothing. */
export function fsrsRating(verdict: Verdict): 1 | 2 | 3 | null {
  switch (verdict) {
    case "correct":
      return 3;
    case "incorrect":
      return 1;
    case "unknown_admitted":
      return 2;
    case "no_answer":
      return null;
  }
}
