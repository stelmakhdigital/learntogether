// Repetition scheduler (Stage 4, docs/method.md «Осталось за документом»).
//
// Shape follows the FSRS family of spaced-repetition schedulers
// (open-spaced-repetition/fsrs4.5, «Algorithm-R»): a power forgetting curve,
// one memory state per card, a multiplicative stability increase on a
// successful recall, a partial collapse on a lapse. The parameter VALUES are
// ours — see WEIGHTS for why. Nothing here reads a database, a clock or a
// file: dates belong to packages/data, the rules live here.

/** 1 again · 2 hard · 3 good · 4 easy (the same scale FSRS uses). */
export const RATINGS = [1, 2, 3, 4] as const;
export type Rating = (typeof RATINGS)[number];

export const AGAIN: Rating = 1;
export const HARD: Rating = 2;
export const GOOD: Rating = 3;
export const EASY: Rating = 4;

/**
 * Power forgetting curve: r(t, S) = (1 + FACTOR · t / S) ^ DECAY.
 * DECAY = -0.5 fixes the shape; FACTOR is chosen so that a card reviewed
 * after exactly its stability is recalled at 90 %: FACTOR = 0.9^(1/DECAY) - 1
 * = 19/81. Both numbers fall out of that one requirement, neither is tuned.
 */
export const DECAY = -0.5;
export const FACTOR = 0.9 ** (1 / DECAY) - 1;

/** Probability we aim to keep at the moment the next review lands. */
export const DESIRED_RETRIEVABILITY = 0.9;

/** Days. A card never becomes stronger than ten years out, never weaker than a day. */
export const MAX_INTERVAL_DAYS = 3650;
export const MIN_INTERVAL_DAYS = 1;

/** A stability this small means «never reviewed» or «fully lapsed». */
export const STABILITY_FLOOR = 0.01;
export const DIFFICULTY_RANGE: readonly [number, number] = [1, 10];

/**
 * Our weights, not the published FSRS default vector.
 *
 * The published vectors are trained on millions of real reviews and we could
 * not verify a single number of them on this machine (offline — see the round
 * report, «Открытые вопросы»). Taking numbers we cannot read the source of
 * would make the reference uncheckable, which is worse than our own. So the
 * FORMULAS are FSRS's and the VALUES are ours, chosen so that the behaviour
 * anyone can sanity-check holds: a first `good` lands a few days out, a
 * successful review roughly doubles the interval, `again` collapses it to
 * hours-to-days, hard cards grow slower than easy ones. A later calibration
 * step (Brier over our own reviews) is where trained values would come from.
 */
export const WEIGHTS = {
  /** First-review stability in days, indexed by rating - 1. */
  initialStability: [0.4, 0.8, 2.4, 5.8] as const,
  /** D0(G) = base − (G − 3) · step, clamped to DIFFICULTY_RANGE. */
  difficultyBase: 6,
  difficultyRatingStep: 1,
  /** Pull of the rating-induced shift, and its reversion toward D0(good). */
  difficultyShift: 1,
  difficultyReversion: 0.25,
  /** Recall growth: A·(11−D)·S^−B·(e^{C(1−r)}−1), see recallStability. */
  growthScale: 4.5,
  growthStabilityExponent: 0.12,
  growthRetrievabilityWeight: 1,
  /** A `hard` answer grows less, an `easy` answer grows more. */
  hardPenalty: 0.5,
  easyBonus: 2,
  /** Lapse: scale·D^−d·((S+1)^s − 1)·e^{w(1−r)}, see lapseStability. */
  lapseScale: 1,
  lapseDifficultyExponent: 0.1,
  lapseStabilityExponent: 0.3,
  lapseRetrievabilityWeight: 0.3,
};

export type Weights = typeof WEIGHTS;

/** What a node remembers about being reviewed. `stability` 0 = never reviewed. */
export type ReviewState = {
  /** Days at which recall is 90 % likely. */
  stability: number;
  /** 1 (trivial) … 10 (always hard). */
  difficulty: number;
  reps: number;
  lapses: number;
};

/** A node that has never been through a review. */
export const UNREVIEWED: ReviewState = { stability: 0, difficulty: 0, reps: 0, lapses: 0 };

export type ReviewOutcome = ReviewState & {
  /** Days from the answer until the next review. */
  intervalDays: number;
  /** Retrievability at the moment of this answer (what the scheduler saw). */
  retrievability: number;
};

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

function requireFinite(value: number, name: string): number {
  if (!Number.isFinite(value)) throw new RangeError(`${name} — конечное число, получено ${value}`);
  return value;
}

/** Retrievability `elapsedDays` after the last review; 0 for an unreviewed card. */
export function retrievability(stability: number, elapsedDays: number): number {
  requireFinite(stability, "stability");
  requireFinite(elapsedDays, "elapsedDays");
  if (stability <= 0 || elapsedDays <= 0) return elapsedDays <= 0 ? 1 : 0;
  return (1 + (FACTOR * elapsedDays) / stability) ** DECAY;
}

/** Days until retrievability falls to `target` (0.9 unless said otherwise). */
export function intervalFor(stability: number, target: number = DESIRED_RETRIEVABILITY): number {
  requireFinite(stability, "stability");
  requireFinite(target, "target");
  if (target <= 0 || target > 1) throw new RangeError(`target — вероятность в (0, 1], получено ${target}`);
  if (stability <= STABILITY_FLOOR) return MIN_INTERVAL_DAYS;
  const days = (stability / FACTOR) * (target ** (1 / DECAY) - 1);
  return clamp(Math.round(days), MIN_INTERVAL_DAYS, MAX_INTERVAL_DAYS);
}

/** First impression of difficulty: a `good` answer starts at the base. */
export function initialDifficulty(rating: Rating, weights: Weights = WEIGHTS): number {
  return clamp(weights.difficultyBase - (rating - 3) * weights.difficultyRatingStep, DIFFICULTY_RANGE[0], DIFFICULTY_RANGE[1]);
}

/**
 * Stability after a remembered answer (rating ≥ hard). FSRS's multiplicative
 * increase: the card grows by a factor that is bigger for easy cards (low D),
 * for cards whose retrievability had actually decayed (the 1−r term — a recall
 * that cost nothing strengthens nothing), and smaller for cards already strong.
 */
export function recallStability(
  state: ReviewState,
  rating: Rating,
  r: number,
  weights: Weights = WEIGHTS,
): number {
  const multiplier = rating === HARD ? weights.hardPenalty : rating === EASY ? weights.easyBonus : 1;
  const growth =
    weights.growthScale *
    (11 - state.difficulty) *
    state.stability ** -weights.growthStabilityExponent *
    (Math.exp(weights.growthRetrievabilityWeight * (1 - r)) - 1) *
    multiplier;
  return Math.max(STABILITY_FLOOR, state.stability * (1 + Math.max(0, growth)));
}

/**
 * Stability after `again`: the card collapses to a fraction of itself rather
 * than to zero — the learner did meet it before. Failing while the card was
 * still recallable (high r) is read as a broken memory and comes back slower
 * than failing after the card had decayed anyway (the e^{w(1−r)} term).
 */
export function lapseStability(state: ReviewState, r: number, weights: Weights = WEIGHTS): number {
  const difficulty = Math.max(DIFFICULTY_RANGE[0], state.difficulty);
  const stability = Math.max(0, state.stability);
  return Math.max(
    STABILITY_FLOOR,
    weights.lapseScale *
      difficulty ** -weights.lapseDifficultyExponent *
      ((stability + 1) ** weights.lapseStabilityExponent - 1) *
      Math.exp(weights.lapseRetrievabilityWeight * (1 - r)),
  );
}

/**
 * Difficulty after an answer: the rating pushes (again up, easy down), the
 * push is damped on a card already at the top (the (D−1)/9 term), and the
 * result is pulled back toward the middle so one lucky `easy` cannot make a
 * hard node look easy forever.
 */
export function nextDifficulty(state: ReviewState, rating: Rating, weights: Weights = WEIGHTS): number {
  const shift = -weights.difficultyShift * (rating - 3);
  const pushed = state.difficulty + (shift * (state.difficulty - 1)) / 9;
  const reverted = weights.difficultyReversion * initialDifficulty(GOOD, weights) + (1 - weights.difficultyReversion) * pushed;
  return clamp(reverted, DIFFICULTY_RANGE[0], DIFFICULTY_RANGE[1]);
}

/**
 * One review of one node. `elapsedDays` is the gap since the last review
 * (0 for a card reviewed twice the same day). Returns the state to store and
 * the interval to schedule by; it never touches a clock — the caller adds
 * `intervalDays` to the moment of the answer.
 */
export function schedule(
  state: ReviewState,
  rating: Rating,
  elapsedDays: number,
  weights: Weights = WEIGHTS,
): ReviewOutcome {
  if (!RATINGS.includes(rating)) throw new RangeError(`оценка — одна из ${RATINGS.join(", ")}, получено ${rating}`);
  if (elapsedDays < 0) throw new RangeError(`elapsedDays не бывает отрицательным, получено ${elapsedDays}`);
  requireFinite(state.stability, "state.stability");
  requireFinite(state.difficulty, "state.difficulty");
  if (!Number.isInteger(state.reps) || state.reps < 0) throw new RangeError("state.reps — целое не меньше нуля");
  if (!Number.isInteger(state.lapses) || state.lapses < 0) throw new RangeError("state.lapses — целое не меньше нуля");

  const first = state.reps === 0 || state.stability <= 0;
  const startStability = weights.initialStability[rating - 1];
  if (startStability === undefined) throw new RangeError(`весов начальной устойчивости нет для оценки ${rating}`);
  const r = first ? 1 : retrievability(state.stability, elapsedDays);
  const difficulty = first ? initialDifficulty(rating, weights) : nextDifficulty(state, rating, weights);
  const base: ReviewState = {
    stability: first
      ? startStability
      : rating === AGAIN
        ? lapseStability(state, r, weights)
        : recallStability(state, rating, r, weights),
    difficulty,
    reps: state.reps + 1,
    lapses: state.lapses + (rating === AGAIN ? 1 : 0),
  };
  return { ...base, intervalDays: intervalFor(base.stability), retrievability: r };
}

/**
 * A server verdict, turned into a scheduler rating.
 *
 * The grader decides whether the answer holds; the learner’s own confidence
 * says what it cost. Both are needed and neither is the other: confidence is
 * not a memory score (a `passed` at 100 is not «better remembered» than one at
 * 50, it is «recalled for free»), so it is read as a difficulty signal —
 * the top stop makes the review `easy`, the bottom stop makes it `hard`, the
 * middle is a plain `good`. «Not yet» and «I do not know» both collapse the
 * card: the memory did not hold, whatever the confidence said.
 *
 * The two thresholds are the outer stops of the answer card (`CONFIDENCE_STOPS`
 * in the UI: 0 · 30 · 50 · 70 · 90 · 100), so a rating never depends on a
 * confidence value the learner cannot even send.
 */
export const VERDICT_EASY_CONFIDENCE = 90;
export const VERDICT_HARD_CONFIDENCE = 30;

export type VerdictFacts = {
  status: "passed" | "not_yet";
  /** The learner said «I do not know»: nothing was recalled, whatever the status says. */
  unknown: boolean;
  /** 0…100, as the learner chose it on the answer card. */
  confidence: number;
};

export function ratingForVerdict(verdict: VerdictFacts): Rating {
  const confidence = requireFinite(verdict.confidence, "confidence");
  if (confidence < 0 || confidence > 100) {
    throw new RangeError(`confidence — число от 0 до 100, получено ${confidence}`);
  }
  if (verdict.unknown) return AGAIN;
  if (verdict.status !== "passed") return AGAIN;
  if (confidence >= VERDICT_EASY_CONFIDENCE) return EASY;
  if (confidence <= VERDICT_HARD_CONFIDENCE) return HARD;
  return GOOD;
}

/**
 * Why a node is due now: an overdue card, or a card whose predicted recall
 * has already slid under `floor`. Same-day cards (interval not reached) are
 * not due — the queue must not offer a card the learner just answered.
 */
export function isDue(stability: number, elapsedDays: number, floor: number = DESIRED_RETRIEVABILITY): boolean {
  return retrievability(stability, elapsedDays) <= floor;
}
