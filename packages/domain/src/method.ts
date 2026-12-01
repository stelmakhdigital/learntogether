// Method rules, DB-free (docs/method.md). Each function decides from facts it
// is handed; the server gathers the facts and applies the verdict inside a
// transaction. Keeping the decision here is what makes the rules checkable
// without a database, a model, or a window.

export const PHASES = ["start", "probing", "planned", "teaching", "closing", "done"] as const;
export type Phase = (typeof PHASES)[number];

export type PhaseFacts = {
  goalSet: boolean;
  planNodes: number;
  acceptedSteps: number;
  openSteps: number;
  openChecks: number;
  selfExplained: boolean;
};

export type PhaseDenial =
  | "unknown_phase"
  | "phase_not_allowed"
  | "goal_missing"
  | "plan_too_thin"
  | "no_open_step"
  | "steps_incomplete"
  | "check_open"
  | "self_explanation_missing";

export type PhaseCheck = { ok: true } | { ok: false; code: PhaseDenial };

/** M-01: forward one phase at a time with its exit condition, back freely. */
export function nextPhase(from: Phase, to: Phase, facts: PhaseFacts): PhaseCheck {
  if (!PHASES.includes(from) || !PHASES.includes(to)) return { ok: false, code: "unknown_phase" };
  const here = PHASES.indexOf(from);
  const there = PHASES.indexOf(to);
  if (there < here) return { ok: true };
  if (there === here) return { ok: false, code: "phase_not_allowed" };
  if (there !== here + 1) return { ok: false, code: "phase_not_allowed" };

  if (to === "planned" && !(facts.goalSet && facts.planNodes >= 3)) {
    return { ok: false, code: facts.goalSet ? "plan_too_thin" : "goal_missing" };
  }
  if (to === "teaching" && facts.openSteps < 1) return { ok: false, code: "no_open_step" };
  if (to === "closing") {
    if (facts.openChecks > 0) return { ok: false, code: "check_open" };
    if (!reachedHalfOfPlan(facts)) return { ok: false, code: "steps_incomplete" };
  }
  if (to === "done") {
    if (facts.openChecks > 0) return { ok: false, code: "check_open" };
    if (!facts.selfExplained) return { ok: false, code: "self_explanation_missing" };
  }
  return { ok: true };
}

/** M-01/M-11: at least half the plan accepted, rounded up. */
export function reachedHalfOfPlan(facts: Pick<PhaseFacts, "planNodes" | "acceptedSteps">): boolean {
  if (facts.planNodes < 1) return false;
  return facts.acceptedSteps >= Math.ceil(facts.planNodes / 2);
}

export type Denial = { ok: false; code: string };

/** M-07: a plan node without a purpose or a readiness test is a table of contents. */
export function checkPlanNode(input: { title: string; why: string; readyWhen: string }): { ok: true } | Denial {
  if (input.title.trim() === "") return { ok: false, code: "plan_title_missing" };
  if (input.why.trim() === "") return { ok: false, code: "plan_needs_purpose" };
  if (input.readyWhen.trim() === "") return { ok: false, code: "plan_needs_ready_when" };
  return { ok: true };
}

/** M-07: a goal needs the test that says the topic was understood. */
export function checkGoal(input: { aim: string; readyWhen: string }): { ok: true } | Denial {
  if (input.aim.trim() === "") return { ok: false, code: "goal_aim_missing" };
  if (input.readyWhen.trim() === "") return { ok: false, code: "goal_needs_ready_when" };
  return { ok: true };
}

/** M-02: only a server verdict of passed lets a step be accepted. */
export function checkStepAccept(step: { hasCheck: boolean; verdict: "passed" | "not_yet" | null; accepted: boolean }):
  { ok: true } | Denial {
  if (step.accepted) return { ok: false, code: "already_accepted" };
  if (!step.hasCheck) return { ok: false, code: "step_without_check" };
  if (step.verdict !== "passed") return { ok: false, code: step.verdict === null ? "check_unanswered" : "check_not_passed" };
  return { ok: true };
}

/** M-08: a claim leans on accepted claims, or says it is the root of the topic. */
export function checkClaimDependencies(input: { dependencies: string[]; isRoot: boolean }): { ok: true } | Denial {
  if (input.isRoot) return input.dependencies.length === 0 ? { ok: true } : { ok: false, code: "root_has_dependencies" };
  if (input.dependencies.length === 0) return { ok: false, code: "claim_needs_support" };
  return { ok: true };
}

/** M-09: a contradiction names what it rests on and how it ended. */
export function checkContradiction(input: { evidence: string; outcome?: "kept" | "replaced" }): { ok: true } | Denial {
  if (input.evidence.trim() === "") return { ok: false, code: "contradiction_needs_evidence" };
  if (input.outcome !== undefined && input.outcome !== "kept" && input.outcome !== "replaced") {
    return { ok: false, code: "contradiction_outcome_unknown" };
  }
  return { ok: true };
}

/**
 * M-04: presentation order derived from the check id, so a reload shows the
 * same order and the stored position of the key cannot leak.
 */
export function optionOrder(checkId: string, count: number): number[] {
  const indices = Array.from({ length: count }, (_, i) => i);
  let state = fnv1a(checkId);
  for (let i = indices.length - 1; i > 0; i -= 1) {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = state;
    x ^= x >>> 15;
    x = Math.imul(x, 0x85ebca6b) >>> 0;
    x ^= x >>> 13;
    // `^` returns a signed 32-bit int; without `>>> 0` the remainder can be -1
    // and the swap writes outside the array.
    const j = (x >>> 0) % (i + 1);
    const swap = indices[i]!;
    indices[i] = indices[j]!;
    indices[j] = swap;
  }
  return indices;
}

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** Answer "I don't know": confidence zero, kept as its own signal (M-10). */
export const UNKNOWN_CONFIDENCE = 0;

export type Verdict = { status: "passed" | "not_yet"; reason: string };

/**
 * The verdict as it goes to the screen: `reason` stays raw (the transcript and
 * old clients read it), `reason_code` names the mechanism and `reason_data`
 * carries what the dictionary needs (a shown position, the grader's own words).
 * The screen owns the human sentence; the server owns this split (docs/tool-contracts).
 */
export type VerdictWire = Verdict & { reason_code: string; reason_data?: { text?: string } };

const VERDICT_CODES = new Set(["matched", "reference_covered", "unknown_admitted", "learner_unknown", "no_answer", "reference_item"]);

/** Comparison key: case, ё, punctuation and repeated spaces are levelled. */
export function wordsKey(text: string): string {
  return text.toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/**
 * How many words in a row a question must share with the node it names before
 * it is guilty of quoting it (M-16, the leak rule of `check_ask(claimId)`).
 * Measured in tokens, not characters: a shared topic is a couple of lone words
 * or a three-word case phrase («в замкнутой системе»), while a verbatim clause
 * of the node's sentence is four or more tokens in a row («энтропия замкнутой
 * системы не убывает»). A character run cannot tell these apart — the judge
 * measured a legitimate question biting the old 20-char rule precisely because
 * the topic phrase is 20+ characters long. Four is the first number that
 * separates quote from topic on the pairs both roles measured; pinned in
 * `docs/method.md` too — the document is the contract.
 */
export const LEAK_MIN_TOKENS = 4;

/**
 * The longest stretch of consecutive words shared by two compared texts
 * (longest common substring over tokens, rolling row — texts are question-
 * sized). Callers normalise both sides with `wordsKey` first, so case, ё,
 * punctuation and whitespace tricks buy nobody anything; the token split then
 * makes every run start and end on a word boundary, which is what the eye
 * actually reads as «the same words».
 */
export function longestSharedTokenRun(a: string, b: string): number {
  // Question-sized texts by contract, but a caller cannot make the comparison
  // quadratic on a whim: only the first few hundred tokens of each side take part.
  const xs = a.split(" ").filter((t) => t !== "").slice(0, 500);
  const ys = b.split(" ").filter((t) => t !== "").slice(0, 500);
  let best = 0;
  let previous: number[] = new Array<number>(ys.length + 1).fill(0);
  for (let i = 1; i <= xs.length; i += 1) {
    const current: number[] = new Array<number>(ys.length + 1).fill(0);
    for (let j = 1; j <= ys.length; j += 1) {
      if (xs[i - 1] === ys[j - 1]) {
        const value = (previous[j - 1] ?? 0) + 1;
        current[j] = value;
        if (value > best) best = value;
      }
    }
    previous = current;
  }
  return best;
}

/** How long the grader's own sentence may be on the wire. */
export const JUDGE_NOTE_LIMIT = 300;

/** Ceilings for the text a model writes into the base (stem, options, reference,
 * goal, plan): a long one inflates the fact block beyond any transcript trim. */
export const MODEL_FIELD_LIMITS = {
  stem: 800,
  option: 200,
  reference: 1500,
  aim: 500,
  readyWhen: 500,
  title: 200,
  why: 500,
  // The search line is model-written and screen-shown (journal); it obeys the
  // same ceilings as every other model field.
  q: 200,
  // Node text and contradiction evidence are model-written too; the map and
  // the node screen show them as they landed, so they carry ceilings as well.
  claim: 600,
  evidence: 1000,
  // Probe observations are re-read into the fact block every turn; uncapped
  // sign/note let one verbose probe weigh on every later turn.
  sign: 200,
  note: 500,
} as const;

/**
 * B1: the grader is handed the reference to compare against, and models quote
 * it back — a missing-item that sits (word-wise) inside the reference would
 * carry the key onto the learner's card through the judge's own words. The
 * server cuts those items. A real gap — the learner's own omission, told in
 * other words — is not a substring of the reference and survives untouched.
 * When nothing survives, the reason is the neutral code `reference_item`: the
 * card still says what happened without quoting what the answer should have
 * been. Long notes are cut at JUDGE_NOTE_LIMIT.
 */
/**
 * Echo predicate (echo2, decided with Sentry over his live measures).
 * An item is an echo when either:
 *  — it wholly contains a reference POINT (any frame around it — a lead, a
 *    tail, a colon, quotes — is costume, not content). Short points (under
 *    four words: «dS=0», «КПД<1») are skipped: honest hints quote them whole;
 *  — or it shares a run of ≥6 reference words AND that run is at least half
 *    the item: two such leaks measured 9/11 and 7/14 words, the longest
 *    honest shared term measured 4 — the gap between them is the threshold.
 * Counts come from the same pass: echoes = items − kept, so an empty item
 * (never kept, never a hint) cannot make the «N из M» line lie.
 */
const NEAR_VERBATIM_RUN = 6;
// A run this long is a quote whatever the item's length: diluting it with a
// longer frame is the oldest costume (Sentry's 44% leak).
const ABSOLUTE_RUN = 8;
// Four, not six: 4–5-word points are the most frequent size, and at six they
// walked onto the wire again (Sentry measured 6 of 8 leak forms). The cost of
// four — a fragment torn off by the «: , .» splitting — measured zero false
// cuts on the live corpus (9/9 quotes cut alike, no honest hint lost).
const MIN_CONTAINED_POINT = 4;

function referencePoints(reference: string): string[] {
  return reference
    .split(/[;:,.\n•]+/)
    .map(wordsKey)
    .filter((point) => point !== "");
}

function sharedRun(item: readonly string[], ref: string): number {
  let best = 0;
  for (let i = 0; i + best < item.length; i += 1) {
    // The window must stay inside the item: a short slice matched as a long k
    // is how «на n» became a nine-word run.
    for (let k = item.length - i; k > best; k -= 1) {
      // Spaces around the gram: without them «на» is found inside «накладная».
      if (ref.includes(" " + item.slice(i, i + k)!.join(" ") + " ")) {
        best = k;
        break;
      }
    }
  }
  return best;
}

function isEchoItem(item: string, points: readonly string[], ref: string): boolean {
  const key = wordsKey(item);
  if (key === "" || ref === "") return false;
  const keyPad = " " + key + " ";
  if (
    points.some((point) => point.split(" ").length >= MIN_CONTAINED_POINT && keyPad.includes(" " + point + " "))
  ) {
    return true;
  }
  const words = key.split(" ").filter((one) => one !== "");
  const run = sharedRun(words, ref);
  // A whole item that is reference text (≥5 words) is a quote, not a term —
  // the honest shared terms measured at most four words.
  if (run === words.length && run >= 5) return true;
  if (run >= ABSOLUTE_RUN) return true;
  return run >= NEAR_VERBATIM_RUN && run * 2 >= words.length;
}

export type GraderReason = { reason: string; items: number; echoes: number };

export function graderReason(missing: readonly string[], reference: string): GraderReason {
  const points = referencePoints(reference);
  // Padded so every gram match sees word edges on both sides.
  const ref = " " + wordsKey(reference) + " ";
  const kept = missing.filter((item) => wordsKey(item) !== "" && !isEchoItem(item, points, ref));
  const counts = { items: missing.length, echoes: missing.length - kept.length };
  if (kept.length === 0) return { reason: "reference_item", ...counts };
  const joined = kept.map((item) => item.trim()).join("; ");
  const trimmed = joined.length <= JUDGE_NOTE_LIMIT ? joined : `${joined.slice(0, JUDGE_NOTE_LIMIT - 1)}…`;
  return { reason: trimmed, ...counts };
}

export function verdictWire(verdict: Verdict): VerdictWire {
  // The mismatched reason carries the STORED position, which the learner has
  // no way to map back to the shown one — the screen never needs it.
  if (/^mismatched:\d+$/.test(verdict.reason)) return { ...verdict, reason_code: "mismatched" };
  // The learner admitting «I don't know» reaches us under two spellings; both mean one thing.
  if (verdict.reason === "learner_unknown") return { ...verdict, reason_code: "unknown_admitted" };
  if (VERDICT_CODES.has(verdict.reason)) return { ...verdict, reason_code: verdict.reason };
  // Anything else is the grader's own sentence about this answer — verbatim data, not a code.
  return { ...verdict, reason_code: "judge_note", reason_data: { text: verdict.reason } };
}

/** M-06: the server decides a choice answer from the stored key. */
export function verdictForChoice(key: number, picked: number | null, admittedUnknown: boolean): Verdict {
  if (admittedUnknown) return { status: "not_yet", reason: "unknown_admitted" };
  if (picked === null) return { status: "not_yet", reason: "no_answer" };
  return picked === key ? { status: "passed", reason: "matched" } : { status: "not_yet", reason: `mismatched:${picked}` };
}

/** M-06: the grader's answer is validated, not trusted. */
export function parseJudgeVerdict(payload: unknown): Verdict | Denial {
  if (typeof payload !== "object" || payload === null) return { ok: false, code: "judge_shape" };
  const row = payload as Record<string, unknown>;
  if (row.status !== "passed" && row.status !== "not_yet") return { ok: false, code: "judge_shape" };
  const missing = Array.isArray(row.missing) ? row.missing.filter((item): item is string => typeof item === "string") : [];
  if (row.status === "not_yet" && missing.length === 0) return { ok: false, code: "judge_missing_reason" };
  return { status: row.status, reason: missing.join("; ") };
}

export const CALIBRATION_MIN_CHECKS = 5;

export type CalibrationEntry = { confidence: number; correct: boolean };
export type Calibration =
  | { ready: false; checks: number; needMore: number }
  | { ready: true; checks: number; brier: number };

/** M-10: Brier score over answered checks, shown only once it means something. */
export function calibration(entries: readonly CalibrationEntry[]): Calibration {
  if (entries.length < CALIBRATION_MIN_CHECKS) {
    return { ready: false, checks: entries.length, needMore: CALIBRATION_MIN_CHECKS - entries.length };
  }
  let sum = 0;
  for (const entry of entries) {
    const predicted = Math.min(100, Math.max(0, entry.confidence)) / 100;
    const actual = entry.correct ? 1 : 0;
    sum += (predicted - actual) ** 2;
  }
  return { ready: true, checks: entries.length, brier: sum / entries.length };
}

/** Tool capabilities a lesson can hold (docs/method.md, «Права инструментов»). */
export const CAPABILITIES = [
  "phase.write",
  "probe.write",
  "plan.write",
  "step.write",
  "step.accept",
  "check.write",
  "graph.write",
  "graph.read",
  "lesson.finish",
  "notes.read",
] as const;

export type Capability = (typeof CAPABILITIES)[number];

/**
 * What a phase is allowed to do. `notes.read` is absent on purpose: it comes
 * from imported material, not from a phase (stage 5). Conditions a tool has
 * beyond its capability ("this step is open") are checked where they are true.
 */
export const PHASE_CAPABILITIES: Record<Phase, readonly Capability[]> = {
  start: ["phase.write", "probe.write", "graph.read"],
  probing: ["phase.write", "probe.write", "plan.write", "graph.read"],
  planned: ["phase.write", "plan.write", "step.write", "graph.read"],
  teaching: ["phase.write", "step.write", "step.accept", "check.write", "graph.write", "graph.read"],
  closing: ["phase.write", "lesson.finish", "graph.read"],
  done: ["graph.read"],
};

export function capabilitiesFor(phase: Phase): readonly Capability[] {
  return PHASE_CAPABILITIES[phase] ?? [];
}

export const TURN_LIMITS = { toolCalls: 8, contextTokens: 20000 } as const;

/**
 * chars-per-token course for the context budget (item 15). Cyrillic-heavy
 * transcripts measured 2.84–3.04 chars/token on the live endpoint; the course
 * starts at the pessimistic floor of 2 and is re-measured after every model
 * call from that call's own usage, clamped so one odd call cannot run away.
 */
export const TOKEN_RATE = { start: 2, min: 2, max: 4 } as const;

export function tokenRate(chars: number, inputTokens: number): number {
  if (!(chars > 0) || !(inputTokens > 0)) return TOKEN_RATE.start;
  return Math.min(TOKEN_RATE.max, Math.max(TOKEN_RATE.min, chars / inputTokens));
}

export type TurnState = { toolCalls: number; contextTokens: number | null };

/** M-13: a limit is a recorded fact with a name, not a silent cut. */
export function limitHit(state: TurnState, limits = TURN_LIMITS): "tool_calls" | "context" | null {
  if (state.toolCalls > limits.toolCalls) return "tool_calls";
  if (state.contextTokens !== null && state.contextTokens > limits.contextTokens) return "context";
  return null;
}
