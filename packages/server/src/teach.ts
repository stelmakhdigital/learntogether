import {
  appendEvent,
  createCheck,
  ensureLesson,
  getLesson,
  gradeCheck,
  gradedCheckCount,
  graphWindow,
  linkNodes,
  openCheckOf,
  savePositions,
  setAim,
  setPhase,
  tailSeq,
  unpositionedNodeIds,
  upsertNode,
  type Db,
} from "@lth/data";
import {
  capField,
  computeLayout,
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
  /** Argument shape shown to the model — an empty schema is an invitation to guess. */
  parameters: Record<string, unknown>;
  run: (db: Db, sessionId: string, args: Record<string, unknown>) => { ok: boolean; message: string };
};

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const errMessage = (error: unknown): string => String(error instanceof Error ? error.message : error);

/** Models stringify nested values under load; an array arrives as JSON text or
 * newline soup. Accept the three shapes, refuse everything else. */
function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => (typeof v === "string" ? v : JSON.stringify(v) ?? ""));
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed)) return parsed.map((v) => (typeof v === "string" ? v : JSON.stringify(v) ?? ""));
    } catch {
      // fall through to the line split below
    }
    return value.split("\n").map((line) => line.trim()).filter((line) => line !== "");
  }
  return [];
}

/** Tools the model can call. Availability comes from the phase, not from the
 * prompt: a tool the phase does not grant is absent from the schema list. */
export const TOOLS: Record<string, Tool> = {
  say: {
    capability: "say",
    description: "Сказать ученику что-то текстом (часть урока).",
    parameters: {
      type: "object",
      properties: { text: { type: "string", description: "текст реплики" } },
      required: ["text"],
    },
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
    parameters: {
      type: "object",
      properties: {
        aim: { type: "string", description: "цель урока" },
        ready_when: { type: "string", description: "как ученик поймёт, что готов" },
      },
      required: ["aim", "ready_when"],
    },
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
    parameters: {
      type: "object",
      properties: { phase: { type: "string", enum: ["probing", "planned", "teaching", "held"] } },
      required: ["phase"],
    },
    run: (db, sessionId, args) => {
      try {
        const from = getLesson(db, sessionId).phase;
        const to = str(args.phase) as Phase;
        // The method holds the door: probing closes only over a graded check.
        if (from === "probing" && to === "planned" && gradedCheckCount(db, sessionId) === 0) {
          return { ok: false, message: "из probing в planned пускаем только после оценённой проверки" };
        }
        const lesson = setPhase(db, sessionId, to);
        appendEvent(db, { sessionId, type: "phase", actor: "server", payload: { phase: lesson.phase } });
        return { ok: true, message: `фаза ${lesson.phase}` };
      } catch (error) {
        return { ok: false, message: errMessage(error) };
      }
    },
  },
  check_ask: {
    capability: "check.ask",
    description: "Задать проверку выбора: вопрос, 2-4 варианта, индекс правильного ответа.",
    parameters: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "вопрос проверки" },
        options: { type: "array", items: { type: "string" }, description: "2-4 варианта ответа" },
        correct_index: { type: "integer", description: "индекс правильного варианта (0-based)" },
      },
      required: ["prompt", "options", "correct_index"],
    },
    run: (db, sessionId, args) => {
      try {
        const options = asStringArray(args.options);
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

/** What the teacher is told about the current phase — short, per-phase, and
 * always true because the tools enforce the same rules. */
export function teacherBriefing(phase: Phase): string {
  switch (phase) {
    case "start":
      return 'Фаза start: спроси, что ученик уже знает о теме (say), затем предложи цель с критерием готовности (aim_set) и иди в probing (phase_set "probing").';
    case "probing":
      return "Фаза probing: одной проверкой (check_ask) оцени уровень; по результату поймай цель и иди в planned (phase_set).";
    case "planned":
      return "Фаза planned: опиши маршрут урока (say) и начинай обучение (phase_set teaching).";
    case "teaching":
      return "Фаза teaching: объясняй кратко (say), проверяй пониманием (check_ask) после каждого куска; не переходи дальше без вердикта.";
    case "held":
      return "Фаза held: подведи итог (say) и предложи, что повторить позже.";
  }
}

function schemasFor(phase: Phase): unknown[] {
  return toolsFor(phase).map((name) => ({
    type: "function",
    function: { name, description: TOOLS[name]?.description ?? "", parameters: TOOLS[name]?.parameters ?? { type: "object" } },
  }));
}

export type TurnResult = {
  tail: number;
  usage: { input: number; output: number };
  stop: string;
  limitHit: boolean;
  /** Which transport produced the numbers — every visible figure names it. */
  source: string;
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
        if (!result.ok) {
          // Why the model was refused is transcript, not a log line: the screen
          // shows what the turn did, limits included (M-10).
          appendEvent(db, {
            sessionId,
            type: "tool_failed",
            actor: "server",
            payload: { tool: call.name, why: result.message },
          });
        }
      }
      calls += 1;
      // Tool results ride as user-role annotations: templates forbid system
      // messages after the first one.
      messages.push({ role: "user", content: `[сервер] результат ${call.name}: ${result.message}` });
    }
    if (limitHit) break;
  }
  return { tail: tailSeq(db, sessionId), usage, stop, limitHit, source: transport.label };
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
    // M-08 minimal: a correct answer births a knowledge node, tied to the lesson.
    if (graded.verdict === "correct") {
      const node = upsertNode(db, { title: graded.prompt, sessionId });
      const lesson = getLesson(db, sessionId);
      if (lesson.aim !== null) {
        const aim = upsertNode(db, { title: lesson.aim, kind: "aim", sessionId });
        linkNodes(db, { from: node.id, to: aim.id, kind: "supports" });
      }
      appendEvent(db, {
        sessionId,
        type: "node",
        actor: "server",
        payload: { node_id: node.id, title: node.title, from: "verdict" },
      });
    }
    return { ok: true, status: 200, verdict: graded.verdict };
  } catch (error) {
    return { ok: false, status: 400, error: errMessage(error) };
  }
}

/**
 * The graph read model: stored positions, and a one-time deterministic layout
 * for anything new. The client renders this picture; it never simulates its own.
 */
export function readGraph(db: Db, limit?: number) {
  if (unpositionedNodeIds(db).length > 0) {
    const { nodes, edges } = graphWindow(db, limit ?? 20_000);
    const fresh = computeLayout(
      nodes.filter((node) => node.x === 0 && node.y === 0),
      edges.map((edge) => ({ from: edge.from_node, to: edge.to_node })),
      { seedText: nodes.map((node) => node.id).join("|") },
    );
    savePositions(
      db,
      fresh.map((point) => ({ id: point.id, x: point.x, y: point.y })),
    );
  }
  return graphWindow(db, limit);
}
