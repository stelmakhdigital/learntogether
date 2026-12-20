/** Calibration (wave 4): the gap between stated confidence and what happened.
 * Brier = mean (p − x)², p = confidence/100 (confidence is a percent), x = 1 if
 * the answer was correct.
 * 0 is honest-and-right, 1 is confident-and-wrong; null means «no data yet» —
 * the screen must say so instead of inventing a zero. */
export type Observation = { confidence: number; correct: boolean };

export function brierScore(observations: readonly Observation[]): number | null {
  if (observations.length === 0) return null;
  const sum = observations.reduce((acc, o) => {
    const p = o.confidence / 100;
    const x = o.correct ? 1 : 0;
    return acc + (p - x) * (p - x);
  }, 0);
  return sum / observations.length;
}

export function summarizeCalibration(observations: readonly Observation[]): {
  n: number;
  meanConfidence: number;
  accuracy: number;
  brier: number;
} | null {
  if (observations.length === 0) return null;
  const n = observations.length;
  const meanConfidence = observations.reduce((a, o) => a + o.confidence, 0) / n;
  const hits = observations.filter((o) => o.correct).length;
  const brier = brierScore(observations);
  if (brier === null) return null;
  return { n, meanConfidence, accuracy: hits / n, brier };
}
