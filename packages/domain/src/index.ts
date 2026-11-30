// Pure rules only: no database, no network, no window. Anything that reads
// files or opens a socket belongs in another package, so that checking the
// teaching method never needs a server.

/** Identifiers are opaque; the readable prefix exists for logs only. */
export function newId(prefix: string): string {
  return `${prefix}_${globalThis.crypto.randomUUID()}`;
}

export type Clock = () => Date;

export const systemClock: Clock = () => new Date();

/** A clock frozen at one instant, so rules can be checked without waiting. */
export function fixedClock(iso: string): Clock {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) throw new TypeError(`not a moment in time: ${iso}`);
  return () => at;
}

export {
  AGAIN,
  DECAY,
  DESIRED_RETRIEVABILITY,
  DIFFICULTY_RANGE,
  EASY,
  FACTOR,
  GOOD,
  HARD,
  MAX_INTERVAL_DAYS,
  MIN_INTERVAL_DAYS,
  RATINGS,
  STABILITY_FLOOR,
  UNREVIEWED,
  VERDICT_EASY_CONFIDENCE,
  VERDICT_HARD_CONFIDENCE,
  WEIGHTS,
  initialDifficulty,
  intervalFor,
  lapseStability,
  nextDifficulty,
  ratingForVerdict,
  recallStability,
  retrievability,
  schedule,
  type Rating,
  type VerdictFacts,
  type ReviewOutcome,
  type ReviewState,
  type Weights,
} from "./repeat.ts";

export {
  CALIBRATION_MIN_CHECKS,
  CAPABILITIES,
  PHASES,
  PHASE_CAPABILITIES,
  TOKEN_RATE,
  tokenRate,
  TURN_LIMITS,
  UNKNOWN_CONFIDENCE,
  calibration,
  capabilitiesFor,
  checkClaimDependencies,
  checkContradiction,
  checkGoal,
  checkPlanNode,
  checkStepAccept,
  graderReason,
  MODEL_FIELD_LIMITS,
  JUDGE_NOTE_LIMIT,
  LEAK_MIN_TOKENS,
  longestSharedTokenRun,
  limitHit,
  nextPhase,
  optionOrder,
  parseJudgeVerdict,
  reachedHalfOfPlan,
  verdictForChoice,
  type Calibration,
  type CalibrationEntry,
  type Capability,
  type Denial,
  type Phase,
  type PhaseCheck,
  type PhaseDenial,
  type PhaseFacts,
  type TurnState,
  type Verdict,
  type VerdictWire,
  verdictWire,
  wordsKey,
} from "./method.ts";
