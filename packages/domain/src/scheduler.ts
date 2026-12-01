/**
 * Review scheduler (M-13). The form is the FSRS-family power curve, our own
 * weights, derived numbers below — not a magic table.
 *
 * Forgetting curve: R(t, S) = (1 + t / (9·S))⁻¹, t and S in days.
 * Demand: at the due date we want R = 0.9. Solving (1 + t/(9S))⁻¹ = 0.9 gives
 * t = S exactly — so the interval IS the stability, and the curve's derivation
 * is testable at its own fixed point.
 *
 * Stability from rating r ∈ 0..5 (server-counted, see nextRating):
 *   S(r) = BASE_DAYS · GROWTH^r
 *   BASE_DAYS = 0.5 — a fresh rating-0 item comes back the same day
 *   GROWTH    = 2.2 — each rating level roughly doubles-and-a-bit the hold
 *   r=0→0.5d, 1→1.1d, 2→2.4d, 3→5.3d, 4→11.7d, 5→25.8d
 * Weights are ours; a wave-4 spike may tune them against real ratings, and
 * then only these two constants move.
 */
export const BASE_DAYS = 0.5;
export const GROWTH = 2.2;
export const TARGET_RETRIEVABILITY = 0.9;

export function stabilityDays(rating: number): number {
  if (!Number.isInteger(rating) || rating < 0 || rating > 5) {
    throw new Error(`рейтинг для планировщика — целое 0..5, получено ${rating}`);
  }
  return BASE_DAYS * Math.pow(GROWTH, rating);
}

export function retrievability(daysSinceReview: number, stabilityDays: number): number {
  if (stabilityDays <= 0) throw new Error("стабильность должна быть положительной");
  return Math.pow(1 + daysSinceReview / (9 * stabilityDays), -1);
}

/** Interval in days: with the curve above this equals stability by construction. */
export function reviewIntervalDays(rating: number): number {
  return stabilityDays(rating);
}

export function nextDueAt(rating: number, nowIso: string): string {
  const ms = Date.parse(nowIso) + reviewIntervalDays(rating) * 86_400_000;
  return new Date(ms).toISOString();
}
