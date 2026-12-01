import {
  appendEvent,
  createCheck,
  ensureLesson,
  getLesson,
  gradeCheck,
  openCheckOf,
  setAim,
  setPhase,
  tailSeq,
  type Db,
} from "@lth/data";
import {
  capField,
  MODEL_FIELD_LIMITS,
  canUse,
  shownOrder,
  type Capability,
  type Phase,
} from "@lth/domain";
import type { ChatRequest, Message, Transport } from "@lth/models";

type Tool = {
  capability: Capability;
  description: string;
  run: (db: Db, sessionId: string, args: Record<string, unknown>) => { ok: boolean; message: string };
};

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const errMessage = (error: unknown): string => String(error instanceof Error ? error.message : error);

/** Tools the model can call. Availability comes from the phase, not from the
 * prompt: a tool the phase does not grant is absent from the schema list. */
export const TOOLS: Record<string, Tool> = {
  say: {
    capability: "say",
    description: "Сказать ученику что-то текстом (часть урока).",
    run: (db, sessionId, args) => {
      const text = capField(str(args.text), MODEL_FIELD_LIMITS.reference);
      if (text === "") return { ok: false, message: "пустая реплика не пишется" };
      appendEvent(db, { sessionId, type: "say", actor: "teacher", payload: { text } });
      return { ok: true, message: "сказано" };
    },
  },
  aim_set: {
    capability: "aim.set",
    description: "Зафиксировать цель урока и критерий готовности (оба обязательны).",
    run: (db, sessionId, args) => {
      try {
        setAim(db, sessionId, str(args.aim), str(args.ready_when));
        appendEvent(db, {
          sessionId,
          type: "aim",
          actor: "teacher",
          payload: { aim: capField(str(args.aim), MODEL_FIELD_LIMITS.aim), ready_when: capField(str(args.ready_when), MODEL_FIELD_LIMITS.readyWhen) },
        });
        return { ok: true, message: "цель принята" };
      } catch (error) {
        return { ok: false, message: errMessage(error) };
      }
    },
  },
  phase_set: {
    capability: "phase.move",
    description: "Перевести урок в фазу: probing, planned, teaching, held.",
    run: (db, sessionId, args) => {
      try {
        const lesson = setPhase(db, sessionId, str(args.phase) as Phase);
        appendEvent(db, { sessionId, type: "phase", actor: "server", payload: { phase: lesson.phase } });
        return { ok: true, message: `фаза ${lesson.phase}` };
      } catch (error) {
        return { ok: false, message: errMessage(error) };
      }
    },
  },
  check_ask: {
    capability: "check.ask",
    description: "Задать проверку выбора: вопрос, 2+ вариантов, индекс правильного ответа.",
    run: (db, sessionId, args) => {
      try {
        const options = Array.isArray(args.options) ? args.options.map((o) => str(o)).filter((o) => o !== "") : [];
        const check = createCheck(db, {
          sessionId,
          prompt: capField(str(args.prompt), MODEL_FIELD_LIMITS.stem),
          options: options.map((o) => capField(o, MODEL_FIELD_LIMITS.option)),
          correctIndex: Number(args.correct_index) | 0,
        });
        // What goes on the wire: order is seeded by the id, the key stays in the base.
        const shown = shownOrder(check.id, check.options.length).map((i) => check.options[i]);
        appendEvent(db, {
          sessionId,
          type: "check",
          actor: "teacher",
          payload: { check_id: check.id, prompt: check.prompt, options: shown },
        });
        return { ok: true, message: `проверка ${check.id} задана` };
      } catch (error) {
        return { ok: false, message: errMessage(error) };
      }
    },
  },
};

export function toolsFor(phase: Phase): string[] {
  return Object.entries(TOOLS)
    .filter(([, tool]) => canUse(phase, tool.capability))
    .map(([name]) => name);
}

function schemasFor(phase: Phase): unknown[] {
  return toolsFor(phase).map((name) => ({
    type: "function",
    function: { name, description: TOOLS[name]?.description ?? "", parameters: { type: "object" } },
  }));
}

export type TurnResult = {
  tail: number;
  usage: { input: number; output: number };
  stop: string;
  limitHit: boolean;
};

const MAX_TOOL_CALLS_PER_TURN = 12;

/**
 * One teacher turn: the model answers, tools run under phase rights, results
 * ride back to the model, the loop ends on a plain text answer or the budget.
 * Every effect is an event; the transcript is the lesson's memory.
 */
export async function runTurn(
  db: Db,
  transport: Transport,
  sessionId: string,
  baseRequest: (sessionId: string) => ChatRequest,
): Promise<TurnResult> {
  ensureLesson(db, sessionId);
  const usage = { input: 0, output: 0 };
  const messages: Message[] = [...baseRequest(sessionId).messages];
  let calls = 0;
  let stop = "stop";
  let limitHit = false;

  for (let round = 0; round <= MAX_TOOL_CALLS_PER_TURN; round += 1) {
    const phase = getLesson(db, sessionId).phase;
    const reply = await transport.chat({ messages, tools: schemasFor(phase) });
    usage.input += reply.usage?.input ?? 0;
    usage.output += reply.usage?.output ?? 0;
    stop = reply.stop;
    if (reply.toolCalls.length === 0) break;

    messages.push({ role: "assistant", content: reply.text, toolCalls: reply.toolCalls });
    for (const call of reply.toolCalls) {
      const tool = TOOLS[call.name];
      const currentPhase = getLesson(db, sessionId).phase;
      let result: { ok: boolean; message: string };
      if (calls >= MAX_TOOL_CALLS_PER_TURN) {
        limitHit = true;
        appendEvent(db, {
          sessionId,
          type: "limit_hit",
          actor: "server",
          payload: { limit: "tool_calls", max: MAX_TOOL_CALLS_PER_TURN },
        });
        result = { ok: false, message: "бюджет хода исчерпан" };
      } else if (tool === undefined || !canUse(currentPhase, tool.capability)) {
        result = { ok: false, message: "инструмент недоступен в этой фазе" };
        appendEvent(db, {
          sessionId,
          type: "tool_denied",
          actor: "server",
          payload: { tool: call.name, phase: currentPhase },
        });
      } else {
        result = tool.run(db, sessionId, (call.args ?? {}) as Record<string, unknown>);
      }
      calls += 1;
      messages.push({ role: "system", content: `результат ${call.name}: ${result.message}` });
    }
    if (limitHit) break;
  }
  return { tail: tailSeq(db, sessionId), usage, stop, limitHit };
}

/** The learner answers an open check; the verdict is computed here (M-02). */
export function answerCheck(
  db: Db,
  sessionId: string,
  checkId: string,
  answer: "pass" | "unknown" | number,
): { ok: true; status: 200; verdict: string } | { ok: false; status: 400 | 409; error: string } {
  const open = openCheckOf(db, sessionId);
  if (open === undefined || open.id !== checkId) {
    return { ok: false, status: 409, error: "эта проверка не открыта" };
  }
  try {
    const graded = gradeCheck(db, checkId, answer);
    appendEvent(db, {
      sessionId,
      type: "verdict",
      actor: "server",
      payload: { check_id: checkId, verdict: graded.verdict },
    });
    return { ok: true, status: 200, verdict: graded.verdict };
  } catch (error) {
    return { ok: false, status: 400, error: errMessage(error) };
  }
}
