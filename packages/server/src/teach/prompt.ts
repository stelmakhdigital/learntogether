import {
  capabilities,
  claimsOf,
  currentGoal,
  currentPhase,
  currentStep,
  type Db,
  type EventRow,
  getSession,
  heldClaims,
  lastEventSeq,
  listEvents,
  observations,
  openCheckOf,
  planNodes,
  steps,
  verdictCounts,
  verdictDetail,
  viewOf,
} from "@lth/data";
import { TURN_LIMITS, type Phase } from "@lth/domain";
import { rateOf } from "./rates.ts";
import type { Message } from "@lth/models";
import { toolJournal, toolSchemas } from "./tools.ts";

/**
 * M-13: how much of the lesson the teacher is shown. The window is the tail of
 * the transcript, so an old lesson does not grow the request forever; the
 * numbers of what was left out come back with the prompt, so the screen can
 * name its source instead of showing "контекст: 12 000" out of nowhere.
 */
export const TRANSCRIPT_CAP = 40;

/** How many nodes of the plan fit in the facts block. */
const PLAN_LINES = 6;

const VOICE = [
  "Ты учитель. Ты учишь человека разбираться в теме, а не выдаёшь ему готовый ответ.",
  "",
  "Как ты работаешь:",
  "- Сначала меряешь, что человек уже держит (probe_record), и только потом ставишь цель и строишь план.",
  "- На каждый шаг — своя проверка. Пока проверка не пройдена, шага нет и нового шага тоже нет.",
  "- Хвалишь после ответа ученика. Похвала до ответа — это обман, а не поддержка.",
  "- Шаг принимаешь, когда проверка пройдена и слышно слово ученика: на свободной проверке — своё объяснение, на выборной карточке — «почему выбрал так»; без этого слова спроси, а не принимай молча.",
  "- Отказ инструмента — факт о твоём запросе, а не препятствие: прочитай код и подсказку и поправь ход.",
  "- Узел знания записываешь из принятого шага, с опорами на то, что уже держится.",
  "- Услышал уверенно произнесённое, что противоречит принятому, — зови contradiction_open с основанием из ответов: узел встанет под вопрос; свежая принятая опора на него ответит сомнению и снимет знак.",
  "- Не выдумывай того, чего не случилось: если сервер этого не записал, этого нет.",
  "- «чего не хватило» в линии вердикта — для тебя: назови своими словами или намёком, дословно ученику не читай.",
  "",
  "Ученика не торопи и не перехваливай. Одно сообщение — один шаг вперёд.",
].join("\n");

/**
 * The verdict line for the teacher. `judge_note` keeps the grader's words;
 * `reference_item` hands a count only (A′): its detail is reference echo, and
 * a teacher who repeats it would walk the key onto the learner's screen.
 */
function spokenVerdict(db: Db, row: EventRow): Message | null {
  const data = payload(row);
  const checkId = String(data.check_id);
  if (data.reason_code !== "reference_item") return spoken(row, verdictDetail(db, checkId));
  // Counted by the grader pass before the items were joined into a string —
  // re-splitting the detail on «; » inflates M on items that carry one inside.
  const counts = verdictCounts(db, checkId);
  return counts === null ? spoken(row) : spoken(row, null, { n: counts.echoes, m: counts.items });
}

function payload(row: EventRow): Record<string, unknown> {
  return typeof row.payload === "object" && row.payload !== null ? (row.payload as Record<string, unknown>) : {};
}

/**
 * One transcript line never enters the window whole-longer: a monologuing
 * reasoning model writes thousands of characters per turn, and a transcript
 * of such turns overflows the turn budget no matter how few of them fit.
 * The head of a line is where the question and the point live; the tail
 * goes with the cut said out loud.
 */
export const TRANSCRIPT_LINE_CAP = 1200;

function capLine(text: string): string {
  if (text.length <= TRANSCRIPT_LINE_CAP) return text;
  return `${text.slice(0, TRANSCRIPT_LINE_CAP)}\n[реплика длиннее — остальное отсечено для бюджета хода]`;
}

function spoken(row: EventRow, detail: string | null = null, echo: { n: number; m: number } | null = null): Message | null {
  if (row.type === "teacher_text") return { role: "assistant", content: capLine(String(payload(row).text ?? "")) };
  if (row.type === "answer") {
    const data = payload(row);
    if (data.unknown === true) return { role: "user", content: "Ученик сказал, что не знает (уверенность 0)" };
    // Named the way the learner saw it: free text, or the option's own words,
    // never the stored position of the shuffle (M-06).
    const said =
      typeof data.text === "string" && data.text !== ""
        ? data.text
        : typeof data.option === "string" && data.option !== ""
          ? `«${data.option}» (показан вариант ${String(Number(data.chosen) + 1)})`
          : `вариант ${String(Number(data.chosen) + 1)}`;
    return { role: "user", content: `Ученик ответил: ${said}; уверенность ${String(data.confidence ?? "?")}` };
  }
  if (row.type === "verdict") {
    // M-06: the voice may praise only after an answer, and praise without the
    // verdict would be a wish, not knowledge. The server's call is transcript —
    // under its code, not its raw internals: «mismatched:1» names the STORED
    // position, which even the teacher cannot map to the shown one (review 7).
    const data = payload(row);
    const code = String(data.reason_code ?? data.reason ?? "");
    // The grader's raw words live in the verdict table, not in the event
    // payload — they may quote the reference, and events reach the learner's
    // screen. The teacher owns the reference, so the detail is safe here and
    // only here: it is what «не хватает пункта эталона» actually was.
    const note = echo !== null
      ? // A′ (Sentry): an echo verdict hands the teacher a count, not words —
        // there is nothing to read aloud that is not already the reference.
        `недостаёт ${echo.n} из ${echo.m} пунктов эталона — назови их своими словами`
      : detail ?? ((data.reason_data as { text?: string } | undefined)?.text ?? "");
    return {
      role: "user",
      content: `Сервер: проверка ${String(data.check_id)} → ${String(data.status)}, ${code}${note ? `: ${note}` : ""}`,
    };
  }
  if (row.type === "turn_stopped") {
    // The learner stopped the previous turn; the teacher must know which of its
    // own lines were cut short, or it will continue mid-thought unnoticed.
    return { role: "user", content: `Ход учителя был остановлен учеником (записано ${String(payload(row).text_len ?? 0)} знаков)` };
  }
  if (row.type === "self_explanation") return { role: "user", content: `Ученик объяснил своё рассуждение: ${String(payload(row).text ?? "")}` };
  if (row.type === "say") return { role: "user", content: `Ученик сказал: ${String(payload(row).text ?? "")}` };
  return null;
}

function countBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(key(row), (counts.get(key(row)) ?? 0) + 1);
  return counts;
}

/** What the teacher is allowed to know right now, in words. Never the key. */
export function lessonFacts(db: Db, sessionId: string): string[] {
  return lessonFactsAndState(db, sessionId).lines;
}

/**
 * The same facts twice: prose for the model, and the three numbers the screen
 * renders from an i18n template. Every number carries the prose line it was
 * born from — «this digit is not from the air», provable by the title.
 */
export type LessonState = {
  plan: { value: number; source: string };
  held: { value: number; source: string };
  expectation: { code: "open_check" | "open_step" | "phase"; phase: Phase; source: string };
  /**
   * The right column, from the same base reads as the prose: every row on it
   * has its source event, the screen invents nothing. Plan nodes come whole —
   * the rail trims (10 + «… ещё N»), the server does not.
   */
  rail: {
    plan: { id: string; title: string; why: string; status: "done" | "now" | "queue" }[];
    held: string[];
  };
};

export function lessonFactsAndState(db: Db, sessionId: string): { lines: string[]; state: LessonState } {
  const phase = currentPhase(db, sessionId);
  const session = getSession(db, sessionId);
  const lines = [`Тема урока: ${session?.title ?? "?"}.`];
  const phaseLine = `Фаза: ${phase}. Возможности: ${capabilities(db, sessionId).join(", ") || "нет"}.`;
  lines.push(phaseLine);

  const goal = currentGoal(db, sessionId);
  lines.push(goal === null ? "Цели нет: goal_set с критерием готовности." : `Цель: ${goal.aim} — готовность: ${goal.ready_when}`);

  const nodes = planNodes(db, sessionId);
  const shown = nodes.slice(0, PLAN_LINES);
  const planLine = `План: ${nodes.length} узел(ов).`;
  lines.push(planLine);
  for (const node of shown) {
    lines.push(`  ${node.id} «${node.title}»${node.accepted_at === null ? "" : " (принят)"}`);
  }
  if (nodes.length > shown.length) lines.push(`  … ещё ${nodes.length - shown.length}`);

  const all = steps(db, sessionId);
  const open = all.filter((step) => step.status === "open");
  const stepsLine = `Шаги: принято ${all.filter((step) => step.status === "accepted").length}, открыто ${open.length}.`;
  lines.push(stepsLine);
  const current = currentStep(db, sessionId);
  if (current !== null) lines.push(`  открытый шаг: ${current.id}`);

  const check = openCheckOf(db, sessionId);
  let checkLine = "Открытых проверок нет.";
  if (check === null) {
    lines.push(checkLine);
  } else {
    const view = viewOf(db, check);
    checkLine = `Открытая проверка ${view.id} (${view.kind}): ${view.stem}`;
    lines.push(checkLine);
    if (view.options.length > 0) lines.push(`  варианты для ученика: ${view.options.map((text, index) => `${index + 1}) ${text}`).join(" | ")}`);
    // M-04, M-05: the key and the reference exist and stay on this side of the wire.
    if (check.kind === "explain" && check.reference !== null) lines.push("  эталон записан, ученику он не показывается.");
  }

  const seen = observations(db, sessionId);
  if (seen.length > 0) {
    const by = countBy(seen, (row) => row.relation);
    lines.push(`Замер: ${seen.length} наблюдений (${[...by].map(([relation, count]) => `${relation}×${count}`).join(", ")}).`);
  }

  const heldNow = heldClaims(db).length;
  const sessionClaims = claimsOf(db, sessionId).length;
  const heldLine = `Узлы: в этом уроке ${sessionClaims}, удержано всего ${heldNow}.`;
  lines.push(heldLine);
  const acceptedSteps = steps(db, sessionId).filter((step) => step.status === "accepted").length;
  if (acceptedSteps > sessionClaims) {
    // Watchdog: more accepted steps than nodes means the graph is starving one
    // step after its only birth moment (item 46, measured on 36 lessons). The
    // line stays tool-name-free — it reaches the learner's journal, and no
    // other fact line speaks English there; the teacher is called by the
    // step_accept hint instead.
    lines.push(`Принятые шаги без узлов: ${acceptedSteps - sessionClaims} — узел записывается из принятого шага.`);
  }

  const denials = toolJournal(db, sessionId, 50).filter((row) => row.denial !== null).slice(0, 3);
  if (denials.length > 0) lines.push(`Последние отказы: ${denials.map((row) => `${row.name}→${row.denial}`).join(", ")}.`);

  lines.push(
    `Предел хода: ${TURN_LIMITS.toolCalls} вызовов инструментов и ${TURN_LIMITS.contextTokens} токенов контекста; при пределее ход останавливается и записывается.`,
  );
  const expectation: LessonState["expectation"] =
    check !== null
      ? { code: "open_check", phase, source: checkLine }
      : open.length > 0
        ? { code: "open_step", phase, source: stepsLine }
        : { code: "phase", phase, source: phaseLine };
  const currentStepRow = currentStep(db, sessionId);
  const rail = {
    plan: nodes.map((node) => ({
      id: node.id,
      title: node.title,
      why: node.why,
      status: node.accepted_at !== null ? ("done" as const) : currentStepRow?.plan_node_id === node.id ? ("now" as const) : ("queue" as const),
    })),
    held: heldClaims(db, sessionId).map((claim) => claim.text),
  };
  return {
    lines,
    state: {
      plan: { value: nodes.length, source: planLine },
      held: { value: heldNow, source: heldLine },
      expectation,
      rail,
    },
  };
}

export type Prompt = {
  messages: Message[];
  /** What the transcript window holds: shown events out of total, with the cap. */
  events: { shown: number; total: number; cap: number };
};

/**
 * The teacher's messages for the next turn: one system block (voice plus the
 * facts the server can vouch for) and the tail of the transcript. Facts the
 * model might invent are not in the transcript: they are read from the base
 * every turn, so a lesson cannot argue with itself about what already happened.
 */
export function teacherPrompt(db: Db, sessionId: string, options: { cap?: number } = {}): Prompt {
  const cap = options.cap ?? TRANSCRIPT_CAP;
  const total = lastEventSeq(db, sessionId);
  const rows = listEvents(db, sessionId, { afterSeq: Math.max(0, total - cap) });

  const system = { role: "system" as const, content: [VOICE, "", "Ход урока:", ...lessonFacts(db, sessionId)].join("\n") };
  const spokenRows = rows
    .map((row) => ({ seq: row.seq, message: row.type === "verdict" ? spokenVerdict(db, row) : spoken(row) }))
    .filter((row) => row.message !== null);

  // The per-turn budget applies to what is actually sent. If the tail does not
  // fit, the oldest transcript lines drop — the alternative is worse: the turn
  // limit refuses every tool call while the transcript only grows, and the
  // teacher loses the power to act for the rest of the lesson (seen live at
  // ~8.2k with a reasoning model's monologues). Facts re-read from the base,
  // so dropping old lines costs no truth; the newest exchanges stay.
  // The course is measured per session from real usage (item 15): one fixed
  // chars/token was wrong in both directions across models — too tight for a
  // reasoning model's monologues, too loose for Cyrillic. Starts at the
  // pessimistic floor of 2 and clamps to 4.
  // The schemas ride along with every request, outside the transcript: a
  // budget that ignores them overshoots the limit on the turn's first
  // request (measured 27k against 20k live). They are the same size the
  // request will carry, so this is arithmetic, not a guess.
  const schemaChars = JSON.stringify(toolSchemas(db, sessionId)).length;
  const budgetChars = TURN_LIMITS.contextTokens * rateOf(sessionId) - schemaChars;
  let chars = system.content.length;
  for (const row of spokenRows) chars += row.message!.content.length;
  while (chars > budgetChars && spokenRows.length > 2) {
    chars -= spokenRows.shift()!.message!.content.length;
  }

  const messages: Message[] = [system, ...spokenRows.map((row) => row.message!)];
  // Chat templates of these models refuse a request that does not end with the
  // learner ("No user query found in messages"), and they are right in spirit:
  // the teacher is answering somebody. What we say is what the base holds — the
  // learner has not spoken since the teacher's last line.
  const last = messages[messages.length - 1]!;
  if (last.role !== "user") {
    const title = getSession(db, sessionId)?.title ?? "без названия";
    messages.push({
      role: "user",
      content:
        messages.length === 1
          ? `Ученик пришёл на урок по теме «${title}» и ещё ничего не сказал. Твой ход.`
          : "Ученик на последний вопрос ещё не ответил.",
    });
  }
  return { messages, events: { shown: spokenRows.length, total, cap } };
}
