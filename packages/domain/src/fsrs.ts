/**
 * FSRS-7 port — the free spaced repetition scheduler (https://github.com/open-spaced-repetition).
 * Published weights and formulas from fsrs-rs v7.0.0 (BSD-3): the two-component
 * forgetting curve, the slow/fast stability pair, Newton interval search with a
 * bisection fallback. State machine semantics follow py-fsrs (learning steps,
 * graduation, relearning after a lapse, day-start alignment) with deterministic
 * scheduling: no fuzz, no weekday restrictions.
 *
 * Why a port and not our own curve (D-011 is superseded 2026-12): FSRS is
 * published, third-party validated and the learner can import data calibrated by
 * other tools. Our own weights were unverifiable against anyone else's.
 */

export type Rating = 1 | 2 | 3 | 4; // again, hard, good, easy
export type SchedState = "new" | "learning" | "review" | "relearning";

export type MemoryState = { stability: number; difficulty: number; stabilityFast: number };

export type CardState = {
  state: SchedState;
  step: number;
  memory: MemoryState;
  reps: number;
  lapses: number;
  /** epoch ms — when the card asks for an answer again */
  dueAt: number;
  /** epoch ms of the last graded answer */
  lastAt: number;
};

export type FsrsSettings = {
  desiredRetention: number; // 0.70..0.97
  learningStepsMin: number[]; // e.g. [1, 10]
  relearningStepsMin: number[]; // e.g. [10]
  dayStartHour: number; // 0..23
};

export const DEFAULT_WEIGHTS: readonly number[] = [
  0.1104, 2.2395, 3.9221, 11.7841, 6.1686, 0.6457, 3.6807, 1.9795, 0.0, 1.3826, 0.7024, 0.5999,
  0.8146, 0.6398, 1.0, 1.3207, 0.6707, 3.8668, 0.4416, 0.0934, 1.8631, 0.6162, 1.0869, 0.1567,
  0.0801, 0.2421, 0.9464, 0.1433, 0.7145, 0.0, 0.5667, 0.3734, 0.5333, 0.3048,
];

export const DEFAULT_FSRS_SETTINGS: FsrsSettings = {
  desiredRetention: 0.9,
  learningStepsMin: [1, 10],
  relearningStepsMin: [10],
  dayStartHour: 4,
};

export const S_MIN = 0.0001;
export const S_MAX = 36_500;
export const D_MIN = 1;
export const D_MAX = 10;

const MIN_T_DAYS = 1 / 86_400; // one second in days
const RETENTION_TOLERANCE = 1e-6;
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

/** Two-component (fast/slow) FSRS-7 retention after t days. */
export function retrievability(w: readonly number[], m: MemoryState, tDays: number): number {
  const t = Math.max(0, tDays);
  const s = Math.max(S_MIN, m.stability);
  const sFast = Math.max(S_MIN, m.stabilityFast);
  const d = clamp(m.difficulty, D_MIN, D_MAX);

  const decay1 = -clamp(w[23]! * sFast ** (w[33]! - 0.3), 0.01, 0.95);
  const factor1 = Math.exp(Math.min(60, Math.log(w[25]!) / decay1)) - 1;
  const r1 = (1 + factor1 * (t / sFast)) ** decay1;

  const decay2 = -clamp(w[24]!, 0.01, 0.95);
  const factor2 = w[26]! ** (1 / decay2) - 1;
  const dTimescale = Math.exp((d - 5) * (w[32]! - 0.3));
  const r2 = (1 + factor2 * dTimescale * (t / s)) ** decay2;

  const weight1 = w[27]! * sFast ** -w[29]!;
  const weight2 = w[28]! * s ** w[30]! * Math.exp((d - 5) * (w[31]! - 0.5));
  const retention = (weight1 * r1 + weight2 * r2) / (weight1 + weight2);
  return retention * (1 - 2e-5) + 1e-5;
}

function curveAndDerivative(
  w: readonly number[],
  tDays: number,
  m: MemoryState,
): { r: number; drdt: number } {
  const t = Math.max(0, tDays);
  const s = Math.max(S_MIN, m.stability);
  const sFast = Math.max(S_MIN, m.stabilityFast);
  const d = clamp(m.difficulty, D_MIN, D_MAX);

  const decay1 = -clamp(w[23]! * sFast ** (w[33]! - 0.3), 0.01, 0.95);
  const factor1 = Math.exp(Math.min(60, Math.log(w[25]!) / decay1)) - 1;
  const b1 = 1 + factor1 * (t / sFast);
  const r1 = b1 ** decay1;
  const dr1 = (decay1 * b1 ** (decay1 - 1) * factor1) / sFast;

  const decay2 = -clamp(w[24]!, 0.01, 0.95);
  const factor2 = w[26]! ** (1 / decay2) - 1;
  const dTimescale = Math.exp((d - 5) * (w[32]! - 0.3));
  const b2 = 1 + factor2 * dTimescale * (t / s);
  const r2 = b2 ** decay2;
  const dr2 = (decay2 * b2 ** (decay2 - 1) * factor2 * dTimescale) / s;

  const weight1 = w[27]! * sFast ** -w[29]!;
  const weight2 = w[28]! * s ** w[30]! * Math.exp((d - 5) * (w[31]! - 0.5));
  const sum = Math.max(1e-9, weight1 + weight2);
  return {
    r: ((weight1 * r1 + weight2 * r2) / sum) * (1 - 2e-5) + 1e-5,
    drdt: ((weight1 * dr1 + weight2 * dr2) / sum) * (1 - 2e-5),
  };
}

/** Days until retention reaches `desired`, Newton in log-time with a bisection
 * fallback — exactly the fsrs-rs v7 strategy (7 newton iters, 50 bisection). */
export function nextIntervalDays(
  w: readonly number[],
  m: MemoryState,
  desired: number,
): number {
  const target = clamp(desired, 0.0001, 0.9999);
  if (target >= 0.9999) return 0;
  const state: MemoryState = {
    stability: clamp(m.stability, S_MIN, S_MAX),
    difficulty: clamp(m.difficulty, D_MIN, D_MAX),
    stabilityFast: clamp(m.stabilityFast, S_MIN, S_MAX),
  };
  const minLog = Math.log(MIN_T_DAYS);
  let logT = Math.log(Math.max(state.stability, state.stabilityFast, MIN_T_DAYS));
  for (let i = 0; i < 7; i += 1) {
    logT = clamp(logT, minLog, Math.log(S_MAX));
    const { r, drdt } = curveAndDerivative(w, Math.exp(logT), state);
    const dfdu = Math.min(-1e-12, drdt * Math.exp(logT));
    logT -= clamp((r - target) / dfdu, -4, 4);
    if (!Number.isFinite(logT)) return bisectInterval(w, state, target);
  }
  const interval = clamp(Math.exp(logT), 0, S_MAX);
  const { r } = curveAndDerivative(w, interval, state);
  if (Number.isFinite(r) && Math.abs(r - target) <= 1e-3) return interval;
  return bisectInterval(w, state, target);
}

function bisectInterval(w: readonly number[], state: MemoryState, target: number): number {
  let low = 0;
  let high = Math.max(state.stability, state.stabilityFast, 1);
  while (retrievability(w, state, high) > target && high < S_MAX) high = Math.min(high * 2, S_MAX);
  for (let i = 0; i < 50; i += 1) {
    const mid = (low + high) / 2;
    if (retrievability(w, state, mid) > target) low = mid;
    else high = mid;
  }
  return clamp((low + high) / 2, 0, S_MAX);
}

const initStability = (w: readonly number[], rating: Rating): number => w[rating - 1]!;
const initDifficulty = (w: readonly number[], rating: Rating): number =>
  w[4]! - Math.exp(w[5]! * (rating - 1)) + 1;

const linearDamping = (deltaD: number, oldD: number): number => ((10 - oldD) * deltaD) / 9;
const meanReversion = (init: number, current: number): number => 0.01 * init + 0.99 * current;

function nextDifficulty(
  w: readonly number[],
  d: number,
  rating: Rating,
  retention: number,
): number {
  let deltaD = -w[6]! * (rating - 3);
  if (rating === 1) deltaD *= retention + 0.1;
  const newD = d + linearDamping(deltaD, d);
  return clamp(meanReversion(initDifficulty(w, 4), newD), D_MIN, D_MAX);
}

function stabilityForSet(
  w: readonly number[],
  lastS: number,
  lastD: number,
  r: number,
  rating: Rating,
  start: number,
): number {
  const hardPenalty = rating === 2 ? w[start + 6]! : 1;
  const easyBonus = rating === 4 ? w[start + 7]! : 1;
  const newSFail =
    w[start + 3]! * (Math.pow(lastS + 1, w[start + 4]!) - 1) * Math.exp((1 - r) * w[start + 5]!);
  const pls = Math.min(lastS, newSFail);
  const sinc =
    Math.exp(w[start]! - 1.5) *
      (11 - lastD) *
      lastS ** -w[start + 1]! *
      (Math.exp((1 - r) * w[start + 2]!) - 1) *
      hardPenalty *
      easyBonus +
    1;
  const newSSuccess = Math.max(lastS, lastS * sinc);
  return clamp(rating > 1 ? newSSuccess : pls, S_MIN, S_MAX);
}

function fastComponentRecall(w: readonly number[], tDays: number, sFast: number): number {
  const s = clamp(sFast, S_MIN, S_MAX);
  const decay1 = -clamp(w[23]! * s ** (w[33]! - 0.3), 0.01, 0.95);
  const factor1 = Math.exp(Math.min(60, Math.log(w[25]!) / decay1)) - 1;
  return (1 + factor1 * (Math.max(0, tDays) / s)) ** decay1;
}

/** Memory update for one graded answer, delta_t in days (fsrs7_next_state_scalar). */
export function nextMemory(
  w: readonly number[],
  m: MemoryState,
  deltaDays: number,
  rating: Rating,
): MemoryState {
  const dt = Math.max(0, deltaDays);
  const rSlow = retrievability(w, m, dt);
  const newSlow = stabilityForSet(w, m.stability, m.difficulty, rSlow, rating, 7);
  const rFast = fastComponentRecall(w, dt, m.stabilityFast);
  let newFast = stabilityForSet(w, m.stabilityFast, m.difficulty, rFast, rating, 15);
  if (rating === 1) newFast = Math.min(newFast, newSlow * 0.8);
  return {
    stability: newSlow,
    difficulty: nextDifficulty(w, m.difficulty, rating, rSlow),
    stabilityFast: clamp(newFast, S_MIN, S_MAX),
  };
}

export function initialMemory(w: readonly number[], rating: Rating): MemoryState {
  const stability = clamp(initStability(w, rating), S_MIN, S_MAX);
  return {
    stability,
    difficulty: clamp(initDifficulty(w, rating), D_MIN, D_MAX),
    stabilityFast: clamp(stability * 0.8, S_MIN, S_MAX), // v7 starts the fast trace at 0.8x
  };
}

/** Retention now for a stored state (UI, ordering, calibration). */
export function currentRetrievability(w: readonly number[], card: CardState, nowMs: number): number {
  const since = (nowMs - card.lastAt) / 86_400_000;
  return retrievability(w, card.memory, since);
}

/** Local "day starts at N:00" moment at or after t. */
export function dayStartAt(tMs: number, hour: number): number {
  const d = new Date(tMs);
  d.setHours(hour, 0, 0, 0);
  if (d.getTime() < tMs) d.setDate(d.getDate() + 1);
  return d.getTime();
}

const minutes = (n: number): number => n * 60_000;

/**
 * One graded answer moves the card (py-fsrs semantics, deterministic):
 * new/learning step ladders, graduation to review intervals aligned to the day
 * start, relearning after a lapse. `now` is injectable for tests.
 */
export function grade(
  w: readonly number[],
  card: CardState,
  rating: Rating,
  now: number,
  settings: FsrsSettings = DEFAULT_FSRS_SETTINGS,
): CardState {
  const steps = settings.learningStepsMin;
  const reSteps = settings.relearningStepsMin;
  const deltaDays = Math.max(0, now - card.lastAt) / 86_400_000;
  const isNew = card.state === "new" && card.memory.stability === 0;
  const memory = isNew
    ? initialMemory(w, rating)
    : nextMemory(w, card.memory, deltaDays, rating);
  const reps = card.reps + 1;
  const dayDue = (intervalDays: number): number =>
    dayStartAt(now + Math.max(1, Math.round(intervalDays)) * 86_400_000, settings.dayStartHour);

  if (isNew) {
    if (rating === 1) {
      return {
        state: "learning",
        step: 0,
        memory,
        reps,
        lapses: card.lapses,
        dueAt: now + minutes(steps[0] ?? 1),
        lastAt: now,
      };
    }
    if (steps.length === 0) {
      return graduate(w, memory, reps, card, now, settings, dayDue);
    }
    // A first Good starts the ladder; Easy graduates at once.
    if (rating === 4) {
      return graduate(w, memory, reps, card, now, settings, dayDue);
    }
    return {
      state: "learning",
      step: 0,
      memory,
      reps,
      lapses: card.lapses,
      dueAt: now + minutes(steps[0]!),
      lastAt: now,
    };
  }

  if (card.state === "learning") {
    if (rating === 1) {
      return { ...card, memory, reps, step: 0, dueAt: now + minutes(steps[0] ?? 1), lastAt: now };
    }
    if (rating === 2) {
      const repeat = steps.length === 1 ? minutes((steps[0] ?? 1) * 1.5) : minutes(steps[card.step] ?? 1);
      return { ...card, memory, reps, dueAt: now + repeat, lastAt: now };
    }
    if (rating === 4) {
      return graduate(w, memory, reps, card, now, settings, dayDue);
    }
    const nextStep = card.step + 1;
    if (nextStep >= steps.length) {
      return graduate(w, memory, reps, card, now, settings, dayDue);
    }
    return { ...card, memory, reps, step: nextStep, dueAt: now + minutes(steps[nextStep]!), lastAt: now };
  }

  if (card.state === "review") {
    if (rating === 1) {
      const lapses = card.lapses + 1;
      if (reSteps.length === 0) {
        return graduate(w, memory, reps, { ...card, lapses }, now, settings, dayDue);
      }
      return {
        state: "relearning",
        step: 0,
        memory,
        reps,
        lapses,
        dueAt: now + minutes(reSteps[0]!),
        lastAt: now,
      };
    }
    return graduate(w, memory, reps, card, now, settings, dayDue);
  }

  // relearning
  if (rating === 1) {
    const nextStep = Math.min(card.step + 1, Math.max(0, reSteps.length - 1));
    return {
      ...card,
      memory,
      reps,
      step: nextStep,
      dueAt: now + minutes(reSteps[nextStep] ?? reSteps[reSteps.length - 1] ?? 10),
      lastAt: now,
    };
  }
  if (rating === 2 && reSteps.length > 1 && card.step < reSteps.length - 1) {
    return { ...card, memory, reps, dueAt: now + minutes(reSteps[card.step] ?? 10), lastAt: now };
  }
  return graduate(w, memory, reps, card, now, settings, dayDue);
}

function graduate(
  w: readonly number[],
  memory: MemoryState,
  reps: number,
  card: CardState,
  now: number,
  settings: FsrsSettings,
  dayDue: (i: number) => number,
): CardState {
  const interval = nextIntervalDays(w, memory, settings.desiredRetention);
  return {
    state: "review",
    step: 0,
    memory,
    reps,
    lapses: card.lapses,
    dueAt: dayDue(interval),
    lastAt: now,
  };
}

export function newCard(nowMs: number): CardState {
  return {
    state: "new",
    step: 0,
    memory: { stability: 0, difficulty: 5, stabilityFast: 0 },
    reps: 0,
    lapses: 0,
    dueAt: nowMs,
    lastAt: nowMs,
  };
}

/** sm2 shape import: scale the fixed shape (S=1,D=5,fast=0.8) so retention hits
 * `target` at `intervalDays` — the official invariant, kept for tests. */
export function memoryFromSm2(
  w: readonly number[],
  intervalDays: number,
  target: number,
): MemoryState {
  const ratio = 0.8;
  let low = Math.log(S_MIN);
  let high = Math.log(S_MAX);
  const stateAt = (logS: number): MemoryState => {
    const s = clamp(Math.exp(logS), S_MIN, S_MAX);
    return { stability: s, difficulty: 5, stabilityFast: clamp(s * ratio, S_MIN, S_MAX) };
  };
  const atLow = retrievability(w, stateAt(low), intervalDays);
  const atHigh = retrievability(w, stateAt(high), intervalDays);
  if (target <= atLow) return stateAt(low);
  if (target >= atHigh) return stateAt(high);
  for (let i = 0; i < 50; i += 1) {
    const mid = (low + high) / 2;
    const r = retrievability(w, stateAt(mid), intervalDays);
    if (Math.abs(r - target) <= RETENTION_TOLERANCE) return stateAt(mid);
    if (r < target) low = mid;
    else high = mid;
  }
  return stateAt((low + high) / 2);
}
