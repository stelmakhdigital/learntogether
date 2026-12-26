/** The confidence ladder is data, not markup: the stops, and the one rule
 * that decides what goes to the server. 0 means "say nothing" — a learner who
 * does not know must not train the calibration with a fake number. */
export const CONFIDENCE_STEPS = [0, 50, 75, 100] as const;

/** Percent on the screen -> the optional field the API accepts (1…100). */
export function confidenceValue(percent: number): number | undefined {
  return Number.isInteger(percent) && percent >= 1 && percent <= 100 ? percent : undefined;
}
