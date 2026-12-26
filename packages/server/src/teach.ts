import { promptFor } from "./teach/prompts.ts";
import {
  appendEvent,
  createCheck,
  ensureLesson,
  getCheck,
  type LessonKind,
  getLesson,
  listEvents,
  gradeCheck,
  gradedPurposeCount,
  hasGradedPurposeOnNode,
  gradeFreeCheck,
  graphWindow,
  createCard,
  getNodeByTitle,
  linkContradiction,
  linkNodes,
  resolveContradictions,
  openCheckOf,
  savePositions,
  setAim,
  setPhase,
  tailSeq,
  markCovered,
  unpositionedNodeIds,
  reviewNode,
  upsertNode,
  addChain,
  enqueueJob,
  getSetting,
  listChains,
  type Db,
  type EventRow,
  getFsrsSettings,
} from "@lth/data";
import {
  capField,
  CHECK_PURPOSES,
  normalizeMark,
  type CheckPurpose,
  clampParams,
  computeLayout,
  nextPhases,
  type LayoutParams,
  MODEL_FIELD_LIMITS,
  canRunInBackground,
  canMove,
  canUse,
  parseEvaluatorVerdict,
  shownOrder,
  type Capability,
  type Phase,
  type Verdict,
} from "@lth/domain";
import type { ChatRequest, Message, Transport } from "@lth/models";

/** Phases the teacher may ask for; «start» the machine allows is the app's
 * reset button, not a teaching move, so it is not offered. */
const PHASE_CHOICES = ["probing", "planned", "teaching", "held"] as const;
/** Сколько пробов должно быть оценено, прежде чем метод отпустит рисовать
 * путь: один вопрос не показывает границу, он показывает одну точку. */
const PROBE_MIN = 3;

type Tool = {
  capability: Capability;
  description: string;
  /** Argument shape shown to the model — an empty schema is an invitation to guess. */
  parameters: Record<string, unknown>;
  run: (db: Db, sessionId: string, args: Record<string, unknown>) => { ok: boolean; message: string } | Promise<{ ok: boolean; message: string }>;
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
      const text = capField(str(args.text), MODEL_FIELD_LIMITS.say);
      if (text === "") return { ok: false, message: "пустая реплика не пишется" };
      appendEvent(db, { sessionId, type: "say", actor: "teacher", payload: { text } });
      return { ok: true, message: "сказано" };
    },
  },
  demo: {
    capability: "demo.build",
    description:
      "Заказать интерактивное демо: строитель (в фоне) напишет однофайловый HTML (vanilla JS + Canvas/SVG, без внешних запросов) по брифу и проверит его в headless-браузере; ученик увидит только проверенное. Бриф должен содержать всё, что знает строитель: понятие, параметры и регуляторы, взаимодействия, стиль. Ответь сразу ack — демо придёт в урок само.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "короткий заголовок карточки демо" },
        brief: { type: "string", description: "точный бриф для строителя: понятие, регуляторы, взаимодействия, формулы" },
      },
      required: ["title", "brief"],
    },
    run: (db, sessionId, args) => {
      const title = capField(str(args.title), MODEL_FIELD_LIMITS.say);
      const brief = str(args.brief).trim();
      if (title === "") return { ok: false, message: "нужен заголовок демо" };
      if (brief === "") return { ok: false, message: "нужен бриф для строителя демо" };
      enqueueJob(db, {
        kind: "demo",
        sessionId,
        instruction: `демо «${title}»`,
        payload: JSON.stringify({ title, brief }),
      });
      return { ok: true, message: "демо строится в фоне и придёт в урок после проверки" };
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
      properties: { phase: { type: "string", enum: [...PHASE_CHOICES] } },
      required: ["phase"],
    },
    run: (db, sessionId, args) => {
      try {
        const from = getLesson(db, sessionId).phase;
        const wanted = str(args.phase);
        // Фаза вне списка доходила до репозитория и возвращалась как
        // «ход probing ->  запрещён методом»: дырка вместо указания, и ученик
        // читал это как сломанное приложение.
        if (!(PHASE_CHOICES as readonly string[]).includes(wanted)) {
          return { ok: false, message: `нужна фаза из списка: ${PHASE_CHOICES.join(", ")}; пришла «${wanted}»` };
        }
        const to = wanted as Phase;
        if (!canMove(from, to)) {
          const legal = nextPhases(from).filter((phase) => (PHASE_CHOICES as readonly string[]).includes(phase));
          return { ok: false, message: `из фазы ${from} метод пускает в: ${legal.join(", ")}` };
        }
        // The method holds the door: probing closes only over a graded check.
        if (from === "probing" && to === "planned" && gradedPurposeCount(db, sessionId, "probe") < PROBE_MIN) {
          return {
            ok: false,
            message: `из probing в planned пускаем после ${PROBE_MIN} оценённых проб (purpose=probe), сейчас ${gradedPurposeCount(db, sessionId, "probe")}`,
          };
        }
        const lesson = setPhase(db, sessionId, to);
        appendEvent(db, { sessionId, type: "phase", actor: "server", payload: { phase: lesson.phase } });
        // Урок удержан — карта дополняется из него в фоне (дешёвой моделью),
        // пока урок занят: job ждёт своей очереди в feed.
        if (to === "held" && (getSetting(db, "graph_extract") ?? "") !== "off") {
          enqueueJob(db, { kind: "graph_extract", sessionId, instruction: "извлечь из урока понятия и цепочки вывода" });
        }
        return { ok: true, message: `фаза ${lesson.phase}` };
      } catch (error) {
        return { ok: false, message: errMessage(error) };
      }
    },
  },
  mark_covered: {
    capability: "graph.write",
    description:
      "Отметить, какие фрагменты материала закрыты узлом знания: покрытие считает сервер по этим отметкам, слово модели покрытием не считается (M-16). Фрагменты берутся из coverage урока (id вида «номер материала:номер фрагмента»).",
    parameters: {
      type: "object",
      properties: {
        node_title: { type: "string", description: "название узла, который закрывает фрагменты" },
        fragment_ids: { type: "array", items: { type: "string" }, description: "id фрагментов, закрытых этим узлом" },
      },
      required: ["node_title", "fragment_ids"],
    },
    run: (db, sessionId, args) => {
      const node = getNodeByTitle(db, str(args.node_title));
      if (node === undefined) {
        return { ok: false, message: "покрытие ставит узел, а не слово: такого узла ещё нет (он рождается из вердикта)" };
      }
      const ids = asStringArray(args.fragment_ids).slice(0, 40);
      if (ids.length === 0) return { ok: false, message: "нужен хотя бы один id фрагмента" };
      const result = markCovered(db, { sessionId, nodeId: node.id, fragmentIds: ids, seq: tailSeq(db, sessionId) });
      if (result.marked === 0) {
        return { ok: false, message: `ни одного знакомого фрагмента: ${result.unknown.slice(0, 3).join(", ")} — возьми id из coverage` };
      }
      appendEvent(db, {
        sessionId,
        type: "coverage",
        actor: "server",
        payload: { node_id: node.id, node_title: node.title, marked: result.marked, unknown: result.unknown.length },
      });
      return {
        ok: true,
        message: `закрыто фрагментов: ${result.marked}${result.unknown.length > 0 ? `, не нашлось: ${result.unknown.slice(0, 3).join(", ")}` : ""}`,
      };
    },
  },

  node_add: {
    capability: "graph.write",
    description:
      "Записать в граф новое понятие или вопрос, появившиеся в диалоге: назовал термин (ты или ученик) — запиши его сразу, иначе урок пройдёт, а карта не пополнится. Название сверяется регистронезависимо: дубликат не плодится, а возвращает существующий узел. Ссылку на существующий узел давай его именем с графа.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "название понятия (коротко, 2–7 слов)" },
        summary: { type: "string", description: "что это — одно предложение" },
        kind: { type: "string", enum: ["concept", "question"], description: "понятие или открытый вопрос" },
        link_to: { type: "string", description: "название существующего узла-основы (например, цель урока)" },
        link_kind: { type: "string", enum: ["supports", "requires"], description: "supports: опирается на link_to; requires: link_to нужно раньше" },
      },
      required: ["title"],
    },
    run: (db, sessionId, args) => {
      const title = capField(str(args.title), MODEL_FIELD_LIMITS.stem);
      if (title === "") return { ok: false, message: "узел без названия не рождается" };
      const kind = str(args.kind) === "question" ? "question" : "concept";
      const node = upsertNode(db, { title, kind, summary: capField(str(args.summary), MODEL_FIELD_LIMITS.reference), sessionId });
      let linked = "";
      const linkTo = str(args.link_to);
      if (linkTo !== "") {
        const parent = getNodeByTitle(db, linkTo);
        if (parent === undefined) {
          return { ok: true, message: `узел «${node.title}» записан; основу «${linkTo}» на графе нет — связал без неё` };
        }
        const edgeKind = str(args.link_kind) === "requires" ? "requires" : "supports";
        linkNodes(db, { from: node.id, to: parent.id, kind: edgeKind });
        linked = `, связь ${edgeKind} → «${parent.title}»`;
      }
      appendEvent(db, {
        sessionId,
        type: "node_add",
        actor: "server",
        payload: { node_id: node.id, title: node.title, kind, link_to: linkTo || null },
      });
      return { ok: true, message: `узел «${node.title}»${linked}` };
    },
  },

  link_add: {
    capability: "graph.write",
    description:
      "Связать два уже существующих узла графа (именами с графа): «опирается» (supports) или «требует предварительно» (requires). Противоречие — отдельным инструментом contradict.",
    parameters: {
      type: "object",
      properties: {
        from: { type: "string", description: "название узла-источника" },
        to: { type: "string", description: "название узла-цели" },
        kind: { type: "string", enum: ["supports", "requires"] },
      },
      required: ["from", "to", "kind"],
    },
    run: (db, sessionId, args) => {
      const a = getNodeByTitle(db, str(args.from));
      const b = getNodeByTitle(db, str(args.to));
      if (a === undefined || b === undefined) return { ok: false, message: "оба узла должны существовать: связь проводят между тем, что уже названо" };
      if (a.id === b.id) return { ok: false, message: "узел сам с собой не связывается" };
      linkNodes(db, { from: a.id, to: b.id, kind: str(args.kind) === "requires" ? "requires" : "supports" });
      appendEvent(db, { sessionId, type: "link", actor: "server", payload: { from: a.title, to: b.title, kind: str(args.kind) } });
      return { ok: true, message: `связь: ${a.title} → ${b.title}` };
    },
  },

  plan_set: {
    capability: "plan.write",
    description:
      "Нарисовать путь урока: минимальное дерево понятий от того, что ученик уже держит, до цели. Узлы: id — твой короткий slug (строчные латинские буквы, цифры, дефисы), он же метка на проверках; title — как шаг называется; summary — что шаг покрывает. Ребро [from, to]: from нужно раньше, чем to. Дерево можно переписать позже — новый план отменяет старый. Не больше 12 узлов: путь, а не энциклопедия; ничего вне пути к цели не преподаётся.",
    parameters: {
      type: "object",
      properties: {
        nodes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "slug: [a-z0-9-], 2-30 знаков" },
              title: { type: "string", description: "короткое название шага" },
              summary: { type: "string", description: "1-2 предложения: что шаг покрывает" },
            },
            required: ["id", "title"],
          },
        },
        edges: {
          type: "array",
          items: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 2 },
          description: "[предпосылка, зависимый] — id узлов",
        },
      },
      required: ["nodes", "edges"],
    },
    run: (db, sessionId, args) => {
      const rawNodes = Array.isArray(args.nodes) ? args.nodes : [];
      const nodes: { id: string; title: string; summary: string }[] = [];
      for (const raw of rawNodes.slice(0, 13)) {
        const n = raw as Record<string, unknown>;
        const id = str(n.id).trim();
        const title = capField(str(n.title), MODEL_FIELD_LIMITS.stem);
        if (!/^[a-z0-9-]{2,30}$/.test(id) || title === "") {
          return { ok: false, message: `узел «${id || "?"}»: нужен slug [a-z0-9-]{2,30} и непустой title` };
        }
        if (nodes.some((x) => x.id === id)) return { ok: false, message: `дубль id «${id}»` };
        nodes.push({ id, title, summary: capField(str(n.summary), MODEL_FIELD_LIMITS.reference) });
      }
      if (nodes.length === 0) return { ok: false, message: "план без узлов не рисуется" };
      if (nodes.length > 12) return { ok: false, message: "больше 12 узлов — это конспект, а не путь" };
      const edges: [string, string][] = [];
      const known = new Set(nodes.map((n) => n.id));
      for (const raw of Array.isArray(args.edges) ? args.edges : []) {
        const pair = asStringArray(raw);
        const from = pair[0] ?? "";
        const to = pair[1] ?? "";
        if (pair.length !== 2 || !known.has(from) || !known.has(to)) {
          return { ok: false, message: `ребро [${pair.join(", ")}]: концы должны быть id из nodes` };
        }
        if (from !== to) edges.push([from, to]);
      }
      // цикл в дереве пути — путь без конца; проверяем DFS по «раньше → позже»
      const adj = new Map<string, string[]>();
      for (const [from, to] of edges) adj.set(from, [...(adj.get(from) ?? []), to]);
      const state = new Map<string, number>();
      const acyclic = (id: string): boolean => {
        const s = state.get(id) ?? 0;
        if (s === 1) return false;
        if (s === 2) return true;
        state.set(id, 1);
        for (const next of adj.get(id) ?? []) if (!acyclic(next)) return false;
        state.set(id, 2);
        return true;
      };
      for (const n of nodes) if (!acyclic(n.id)) return { ok: false, message: "в пути цикл — уберите ребро, которое опирается на следствие" };
      const version = (db.prepare("select count(*) c from event where session_id = ? and type = 'plan'").get(sessionId) as { c: number }).c + 1;
      appendEvent(db, { sessionId, type: "plan", actor: "teacher", payload: { version, nodes, edges } });
      return { ok: true, message: `план v${version}: ${nodes.length} шагов, ${edges.length} связей` };
    },
  },

  chain_add: {
    capability: "graph.write",
    description:
      "Записать цепочку вывода: посылки, которые вместе влекут заключение («связь между фактами — сама связь, её тоже можно знать»). Все узлы должны уже быть на карте (node_add сперва); note — одним предложением, почему посылки влекуют заключение.",
    parameters: {
      type: "object",
      properties: {
        premises: { type: "array", items: { type: "string" }, description: "1-4 названия узлов-посылок" },
        conclusion: { type: "string", description: "название узла-заключения" },
        note: { type: "string", description: "почему посылки влекут заключение" },
      },
      required: ["premises", "conclusion"],
    },
    run: (db, sessionId, args) => {
      const premiseTitles = asStringArray(args.premises).slice(0, 4).filter((p) => p !== "");
      const conclusionTitle = str(args.conclusion);
      if (premiseTitles.length === 0 || conclusionTitle === "") return { ok: false, message: "нужны посылки и заключение" };
      const missing = [premiseTitles[0]!, ...premiseTitles.slice(1), conclusionTitle].filter(
        (t) => getNodeByTitle(db, t) === undefined,
      );
      if (missing.length > 0) return { ok: false, message: `нет на карте: ${missing.slice(0, 3).join(", ")} — сперва node_add` };
      const conclusion = getNodeByTitle(db, conclusionTitle)!;
      const premiseIds = premiseTitles.map((t) => getNodeByTitle(db, t)!.id);
      const chain = addChain(db, { conclusionId: conclusion.id, premiseIds, note: capField(str(args.note), MODEL_FIELD_LIMITS.why), session: sessionId });
      if (chain === undefined) return { ok: true, message: "такая цепочка уже есть" };
      appendEvent(db, {
        sessionId,
        type: "chain",
        actor: "server",
        payload: { premises: premiseTitles, conclusion: conclusionTitle, note: str(args.note) },
      });
      return { ok: true, message: `цепочка: ${premiseTitles.join(" ∧ ")} ⟹ ${conclusionTitle}` };
    },
  },

  contradict: {
    capability: "contradict.raise",
    description:
      "Объявить, что две позиции урока не уживаются: оба узла назвать их именами с графа и сказать одним предложением, что именно ломается, если верны обе. Противоречие без причины не заводится (M-19); с тем же узлом, на который позиция уже опирается, — тоже (M-20).",
    parameters: {
      type: "object",
      properties: {
        node: { type: "string", description: "название первой позиции" },
        other: { type: "string", description: "название позиции, с которой она не уживается" },
        why: { type: "string", description: "что именно не выдерживает, если верны обе" },
      },
      required: ["node", "other", "why"],
    },
    run: (db, sessionId, args) => {
      const first = getNodeByTitle(db, str(args.node));
      const second = getNodeByTitle(db, str(args.other));
      const why = str(args.why).slice(0, 300);
      if (first === undefined || second === undefined) {
        return { ok: false, message: "обе позиции должны быть узлами графа: противоречие заводят между тем, что уже названо" };
      }
      try {
        linkContradiction(db, { from: first.id, to: second.id, note: why });
      } catch (error) {
        return { ok: false, message: errMessage(error) };
      }
      appendEvent(db, {
        sessionId,
        type: "contradiction",
        actor: "server",
        payload: { between: [first.title, second.title], why },
      });
      return { ok: true, message: `противоречие заведено: ${first.title} ↔ ${second.title}` };
    },
  },

  card_create: {
    capability: "card.create",
    description: "Завести карточку повторения для узла знания: реплика-вопрос (cue) и пункты, которые ответ обязан покрыть. Узел должен существовать — карточка привязана к узлу, срок берёт у него.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "название узла знания" },
        cue: { type: "string", description: "вопрос-реплика карточки" },
        variants: { type: "array", items: { type: "string" }, description: "до других формулировок того же вопроса (до 4)" },
        points: { type: "array", items: { type: "string" }, description: "пункты, без которых ответ не зачёт" },
      },
      required: ["title", "cue", "points"],
    },
    run: (db, sessionId, args) => {
      try {
        const node = getNodeByTitle(db, str(args.title));
        if (node === undefined) return { ok: false, message: "карточки рождаются из узлов урока — такого узла ещё нет" };
        const points = asStringArray(args.points)
          .map((p) => capField(p, MODEL_FIELD_LIMITS.why))
          .filter((p) => p !== "");
        if (points.length === 0) return { ok: false, message: "пустые пункты не принимаются" };
        const variants = asStringArray(args.variants)
          .map((v) => capField(v, MODEL_FIELD_LIMITS.stem))
          .filter((v) => v !== "")
          .slice(0, 4);
        const card = createCard(db, {
          nodeId: node.id,
          cue: capField(str(args.cue), MODEL_FIELD_LIMITS.stem),
          points,
          variants,
        });
        appendEvent(db, {
          sessionId,
          type: "card",
          actor: "server",
          payload: {
            card_id: card.id,
            node_id: node.id,
            cue: card.cue,
            ...(card.variants.length === 0 ? {} : { variants: card.variants }),
            points: card.points,
          },
        });
        return { ok: true, message: "карточка заведена" };
      } catch (error) {
        return { ok: false, message: errMessage(error) };
      }
    },
  },
  check_ask: {
    capability: "check.ask",
    description: "Задать проверку. kind=choice: вопрос и 2-4 варианта; правильный один — correct_index, а когда верных несколько или ни одного — correct_indices (список, пустой список = «верных нет»). kind=free: вопрос и points — пункты, без которых ответ не зачёт. Идентификаторы, типы и значения (*T, T, nil) — в backticks во всех полях.",
    parameters: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "вопрос проверки" },
        kind: { type: "string", enum: ["choice", "free"], description: "тип проверки, по умолчанию choice" },
        options: { type: "array", items: { type: "string" }, description: "2-4 варианта ответа (choice); в prompt их не перечисляй — список показывает интерфейс" },
        correct_index: {
          type: "integer",
          description:
            "индекс правильного варианта, 0-based (choice, один верный); он обязан указывать ровно на тот вариант, который утверждает reference, — дистрактор под этим индексом обманывает ученика",
        },
        correct_indices: {
          type: "array",
          items: { type: "integer" },
          description:
            "индексы ВСЕХ верных вариантов, 0-based (choice): больше одного — вопрос «отметь все верные», пустой список — ловушка «ни один вариант не верен», на неё ученик отвечает без отметок. Когда верный ровно один, дай correct_index; оба поля вместе не принимаются",
        },
        points: { type: "array", items: { type: "string" }, description: "обязательные пункты ответа (free)" },
        reference: { type: "string", description: "эталон объяснения: что ученик должен уметь сказать после; пишется ДО показа вопроса и должен утверждать ровно те варианты, что стоят в ключе, и отвергать остальные" },
        plan_node: { type: "string", description: "id шага из плана урока, про который этот вопрос; до рисования плана — «вне плана»" },
        purpose: {
          type: "string",
          enum: ["probe", "predict", "understand"],
          description:
            "зачем вопрос: probe — разведка уровня (объяснения ещё не было), predict — ученик предсказывает до объяснения шага, understand — проверка пониманием после объяснения; по умолчанию understand",
        },
      },
      required: ["prompt", "reference", "plan_node"],
    },
    run: (db, sessionId, args) => {
      try {
        const prompt = capField(str(args.prompt), MODEL_FIELD_LIMITS.stem);
        /* Смысл вопроса держит двери метода: в planned пускаем после трёх
           пробов, а пониманием по шагу — только когда по нему уже было
           предсказание. Статусы узла («держит / нет / заблуждение») рисуются
           по вердиктам этих проверок, а не со слов учителя. */
        const purpose = str(args.purpose) === "" ? "understand" : str(args.purpose);
        if (!CHECK_PURPOSES.includes(purpose as CheckPurpose)) {
          return { ok: false, message: `зачем проверки бывает probe, predict или understand, а не «${purpose}»` };
        }
        /* У проверки может не быть урока: карточки повторения и материалы
           спрашивают в своей сессии. Тогда дверям предсказания нечего держать. */
        let phaseInTurn = "start";
        try {
          phaseInTurn = getLesson(db, sessionId).phase;
        } catch {
          phaseInTurn = "start";
        }
        const slug = /^[a-z0-9-]{2,30}$/.test(str(args.plan_node)) ? str(args.plan_node) : "";
        if (purpose === "understand" && phaseInTurn === "teaching" && slug !== "") {
          if (!hasGradedPurposeOnNode(db, sessionId, "predict", slug)) {
            return {
              ok: false,
              message: `по шагу «${slug}» сначала предсказание: дай check_ask purpose=predict и разбери ответ, потом проверяй пониманием`,
            };
          }
        }
        // Wave 2: the question without a reference is a test, not a lesson.
        const reference = capField(str(args.reference), MODEL_FIELD_LIMITS.reference);
        if (reference === "") return { ok: false, message: "проверка без эталона объяснения не задаётся" };
        // One question waits at a time. A second check on top of an unanswered
        // one leaves the learner staring at a card the server treats as history
        // — the pile grows, and answering becomes a coin toss.
        if (openCheckOf(db, sessionId) !== undefined) {
          return { ok: false, message: "проверка уже ждёт ответа: сначала разбери ответ ученика" };
        }
        /* Ключ проверки — единственная вещь, которую плита показывает как
           «правильный ответ». `Number(x) | 0` молча превращал «3» при трёх
           вариантах в «нет такого», а мусор — в «A»: ученику подсвечивали
           дистрактор ключом (M-07). Сервер не знает, какой вариант верен по
           существу, но одно он обязан отловить сам: индекс вне списка, один
           вариант на два места, вариант-дубль, под которым невозможно выбрать
           ключ. Это дешёвая и точная часть сверки — та, что не требует модели. */
        /* Ключ выбора: один индекс или список верных. Собирается по ходу
           валидации и уходит в createCheck уже готовым, чтобы проверка не
           заводилась с ключом, который не прошёл ни одну из проверок выше. */
        let key: number[] = [];
        let hasMany = false;
        const options =
          args.kind === "free"
            ? []
            : asStringArray(args.options)
                .map((o) => capField(o, MODEL_FIELD_LIMITS.option))
                .filter((o) => o.trim() !== "");
        if (args.kind !== "free") {
          if (options.length < 2) {
            return {
              ok: false,
              message: "проверка выбора требует двух вариантов; для ответа своими словами дай kind=free и points",
            };
          }
          if (options.length > 4) {
            return { ok: false, message: `вариантов ${options.length}, а места четыре — оставь самые разные` };
          }
          const norm = (value: string): string => value.replace(/`/g, "").toLowerCase().replace(/\s+/g, " ").trim();
          const seen = new Map<string, number>();
          for (const [index, option] of options.entries()) {
            const shape = norm(option);
            const other = seen.get(shape);
            if (other !== undefined) {
              return {
                ok: false,
                message: `варианты ${other + 1} и ${index + 1} совпадают по смыслу: под таким дублем ключ не указать, сделай дистракторы по-настоящему разными`,
              };
            }
            seen.set(shape, index);
          }
          /* Ключ бывает один (correct_index) и списком (correct_indices,
             «отметь все верные», пустой список — «верных нет»). Модель чаще
             всего ошибается здесь же, где и раньше: индекс вне списка. Список
             добавляет новые способы сломать проверку: два поля сразу, повторы,
             верные все варианты, пустой ключ у обычного вопроса. Каждая такая
             форма — отказ с названным полем, а не молча подсвеченный дистрактор. */
          const hasSingle = typeof args.correct_index !== "undefined" && args.correct_index !== null;
          hasMany = typeof args.correct_indices !== "undefined" && args.correct_indices !== null;
          if (hasSingle && hasMany) {
            return { ok: false, message: "correct_index и correct_indices вместе: оставь одно — верный один или все верные" };
          }
          if (!hasSingle && !hasMany) {
            return {
              ok: false,
              message: `нужен ключ проверки: correct_index (верный один) или correct_indices (список верных, [] если верных нет), на экране ${options.length} варианта`,
            };
          }
          if (hasMany) {
            const raw = Array.isArray(args.correct_indices) ? args.correct_indices : [args.correct_indices];
            const indices = normalizeMark(raw.map(Number));
            key = indices;
            if (raw.some((value) => !Number.isInteger(Number(value)))) {
              return {
                ok: false,
                message: `correct_indices принимает целые индексы 0…${options.length - 1}, а не «${JSON.stringify(args.correct_indices)}»`,
              };
            }
            if (indices.length !== raw.length) {
              return { ok: false, message: "correct_indices содержит повторы: каждый верный вариант называют один раз" };
            }
            const wild = indices.find((value) => value < 0 || value >= options.length);
            if (wild !== undefined) {
              return {
                ok: false,
                message: `correct_indices вне списка: индекса ${wild} нет, на экране 0…${options.length - 1}`,
              };
            }
            if (indices.length === options.length) {
              return { ok: false, message: "верны все варианты — это не проверка: оставь хотя бы один дистрактор" };
            }
          } else {
            const rawIndex = Number(args.correct_index);
            if (!Number.isInteger(rawIndex) || rawIndex < 0 || rawIndex >= options.length) {
              return {
                ok: false,
                message: `correct_index обязан быть целым числом 0…${options.length - 1}, а не «${str(args.correct_index)}»: укажи вариант, который утверждается в эталоне`,
              };
            }
            key = [rawIndex];
          }
        }
        const check = args.kind === "free"
          ? createCheck(db, {
              sessionId,
              prompt,
              reference,
              kind: "free",
              points: asStringArray(args.points).map((p) => capField(p, MODEL_FIELD_LIMITS.option)),
              planNode: str(args.plan_node),
              purpose: purpose as CheckPurpose,
            })
          : createCheck(db, {
              sessionId,
              prompt,
              reference,
              options,
              correct: key,
              multi: hasMany,
              planNode: str(args.plan_node),
              purpose: purpose as CheckPurpose,
            });
        if (check.kind === "free") {
          appendEvent(db, {
            sessionId,
            type: "check",
            actor: "teacher",
            payload: {
              check_id: check.id,
              prompt: check.prompt,
              options: [],
              free: true,
              plan_node: check.plan_node,
              purpose: check.purpose,
            },
          });
          return { ok: true, message: `проверка ${check.id} задана (свободный ответ)` };
        }
        // What goes on the wire: order is seeded by the id, the key stays in the base.
        const shown = shownOrder(check.id, check.options.length).map((i) => check.options[i]);
        appendEvent(db, {
          sessionId,
          type: "check",
          actor: "teacher",
          payload: {
            check_id: check.id,
            prompt: check.prompt,
            options: shown,
            // «отметь все верные»: экран меняет кнопки на галочки и принимает
            // отметку из нескольких вариантов, в том числе пустую
            ...(check.multi ? { multi: true } : {}),
            plan_node: check.plan_node,
            purpose: check.purpose,
          },
        });
        return { ok: true, message: `проверка ${check.id} задана${check.multi ? " (несколько верных)" : ""}` };
      } catch (error) {
        return { ok: false, message: errMessage(error) };
      }
    },
  },
};

/** Whose rights a turn runs under: the lesson's phase, or the closed list for
 * work that runs while nobody is watching the lesson. */
export type TurnMode = "lesson" | "background";

function allowed(mode: TurnMode, phase: Phase, capability: Capability): boolean {
  return mode === "background" ? canRunInBackground(capability) : canUse(phase, capability);
}

export function toolsFor(phase: Phase, mode: TurnMode = "lesson"): string[] {
  return Object.entries(TOOLS)
    .filter(([, tool]) => allowed(mode, phase, tool.capability))
    .map(([name]) => name);
}

/** What a background job is told about itself. It is not a phase of the
 * method, so it gets its own words: what to look for, and that the feed is the
 * only thing it may leave behind. */
export function backgroundBriefing(kind: string, instruction: string): string {
  const task =
    kind === "research"
      ? "Фоновая работа research: посмотри карту и ленту урока, найди 2–4 связанных понятия, которые ученику ещё не встречались, и типичное заблуждение к каждому."
      : `Фоновая работа по указанию: ${instruction}`;
  return `${task} Опиши итог одним-двумя сообщениями (say) — лента урока есть единственный способ достучаться до человека. Проверок не открывай, фазу не двигай, карточек не заводи: этих прав у тебя нет.`;
}

/** How the app reads what the teacher writes: code fences become code blocks,
 * backticks become inline code, $…$ becomes a formula — all parsed into real
 * elements, never into HTML. Said at the seam (not in the voice prefix), so a
 * stored override of the teacher's words cannot drop it. */
export const OUTPUT_BRIEFING =
  "Как читать твой текст: код давай блоком в ``` (с языком) или `backticks` внутри строки, формулы — $…$ (отдельная формула — $$…$$); HTML не пиши. Идентификаторы, типы, ключевые слова, литералы и значения (например `*T`, `T`, `nil`) бери в backticks везде — в прозе и во всех полях check_ask (prompt, options, reference, why), иначе слово `T` и указатель `*T` сливаются с текстом. Когда связь понятнее картинкой (процесс, состояния, ветвление) — схема блоком ```mermaid (flowchart или stateDiagram, до ~8 узлов, без стилизации, подписи со спецсимволами вроде & или * бери в кавычки); внутри ```mermaid backticks не ставь и узлы многоточием не пропускай — подпись вида «[`nil` значит…» парсер схемы не разбирает, и вместо картинки learner видит исходник схемы; где слов хватает — схемой не засоряй. Варианты проверки перечисляй только в options инструмента — интерфейс рисует их списком под вопросом, и пересказывать их в тексте не надо. Перечисляешь что-то — каждый пункт пиши с новой строки своим маркером (- пункт, 1. пункт или (1) пункт); пункты внутри одной строки слипаются в нечитаемую кашу.";

/** What the teacher is told about the current phase — short, per-phase, and
 * always true because the tools enforce the same rules. */
export function teacherBriefing(phase: Phase, kind: LessonKind = "teach"): string {
  if (kind === "practice") {
    // Practice keeps the same phase machine; what changes is what a phase is for:
    // the learner's attempt precedes the model's words, the reference waits
    // until after the answer (M-05).
    switch (phase) {
      case "start":
        return 'Фаза start (практика): уточни, какую задачу ученик хочет научиться решать (say), сформулируй цель «решит задачу сам» (aim_set) и иди в probing.';
      case "probing":
        return `Фаза probing (практика): ${PROBE_MIN} задачи уровня ученика по одной (check_ask, free, purpose=probe) — последняя на грани понимания; жди решения до разбора, reference — эталон решения, он показывается после ответа.`;
      case "planned":
        return "Фаза planned (практика): опиши, какие шаги задачи разберёте (say), и начинай (phase_set teaching).";
      case "teaching":
        return "Фаза teaching (практика): ученик решает, ты проверяешь по пунктам (check_ask free с points) и разбираешь ошибки после сдачи; новый шаг — только после вердикта.";
      case "held":
        return "Фаза held (практика): подведи итог (say): что решено самостоятельно, что повторить позже.";
    }
  }
  switch (phase) {
    case "start":
      return 'Фаза start: спроси, что ученик уже знает о теме (say), затем предложи цель с критерием готовности (aim_set) и иди в probing (phase_set "probing").';
    case "probing":
      return `Фаза probing: разведи границу понимания — ${PROBE_MIN}-${PROBE_MIN + 2} коротких вопросов по очереди (check_ask, purpose=probe), каждый жди ответ и вердикт, прежде чем задать следующий; последний ставь на грани «держит / не держит». Отвечай по итогам: что ученик уже держит и где понимание обрывается. Эталон объяснения пиши в reference до показа вопроса; затем поймай цель и иди в planned (phase_set).`;
    case "planned":
      return "Фаза planned: нарисуй путь: plan_set — минимальное дерево от того, что ученик держит, до цели (ничего вне пути не преподаём); коротко опиши маршрут ученику (say) и иди в teaching.";
    case "teaching":
      return "Фаза teaching: по каждому новому шагу сначала предсказание (check_ask, purpose=predict, plan_node шага) — ученик решает, что будет, до объяснения; разбери предсказание и только потом объясняй кратко (say), затем проверяй пониманием (check_ask, purpose=understand) на том же шаге, reference проверки — эталон того, что ученик должен уметь сказать; не переходи дальше без вердикта. Назвал или услышал от ученика новое понятие — сразу node_add с основой (цель урока или предущее понятие); карта растёт из диалога, не из твоих воспоминаний в конце. Учил связи между фактами — chain_add. Каждый check_ask тегни plan_node шага, про который вопрос: по тегам карта пути знает, где ты идёшь.";
    case "held":
      return "Фаза held: подведи итог (say): цель должна ощущаться ученику очевидной истиной, а не заученным ответом — спроси, видит ли он, что цель следует из пройденного, и предложи, что повторить позже. Всё выученное уже должно быть на карте (node_add/chain_add в teaching) — здесь граф только читаем.";
  }
}

function schemasFor(phase: Phase, mode: TurnMode): unknown[] {
  return toolsFor(phase, mode).map((name) => ({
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
  signal?: AbortSignal,
  mode: TurnMode = "lesson",
): Promise<TurnResult> {
  ensureLesson(db, sessionId);
  const usage = { input: 0, output: 0 };
  const base = baseRequest(sessionId);
  const messages: Message[] = [...base.messages];
  const thinking = base.thinking;
  let calls = 0;
  let stop = "stop";
  let limitHit = false;
  /* Проверка или переход фазы — передача хода ученику. Раз флаг поднят,
   * учитель до конца этого POST /turn не заводит новых вопросов: ни say,
   * ни check_ask, в том числе в следующих раундах того же хода — иначе
   * фаза сменилась в раунде 0, а проверка свалилась в раунде 1, и
   * открытый прозовый вопрос start столкнулся лоб в лоб с проверкой
   * probing: два канала ответа разом, «непонятно, на что отвечать».
   * Тихие акты (узлы, карточки, отметки) и финальная строка канала —
   * проходят: they не просят у ученика ответа. */
  let handed = false;

  for (let round = 0; round <= MAX_TOOL_CALLS_PER_TURN; round += 1) {
    const phase = getLesson(db, sessionId).phase;
    const reply = await transport.chat({
      messages,
      tools: schemasFor(phase, mode),
      ...(thinking === undefined ? {} : { thinking }),
      ...(signal === undefined ? {} : { signal }),
    });
    usage.input += reply.usage?.input ?? 0;
    usage.output += reply.usage?.output ?? 0;
    stop = reply.stop;
    if (reply.stop === "aborted") {
      // A stopped turn is a fact of the lesson: the learner pressed stop, and
      // the transcript must not pretend nothing happened.
      appendEvent(db, { sessionId, type: "turn_stopped", actor: "server", payload: { round } });
      break;
    }
    // The chain-of-thought (when the endpoint returns one) is transcript for
    // the screen only: it goes into a collapsed block, never back into context.
    if (reply.reasoning !== undefined && reply.reasoning !== "") {
      appendEvent(db, {
        sessionId,
        type: "thinking",
        actor: "teacher",
        payload: { text: capField(reply.reasoning, MODEL_FIELD_LIMITS.thinking) },
      });
    }
    if (reply.toolCalls.length === 0) {
      // The final channel is the teacher's own words. A model that answers in
      // prose and calls nothing must still reach the learner: dropping this text
      // was a silent press — «Продолжить» burned three thousand tokens and the
      // screen gained one collapsed row of reasoning. Text that rides alongside
      // a tool call stays out: that is chatter around an act, not the act.
      if (reply.text !== "") {
        appendEvent(db, {
          sessionId,
          type: "say",
          actor: "teacher",
          /* Потолок — тот же, что у инструмента say: это те же учительские
             слова, и резать их reference-лимитом значит обрывать объяснение
             посреди схемы, оставляя на экране незакрытый забор. */
          payload: { text: capField(reply.text, MODEL_FIELD_LIMITS.say) },
        });
      }
      break;
    }

    messages.push({ role: "assistant", content: reply.text, toolCalls: reply.toolCalls });
    /* Акт после передачи хода: вопрос не заводится, модель видит почему. */
    for (const call of reply.toolCalls) {
      if (handed && (call.name === "say" || call.name === "check_ask")) {
        messages.push({
          role: "user",
          content: `[сервер] результат ${call.name}: ход ждёт ответа ученика — новых вопросов не заводим`,
        });
        continue;
      }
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
      } else if (tool === undefined || !allowed(mode, currentPhase, tool.capability)) {
        // The refusal names the rule that refused: a background job has no
        // phase to blame, and the transcript must not lie about one.
        result = { ok: false, message: mode === "background" ? "инструмент вне прав фоновой работы" : "инструмент недоступен в этой фазе" };
        appendEvent(db, {
          sessionId,
          type: "tool_denied",
          actor: "server",
          payload: { tool: call.name, ...(mode === "background" ? { mode } : { phase: currentPhase }) },
        });
      } else {
        result = await tool.run(db, sessionId, (call.args ?? {}) as Record<string, unknown>);
        if (result.ok) {
          // the act itself belongs to the transcript: the learner sees which
          // move the teacher just made, in the teacher's own result words
          appendEvent(db, {
            sessionId,
            type: "tool",
            actor: "server",
            payload: { tool: call.name, note: capField(result.message, MODEL_FIELD_LIMITS.note) },
          });
          if (call.name === "check_ask" || call.name === "phase_set") {
            handed = true;
          }
        }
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
    // ход передан: модель больше не дёргается — ни за новым вопросом,
    // ни за повтором отказанного; тихие акты батча уже дописаны
    if (handed) break;
  }
  return { tail: tailSeq(db, sessionId), usage, stop, limitHit, source: transport.label };
}

/** Verdicts written before the pick and the key rode along carry neither. The
 * key still sits on the check row, and a graded check is exactly the moment the
 * learner is allowed to see it — so the graded card is completed at read time
 * rather than by rewriting an append-only transcript. */
export function revealGradedKeys(db: Db, events: readonly EventRow[]): EventRow[] {
  type GradedCheck = { kind?: string; verdict?: string | null; options?: string[]; correct?: number[]; multi?: boolean };
  const cache = new Map<string, number[] | null>();
  const shownKey = (checkId: string): number[] | null => {
    if (cache.has(checkId)) return cache.get(checkId) ?? null;
    const row = getCheck(db, checkId, true) as GradedCheck | undefined;
    let key: number[] | null = null;
    if (row !== undefined && row.verdict != null && row.kind === "choice" && Array.isArray(row.options)) {
      // the key is stored in creation order; the card shows the shuffled one
      const order = shownOrder(checkId, row.options.length);
      key = (row.correct ?? []).map((index) => order.indexOf(index)).filter((index) => index >= 0);
      /* Пустой ключ — настоящая ловушка «верных нет», её тоже надо показать.
         Но пустой список у вопроса с одним верным — это строка без ключа,
         показывать нечего, и карточка остаётся какой была. */
      if (key.length === 0 && row.multi !== true) key = null;
    }
    cache.set(checkId, key);
    return key;
  };
  return events.map((event) => {
    if (event.type !== "verdict") return event;
    const payload = event.payload as Record<string, unknown>;
    const held = payload["correct"];
    if ((held !== undefined && held !== null) || typeof payload["check_id"] !== "string") return event;
    const key = shownKey(payload["check_id"]);
    if (key === null) return event;
    // одна отметка остаётся числом: так карточка и статистика читают их одинаково
    const value = key.length === 1 ? key[0] : key;
    return { ...event, payload: { ...payload, correct: value } };
  });
}

/** The learner answers an open check; the verdict is computed here (M-02).
 * Free text goes through an evaluator model, and its prose is parsed into
 * strict JSON before it may touch the database. */
export async function answerCheck(
  db: Db,
  sessionId: string,
  checkId: string,
  /** number: one option; number[]: every option marked on a «отметь все
   * верные» question (empty for «верных нет»); string: free text or the
   * pass/unknown escapes. */
  answer: string | number | number[],
  evaluator?: Transport,
  meta?: { reasoning?: string; confidence?: number },
): Promise<{ ok: true; status: 200; verdict: string } | { ok: false; status: 400 | 409 | 503; error: string }> {
  const open = openCheckOf(db, sessionId);
  if (open === undefined || open.id !== checkId) {
    return { ok: false, status: 409, error: "эта проверка не открыта" };
  }
  let graded: { verdict: Verdict };
  let why = "";
  try {
    if (open.kind === "free") {
      if (typeof answer !== "string" || answer.trim() === "") {
        return { ok: false, status: 400, error: "для свободной проверки нужен текст ответа" };
      }
      // «Не знаю» and «пропустить» are the learner's honest acts, not text to be
      // graded: sent on, the evaluator would be scoring the literal word
      // "unknown" — the choice branch has treated them as acts all along.
      if (answer === "unknown" || answer === "pass") {
        graded = gradeFreeCheck(db, checkId, answer === "unknown" ? "unknown_admitted" : "no_answer");
      } else if (evaluator === undefined) {
        return { ok: false, status: 503, error: "оценщик не настроен" };
      } else {
        const reply = await evaluator.chat({
          messages: [
            {
              role: "system",
              content:
                'Ты оценщик ответа ученика. Сопоставь ответ с пунктами. Ответь строго JSON вида {"ok": true|false, "why": "одно предложение"} — ок только если покрыты все пункты.',
            },
            {
              role: "user",
              content: `Вопрос: ${open.prompt}\nПункты: ${open.options.join("; ")}\nОтвет ученика: ${answer}`,
            },
          ],
        });
        const parsed = parseEvaluatorVerdict(reply.text);
        if (parsed === undefined) {
          // An unparsable verdict leaves the check open: silence is not a grade.
          appendEvent(db, {
            sessionId,
            type: "tool_failed",
            actor: "server",
            payload: { tool: "evaluator", why: "оценщик ответил не-JSON" },
          });
          return { ok: false, status: 503, error: "оценщик ответил непонятно, проверка осталась открытой" };
        }
        why = parsed.why;
        graded = gradeFreeCheck(db, checkId, parsed.verdict);
      }
    } else {
      if (typeof answer === "string" && answer !== "pass" && answer !== "unknown") {
        return { ok: false, status: 400, error: "для проверки выбора нужен индекс, список индексов, pass или unknown" };
      }
      graded = gradeCheck(db, checkId, answer);
    }
  } catch (error) {
    return { ok: false, status: 400, error: errMessage(error) };
  }
  // What the learner pointed at, in the order it was shown, rides with the
  // verdict: the card must show the graded picture after a restart too, when
  // component state is long gone. The key is revealed only now — same moment
  // the reference is.
  const shown = open.kind === "choice" ? shownOrder(checkId, open.options.length) : null;
  /* Что уезжает на провод как отметка и как ключ: у обычного вопроса — число,
     у «отметь все верные» — список позиций экрана. Пустой список здесь значит
     «ученик не отметил ничего», и это честный ответ на ловушку. */
  const markOut =
    shown === null || typeof answer === "string"
      ? answer
      : open.multi
        ? normalizeMark(answer)
        : answer;
  const keyOut =
    shown === null
      ? undefined
      : (() => {
          const positions = open.correct
            .map((index) => shown.indexOf(index))
            .filter((index) => index >= 0);
          return open.multi ? positions : (positions[0] ?? -1);
        })();
  // Confidence and reasoning are the learner's own words about the answer —
  // they feed wave 4 calibration, so they belong in the transcript as is.
  const learnerSay =
    meta?.reasoning !== undefined && meta.reasoning !== ""
      ? appendEvent(db, { sessionId, type: "say", actor: "learner", payload: { text: meta.reasoning } }).seq - 1
      : null;
  const verdictSeq = appendEvent(db, {
    sessionId,
    type: "verdict",
    actor: "server",
    payload: {
      check_id: checkId,
      verdict: graded.verdict,
      ...(shown === null
        ? { answer: typeof answer === "string" ? capField(answer, MODEL_FIELD_LIMITS.option) : answer }
        : { answer: markOut, correct: keyOut }),
      ...(why === "" ? {} : { why }),
      ...(meta?.confidence === undefined ? {} : { confidence: meta.confidence }),
      ...(meta?.reasoning === undefined || meta.reasoning === "" ? {} : { reasoning_of: learnerSay }),
      // The reference reaches the wire only now — after the answer was given.
      ...(open.reference === "" ? {} : { reference: open.reference }),
    },
  });
  // M-08 minimal: a correct answer births a knowledge node, tied to the lesson.
  if (graded.verdict === "correct") {
    // заголовок узла — первая строка проверки: весь текст задачи в title
    // делал на карте нечитаемую простыню (урок «срезы», C-19)
    const firstLine = open.prompt.split("\n").find((l) => l.trim() !== "") ?? open.prompt;
    const node = upsertNode(db, { title: capField(firstLine.trim(), MODEL_FIELD_LIMITS.stem), sessionId });
    // M-22: the dispute ends where it is settled — by a defended side, not by
    // silence. Each settled edge is named in the transcript as it leaves the map.
    for (const edge of resolveContradictions(db, { nodeId: node.id, seq: verdictSeq.seq })) {
      const title = db.prepare("select title from node where id = ?");
      const a = title.get(edge.from_node) as { title: string } | undefined;
      const b = title.get(edge.to_node) as { title: string } | undefined;
      appendEvent(db, {
        sessionId,
        type: "contradiction_resolved",
        actor: "server",
        // Titles, not ids: a human reads the transcript, not only the machine.
        payload: { between: [a?.title ?? edge.from_node, b?.title ?? edge.to_node], why: edge.note },
      });
    }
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
    // M-13: every verdict is a review event for the node it touches —
    // a wrong answer pulls the due date closer, not further away.
    reviewNode(db, node.id, graded.verdict, getFsrsSettings(db));
  } else {
    const known = getNodeByTitle(db, open.prompt);
    if (known !== undefined) reviewNode(db, known.id, graded.verdict, getFsrsSettings(db));
  }
  return { ok: true, status: 200, verdict: graded.verdict };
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
  return { ...graphWindow(db, limit), chains: listChains(db) };
}

/** Rebuild the whole picture at another spacing and by another physics. The
 * screen asks for a preview on every slider notch and only an explicit apply
 * overwrites the world — dragged nodes included, which the caption says out
 * loud instead of letting a person lose their arrangement by surprise.
 * Out-of-range dials are clamped, never refused: a slider in flight may land
 * between two notches. */
export function relayout(
  db: Db,
  spread: number,
  raw: Partial<LayoutParams> = {},
): { id: string; x: number; y: number }[] {
  const { nodes, edges } = graphWindow(db, 20_000);
  // Nodes born in one lesson pull together — the cluster is the lesson, not a
  // made-up topic. Nodes with no lesson stay unclustered.
  const born = db
    .prepare("select id, source_session from node")
    .all() as { id: string; source_session: string | null }[];
  const clusterOf = new Map(born.map((row) => [row.id, row.source_session]));
  return computeLayout(
    nodes.map((node) => ({ ...node, cluster: clusterOf.get(node.id) ?? null })),
    edges.map((edge) => ({ from: edge.from_node, to: edge.to_node })),
    {
      spread,
      seedText: nodes.map((node) => node.id).join("|"),
      ...clampParams(raw),
    },
  );
}

/** A learner's file is admitted whole up to this; the model sees the head. */
export const MATERIAL_LIMIT = 200_000;
export const MATERIAL_CONTEXT_HEAD = 6_000;

/** Context limits named by M-10/M-14: beyond this many events the old
 * transcript rides as a digest, the last TAIL events ride as themselves. */
export const TRANSCRIPT_EVENTS_LIMIT = 80;
export const TRANSCRIPT_TAIL = 30;

export function transcriptMessages(
  all: readonly EventRow[],
  lesson: { aim: string | null; ready_when: string | null; phase: string },
): Message[] {
  // A chain-of-thought is for the screen, not for the model: re-fed reasoning
  // burns the context budget and drags the answer along old musings.
  const events = all.filter((event) => event.type !== "thinking");
  const convert = (event: (typeof events)[number]): Message => {
    const payload = event.payload as { text?: string };
    if (event.type === "say" && event.actor === "learner") return { role: "user", content: payload.text ?? "" };
    if (event.type === "job") {
      const p = event.payload as { instruction?: string };
      return { role: "user", content: `[сервер] фоновая работа: ${p.instruction ?? ""}` };
    }
    if (event.type === "material") {
      // Material rides whole-ish, but the context budget outranks the file:
      // the head of the document is where its identity lives.
      const p = event.payload as { name?: string; text?: string };
      return { role: "user", content: `[материал: ${p.name ?? ""}]\n${(p.text ?? "").slice(0, MATERIAL_CONTEXT_HEAD)}` };
    }
    if (event.type === "say" && event.actor === "teacher") return { role: "assistant", content: payload.text ?? "" };
    // Chat templates (Qwen at least) reject system messages mid-history:
    // server notes ride as user-role annotations, labelled as such.
    return { role: "user", content: `[сервер] событие ${event.type}: ${JSON.stringify(event.payload)}` };
  };
  if (events.length <= TRANSCRIPT_EVENTS_LIMIT) return events.map(convert);
  const old = events.slice(0, -TRANSCRIPT_TAIL);
  const counts = (type: string, actor?: string) =>
    old.filter((e) => e.type === type && (actor === undefined || e.actor === actor)).length;
  const graded = old.filter((e) => e.type === "verdict");
  const correct = graded.filter((e) => (e.payload as { verdict?: string }).verdict === "correct").length;
  const digest =
    `[сжатый протокол] прежние события (${old.length}): высказываний учителя ${counts("say", "teacher")}, ` +
    `ответов ученика ${counts("say", "learner")}, проверок ${graded.length} (верных ${correct}), ` +
    `остановок хода ${counts("turn_stopped")}.` +
    (lesson.aim !== null ? ` Цель урока: ${lesson.aim}.` : "") +
    (lesson.ready_when !== null ? ` Готовность: ${lesson.ready_when}.` : "") +
    " Последние события — дословно ниже.";
  return [{ role: "user", content: digest }, ...events.slice(-TRANSCRIPT_TAIL).map(convert)];
}

/** Side chat (wave 5): one question about a fragment, answered with the
 * lesson in view but with no tools — a question must not steer the lesson.
 * The exchange is a sidechat event: visible, attributable, carryable. */
export async function sideChat(
  db: Db,
  transport: Transport,
  sessionId: string,
  quote: string,
  question: string,
) : Promise<{ answer: string; seq: number; usage: { input: number; output: number } }> {
  ensureLesson(db, sessionId);
  const events = listEvents(db, sessionId, { limit: 2000 });
  const messages: Message[] = [
    {
      role: "system",
      content: promptFor(db, "sidechat"),
    },
    ...transcriptMessages(events, getLesson(db, sessionId)),
    { role: "user", content: `Фрагмент: «${quote}»\nВопрос: ${question}` },
  ];
  const reply = await transport.chat({ messages, tools: [] });
  const answer = capField(reply.text, MODEL_FIELD_LIMITS.reference);
  if (answer === "") throw new Error("модель промолчала");
  const event = appendEvent(db, {
    sessionId,
    type: "sidechat",
    actor: "server",
    payload: { quote: capField(quote, 500), question: capField(question, 500), answer },
  });
  return { answer, seq: event.seq, usage: { input: reply.usage?.input ?? 0, output: reply.usage?.output ?? 0 } };
}

/** Carry moves a stored answer into the lesson line by line — by seq, so the
 * wire never dictates what the teacher supposedly said (M-11 in spirit). */
export function carrySideChat(db: Db, sessionId: string, seq: number): boolean {
  const row = db
    .prepare("select payload from event where session_id = ? and seq = ? and type = 'sidechat'")
    .get(sessionId, seq) as { payload: string } | undefined;
  if (row === undefined) return false;
  const payload = JSON.parse(row.payload) as { answer?: string };
  if (typeof payload.answer !== "string" || payload.answer === "") return false;
  appendEvent(db, {
    sessionId,
    type: "say",
    actor: "teacher",
    payload: { text: payload.answer, carried_from: seq },
  });
  return true;
}
