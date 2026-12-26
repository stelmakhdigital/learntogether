import { DEFAULT_FSRS_SETTINGS, type FsrsSettings } from "./fsrs.ts";

// Pure rules of the method live here: no database, no network, no HTTP.
// Anything this package needs from the world arrives as an argument.

export {
  BACKGROUND_CAPABILITIES,
  canMove,
  canRunInBackground,
  canUse,
  capabilities,
  fsrsRating,
  gradeChoice,
  normalizeMark,
  parseEvaluatorVerdict,
  nextRating,
  nextPhases,
  shownOrder,
  PHASES,
  type Capability,
  type ChoiceCheck,
  type ChoiceMark,
  type Phase,
  type Verdict,
} from "./method.ts";
export {
  splitMaterial,
  EXCERPT_MAX,
  FRAGMENT_CAP,
  FRAGMENT_MAX,
  type FragmentSeed,
} from "./material.ts";
export { parseThemePreset, parseThemePresetList, presetCss, type ThemePreset } from "./themes.ts";
export {
  isBaseUrl,
  outboundPlan,
  OUTBOUND_PARTS,
  parsePreset,
  parseProviderList,
  PRESET_ID_RE,
  PRESET_LIMIT,
  PRESET_NAME_MAX,
  presetError,
  type OutboundCount,
  type OutboundPart,
  type ProviderList,
  type ProviderPreset,
} from "./providers.ts";
export { parseCardPairs, parseExtractedPairs, CARD_FILE_LIMIT, type ParsedPair } from "./cardsfile.ts";
export {
  clampParams,
  computeLayout,
  LAYOUT_DEFAULTS,
  LAYOUT_LIMITS,
  type LayoutEdge,
  type LayoutNode,
  type LayoutParams,
  type Point,
} from "./layout.ts";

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

/** Для чего задаётся проверка: где обрывается понимание, что ученик
 предсказывает до объяснения, и чем проверяем понимании после. */
export const CHECK_PURPOSES = ["probe", "predict", "understand"] as const;
export type CheckPurpose = (typeof CHECK_PURPOSES)[number];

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
  say: 4000,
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

/** Reader for the stored FSRS settings. Invalid parts fall back to defaults
 * one by one: a half-broken file must not reschedule the whole graph by
 * accident, and must not silently keep the learner's valid wishes either. */
export function parseFsrsSettings(raw: unknown): FsrsSettings {
  const d = DEFAULT_FSRS_SETTINGS;
  if (typeof raw !== "object" || raw === null) return d;
  const r = raw as Record<string, unknown>;
  const steps = (value: unknown, fallback: number[]): number[] => {
    if (!Array.isArray(value)) return fallback;
    const list = value
      .map((v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : NaN))
      .filter((v) => Number.isFinite(v) && v >= 1 && v <= 3600)
      .slice(0, 6);
    return list.length > 0 ? list : fallback;
  };
  return {
    desiredRetention:
      typeof r.desiredRetention === "number" && r.desiredRetention >= 0.7 && r.desiredRetention <= 0.97
        ? r.desiredRetention
        : d.desiredRetention,
    learningStepsMin: steps(r.learningStepsMin, d.learningStepsMin),
    relearningStepsMin: steps(r.relearningStepsMin, d.relearningStepsMin),
    dayStartHour:
      typeof r.dayStartHour === "number" && Number.isInteger(r.dayStartHour) && r.dayStartHour >= 0 && r.dayStartHour <= 23
        ? r.dayStartHour
        : d.dayStartHour,
  };
}
