// Pure rules of the method live here: no database, no network, no HTTP.
// Anything this package needs from the world arrives as an argument.

export {
  canMove,
  canUse,
  capabilities,
  fsrsRating,
  gradeChoice,
  parseEvaluatorVerdict,
  nextRating,
  shownOrder,
  PHASES,
  type Capability,
  type ChoiceCheck,
  type Phase,
  type Verdict,
} from "./method.ts";
export { parseThemePreset, parseThemePresetList, presetCss, type ThemePreset } from "./themes.ts";
export { parseCardPairs, CARD_FILE_LIMIT, type ParsedPair } from "./cardsfile.ts";
export { computeLayout, type LayoutEdge, type LayoutNode, type Point } from "./layout.ts";

export { brierScore, summarizeCalibration, type Observation } from "./calibration.ts";

export {
  DEFAULT_FSRS_SETTINGS,
  DEFAULT_WEIGHTS,
  currentRetrievability,
  dayStartAt,
  grade,
  memoryFromSm2,
  newCard,
  nextIntervalDays,
  retrievability,
  type CardState,
  type FsrsSettings,
  type MemoryState,
  type Rating,
  type SchedState,
} from "./fsrs.ts";

/** A clock is injectable so a test can pin every timestamp. */
export type Clock = () => Date;
export const systemClock: Clock = () => new Date();

const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

/** Identifiers name their kind: a prefix tells a human what they are holding. */
export function newId(prefix: string, random: () => number = Math.random): string {
  let tail = "";
  for (let i = 0; i < 24; i += 1) tail += ALPHABET[Math.floor(random() * ALPHABET.length)];
  return `${prefix}_${tail}`;
}

/** Ceilings for the text a model writes into the base; pinned by tests. */
export const MODEL_FIELD_LIMITS = {
  stem: 800,
  option: 200,
  reference: 1500,
  aim: 500,
  readyWhen: 500,
  title: 200,
  why: 500,
  q: 200,
  claim: 600,
  evidence: 1000,
  sign: 200,
  note: 500,
  thinking: 4000,
} as const;

/** A model-written field keeps its head and says so with a visible mark. */
export function capField(text: string, cap: number): string {
  return text.length <= cap ? text : `${text.slice(0, cap)}…`;
}

/** Which wording a review round asks with: rotations must vary on screen and
 * in tests alike, so the choice is data (the node's round count), not chance. */
export function pickCue(cue: string, variants: readonly string[], reps: number): string {
  const all = [cue, ...variants];
  return all[Math.abs(reps) % all.length] ?? cue;
}

/** Cost of one usage against a price per million tokens. Null when the learner
 * set no price: a made-up number on the screen is worse than an honest dash. */
export function costFor(
  usage: { input: number; output: number },
  priceIn: number,
  priceOut: number,
): { in: number; out: number } | null {
  if (priceIn <= 0 && priceOut <= 0) return null;
  const at = (tokens: number, perMillion: number): number => Math.round((tokens / 1_000_000) * perMillion * 1e6) / 1e6;
  return { in: at(usage.input, priceIn), out: at(usage.output, priceOut) };
}
