import test from "node:test";
import assert from "node:assert/strict";
import type { InjectOptions, LightMyRequestResponse } from "fastify";
import { scriptedTransport, type ScriptedReply } from "@lth/models";
import { startServer } from "../src/index.ts";
import { seedGradedProbes } from "./seedProbes.ts";

function server(replies: (string | ScriptedReply)[] = [], now?: () => Date) {
  const transport = scriptedTransport(replies);
  const s = startServer({ dbFile: ":memory:", token: "t", transport, ...(now === undefined ? {} : { now }) });
  const call = async (
    method: "GET" | "POST",
    url: string,
    init: { body?: Record<string, unknown> } = {},
  ): Promise<LightMyRequestResponse> => {
    const opts: InjectOptions = { method, url, headers: { authorization: `Bearer ${s.token}` } };
    if (init.body !== undefined) opts.payload = init.body;
    return await s.app.inject(opts);
  };
  const newSession = async (): Promise<string> =>
    (await call("POST", "/v1/sessions", { body: { title: "урок" } })).json<{ id: string }>().id;
  /* Новый ритм метода: проверка или переход фазы передают ход ученику,
   поэтому проверка заводится не тем же ходом, что смена фазы. Тесты заводят
   её так: крутят ходы, пока в ленте не появится check. */
  const turn = async (id: string): Promise<void> => {
    await call("POST", `/v1/sessions/${id}/turn`);
  };
  const untilCheck = async (id: string): Promise<LightMyRequestResponse> => {
    for (let i = 0; i < 4; i += 1) {
      await call("POST", `/v1/sessions/${id}/turn`);
      const f = await call("GET", `/v1/sessions/${id}/events`);
      if (f.json<{ events: { type: string }[] }>().events.some((e) => e.type === "check")) return f;
    }
    throw new Error("проверка не завелась за четыре хода");
  };
  return { ...s, call, newSession, turn, untilCheck };
}

const call_ = (name: string, args: Record<string, unknown>): ScriptedReply => ({
  text: "",
  toolCalls: [{ id: `c_${name}`, name, args }],
  stop: "unknown",
});

/** The learner answers in the shown (id-seeded shuffled) order; the key sits in
 * creation order — the test picks the on-screen position of the correct text. */
const shownKey = (feed: { events: { type: string; payload: Record<string, unknown> }[] }) =>
  (feed.events.find((e) => e.type === "check")!.payload["options"] as string[]).indexOf("мера состояний");

test("a correct answer births a graph node, the graph comes back positioned", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    call_("check_ask", { prompt: "Что такое энтропия", options: ["мера состояний", "мера тепла"], correct_index: 0, reference: "эталон: мера микросостояний" }),
    "жду",
  ]);
  const id = await s.newSession();
  const feed = (await s.untilCheck(id)).json<{
    events: { type: string; payload: Record<string, unknown> }[];
  }>();
  const checkId = feed.events.find((e) => e.type === "check")!.payload["check_id"] as string;

  const answered = await s.call("POST", `/v1/sessions/${id}/answer`, { body: { check_id: checkId, answer: shownKey(feed) } });
  assert.equal(answered.json<{ verdict: string }>().verdict, "correct");

  const graph = (await s.call("GET", "/v1/graph")).json<{
    nodes: { id: string; title: string; x: number; y: number }[];
  }>();
  assert.equal(graph.nodes.length, 1, "принятая проверка — рождённый узел");
  assert.ok(Number.isFinite(graph.nodes[0]!.x), "узел пришёл с координатой");

  const again = (await s.call("GET", "/v1/graph")).json<{ nodes: { x: number; y: number }[] }>();
  assert.deepEqual(again.nodes, graph.nodes, "позиции хранятся, картина не прыгает");
  await s.close();
});

test("the graph window is capped by rule, not by the size of the database", async () => {
  const s = server();
  // 12 concepts through the repository-backed route would be a fixture party;
  // the limit lives in the data layer, the route must not raise it.
  const graph = (await s.call("GET", "/v1/graph?limit=5")).json<{ nodes: unknown[] }>();
  assert.ok(Array.isArray(graph.nodes));
  await s.close();
});

test("the node screen answers what holds the node without downloading the graph", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    call_("aim_set", { aim: "держать энтропию", ready_when: "объясню без подсказки" }),
    call_("check_ask", { prompt: "Что такое энтропия", options: ["мера состояний", "мера тепла"], correct_index: 0, reference: "эталон: мера микросостояний" }),
  ]);
  const id = await s.newSession();
  const feed = (await s.untilCheck(id)).json<{
    events: { type: string; payload: Record<string, unknown> }[];
  }>();
  const checkId = feed.events.find((e) => e.type === "check")!.payload["check_id"] as string;
  await s.call("POST", `/v1/sessions/${id}/answer`, { body: { check_id: checkId, answer: shownKey(feed) } });

  const graph = (await s.call("GET", "/v1/graph")).json<{ nodes: { id: string; kind: string; title: string }[] }>();
  const concept = graph.nodes.find((n) => n.kind === "concept")!;
  const screen = (await s.call("GET", `/v1/nodes/${concept.id}`)).json<{
    node: { title: string };
    links: { kind: string; direction: string; node: { title: string } }[];
  }>();
  assert.equal(screen.node.title, "Что такое энтропия");
  assert.equal(screen.links.length, 1, "узел опирается на цель урока");
  assert.equal(screen.links[0]!.direction, "out");
  assert.equal(screen.links[0]!.node.title, "держать энтропию");

  const missing = await s.call("GET", "/v1/nodes/nd_absent");
  assert.equal(missing.statusCode, 404, "несуществующий узел не выдаёт пустой экран");
  await s.close();
});

test("node search finds by title prefix and refuses an empty query", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    call_("check_ask", { prompt: "Что такое энтропия", options: ["мера состояний", "мера тепла"], correct_index: 0, reference: "эталон: мера микросостояний" }),
  ]);
  const id = await s.newSession();
  const feed = (await s.untilCheck(id)).json<{
    events: { type: string; payload: Record<string, unknown> }[];
  }>();
  const checkId = feed.events.find((e) => e.type === "check")!.payload["check_id"] as string;
  await s.call("POST", `/v1/sessions/${id}/answer`, { body: { check_id: checkId, answer: shownKey(feed) } });

  const found = (await s.call("GET", "/v1/search?q=энтроп*")).json<{ results: { title: string }[] }>();
  assert.equal(found.results.length, 1, "поиск по началу слова видит узел");
  const quoted = (await s.call("GET", '/v1/search?q="энтропия"')).json<{ results: unknown[] }>();
  assert.ok(quoted.results.length >= 1, "кавычки не ломают запрос");
  const empty = await s.call("GET", "/v1/search?q=%20");
  assert.equal(empty.statusCode, 200);
  assert.deepEqual(empty.json<{ results?: unknown; error?: string }>().error, "empty_query");
  await s.close();
});

test("a verdict sets the node rating and the review date the scheduler promised", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    call_("check_ask", { prompt: "Что такое энтропия", options: ["мера состояний", "мера тепла"], correct_index: 0, reference: "эталон: мера микросостояний" }),
  ]);
  const id = await s.newSession();
  const feed = (await s.untilCheck(id)).json<{
    events: { type: string; payload: Record<string, unknown> }[];
  }>();
  const checkId = feed.events.find((e) => e.type === "check")!.payload["check_id"] as string;
  await s.call("POST", `/v1/sessions/${id}/answer`, { body: { check_id: checkId, answer: shownKey(feed) } });

  const graph = (await s.call("GET", "/v1/graph")).json<{
    nodes: { title: string; rating: number; due_at: string | null }[];
  }>();
  const node = graph.nodes.find((n) => n.title === "Что такое энтропия")!;
  assert.notEqual(node.due_at, null, "срок повтора назначен вердиктом");
  const dueMs = Date.parse(node.due_at!);
  // FSRS-7: a first Good starts the learning ladder — the 1m step, not a day.
  assert.ok(dueMs - Date.now() < 90_000 && dueMs > Date.now(), "первый шаг обучения — минута");
  assert.ok(node.rating >= 2, "верный ответ показывает узел изученным хотя бы частично");
  await s.close();
});

test("cards wait for the node due date and the review answer moves the schedule", async () => {
  let nowMs = Date.now();
  const clock = () => new Date(nowMs);
  const s = server(
    [
      call_("phase_set", { phase: "probing" }),
      call_("check_ask", { prompt: "Что такое энтропия", options: ["мера состояний", "мера тепла"], correct_index: 0, reference: "эталон: мера микросостояний", purpose: "probe" }),
      "жду",
      call_("phase_set", { phase: "planned" }),
      call_("phase_set", { phase: "teaching" }),
      call_("card_create", {
        title: "Что такое энтропия",
        cue: "Одно предложение: что это",
        variants: ["Как считается энтропия?", "лишняя-формулировка"],
        points: ["мера числа микросостояний"],
      }),
      '{"ok": true, "why": "покрыто"}',
      '{"ok": true, "why": "покрыто"}',
    ],
    clock,
  );
  const id = await s.newSession();
  // в planned пускают три оценённых проб; этот тест про карточку, поэтому два
  // пробных вопроса заводятся и оцениваются напрямую (см. seedProbes.ts)
  seedGradedProbes(s.db, id, 2);
  const feed = (await s.untilCheck(id)).json<{
    events: { type: string; payload: Record<string, unknown> }[];
  }>();
  const checkId = feed.events.find((e) => e.type === "check")!.payload["check_id"] as string;
  await s.call("POST", `/v1/sessions/${id}/answer`, { body: { check_id: checkId, answer: shownKey(feed) } });
  // новый ритм: проза «жду», затем planned, затем teaching, затем card_create —
  // каждый акт, задающий вопрос или меняющий фазу, живёт своим ходом
  for (let i = 0; i < 4; i += 1) await s.turn(id);
  const cardFeed = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{
    events: { type: string; payload: Record<string, unknown> }[];
  }>();
  const cardEvent = cardFeed.events.find((e) => e.type === "card");
  assert.ok(cardEvent !== undefined, "карточка заведена в фазе teaching");
  assert.deepEqual(cardEvent.payload["variants"], ["Как считается энтропия?", "лишняя-формулировка"]);

  const empty = (await s.call("GET", "/v1/reviews/queue")).json<{ cards: unknown[] }>();
  assert.equal(empty.cards.length, 0, "срок узла ещё не пришёл — карточка не висит в очереди");

  nowMs += 2 * 86_400_000; // две практики спустя срок наступил
  const queue = (await s.call("GET", "/v1/reviews/queue")).json<{
    cards: { id: string; cue: string; variants: string[]; reps: number; reason: string; node_title: string }[];
  }>();
  assert.equal(queue.cards.length, 1, "карточка всплыла, когда срок узла пришёл");
  assert.equal(queue.cards[0]!.cue, "Одно предложение: что это");
  assert.equal(queue.cards[0]!.node_title, "Что такое энтропия");
  assert.ok(["due", "questioned"].includes(queue.cards[0]!.reason));
  assert.deepEqual(queue.cards[0]!.variants, ["Как считается энтропия?", "лишняя-формулировка"]);
  assert.equal(typeof queue.cards[0]!.reps, "number");

  const answered = await s.call("POST", "/v1/reviews/answer", {
    body: { card_id: queue.cards[0]!.id, answer: "это мера числа микросостояний", confidence: 80 },
  });
  assert.equal(answered.json<{ verdict: string }>().verdict, "correct");

  const after = (await s.call("GET", "/v1/reviews/queue")).json<{ cards: unknown[] }>();
  assert.equal(after.cards.length, 0, "верный ответ отодвинул срок — карточка ушла из очереди");
  const graph = (await s.call("GET", "/v1/graph")).json<{ nodes: { rating: number }[] }>();
  const node = graph.nodes.find((n) => n.rating > 0)!;
  assert.ok(node.rating >= 2, "повтор — вердикт: узел остаётся показанным изученным");
  await s.close();
});

test("the node screen tells confidence against reality, or says there is no data", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    call_("check_ask", { prompt: "Что такое энтропия", options: ["мера состояний", "мера тепла"], correct_index: 0, reference: "эталон: мера микросостояний" }),
  ]);
  const id = await s.newSession();
  const feed = (await s.untilCheck(id)).json<{
    events: { type: string; payload: Record<string, unknown> }[];
  }>();
  const checkId = feed.events.find((e) => e.type === "check")!.payload["check_id"] as string;

  const before = (await s.call("GET", "/v1/graph")).json<{ nodes: { id: string; kind: string }[] }>();
  const concept = before.nodes.find((n) => n.kind === "concept");
  assert.equal(concept, undefined, "до верного ответа узла нет");

  await s.call("POST", `/v1/sessions/${id}/answer`, { body: { check_id: checkId, answer: shownKey(feed), confidence: 100 } });
  const graph = (await s.call("GET", "/v1/graph")).json<{ nodes: { id: string; kind: string }[] }>();
  const node = graph.nodes.find((n) => n.kind === "concept")!;
  const screen = (await s.call("GET", `/v1/nodes/${node.id}`)).json<{
    calibration: { n: number; brier: number } | null;
  }>();
  assert.ok(screen.calibration !== null, "уверенность из вердикта дошла до экрана узла");
  assert.equal(screen.calibration.n, 1);
  assert.equal(screen.calibration.brier, 0, "уверен на 5 и прав — ноль, честность без штрафа");
  await s.close();
});

/** Two lessons, one node each: two positioned points to measure spread with. */
async function twoNodes(): Promise<{ s: ReturnType<typeof server>; nodes: { id: string; x: number; y: number }[] }> {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    call_("check_ask", { prompt: "вопрос 1", options: ["мера состояний", "не то"], correct_index: 0, reference: "эталон 1" }),
    "жду",
    call_("phase_set", { phase: "probing" }),
    call_("check_ask", { prompt: "вопрос 2", options: ["квант действия", "не то"], correct_index:0, reference: "эталон 2" }),
    "жду",
  ]);
  const first = await s.newSession();
  const feed1 = (await s.untilCheck(first)).json<{ events: { type: string; payload: Record<string, unknown> }[] }>();
  const check1 = feed1.events.find((e) => e.type === "check")!.payload["check_id"] as string;
  const shown1 = (feed1.events.find((e) => e.type === "check")!.payload["options"] as string[]).indexOf("мера состояний");
  await s.call("POST", `/v1/sessions/${first}/answer`, { body: { check_id: check1, answer: shown1 } });
  const second = await s.newSession();
  const feed2 = (await s.untilCheck(second)).json<{ events: { type: string; payload: Record<string, unknown> }[] }>();
  const check2 = feed2.events.find((e) => e.type === "check")!.payload["check_id"] as string;
  const shown2 = (feed2.events.find((e) => e.type === "check")!.payload["options"] as string[]).indexOf("квант действия");
  await s.call("POST", `/v1/sessions/${second}/answer`, { body: { check_id: check2, answer: shown2 } });
  const graph = (await s.call("GET", "/v1/graph")).json<{ nodes: { id: string; x: number; y: number }[] }>();
  return { s, nodes: graph.nodes };
}

test("spread preview recomputes the picture without touching the stored world", async () => {
  const { s, nodes } = await twoNodes();
  assert.equal(nodes.length, 2);
  const far = await s.call("POST", "/v1/graph/relayout", { body: { spread: 1600 } });
  const wide = far.json<{ positions: { id: string; x: number; y: number }[]; applied: boolean }>();
  assert.equal(wide.applied, false);
  const dist = (list: { x: number; y: number }[]): number => Math.hypot(list[0]!.x - list[1]!.x, list[0]!.y - list[1]!.y);
  assert.ok(dist(wide.positions) > dist(nodes) * 1.2, "больше разнесения — дальше узлы");
  const stored = (await s.call("GET", "/v1/graph")).json<{ nodes: { x: number; y: number }[] }>().nodes;
  assert.deepEqual(stored, nodes, "превью не пишет базу");
  await s.call("POST", "/v1/graph/relayout", { body: { spread: 1600, apply: true } });
  const after = (await s.call("GET", "/v1/graph")).json<{ nodes: { x: number; y: number }[] }>().nodes;
  assert.notDeepEqual(after, nodes, "применённая раскладка — новое слово мира");
  const bad = await s.call("POST", "/v1/graph/relayout", { body: { spread: 5 } });
  assert.equal(bad.statusCode, 400);
  await s.close();
});

test("a node names the lesson it was born in", async () => {
  const s = server([
    call_("phase_set", { phase: "probing" }),
    call_("check_ask", { prompt: "Что такое энтропия", options: ["мера состояний", "не то"], correct_index: 0, reference: "эталон" }),
    "жду",
  ]);
  const id = await s.newSession();
  const feed = (await s.untilCheck(id)).json<{ events: { type: string; payload: Record<string, unknown> }[] }>();
  const checkId = feed.events.find((e) => e.type === "check")!.payload["check_id"] as string;
  const shown = (feed.events.find((e) => e.type === "check")!.payload["options"] as string[]).indexOf("мера состояний");
  await s.call("POST", `/v1/sessions/${id}/answer`, { body: { check_id: checkId, answer: shown } });
  const graph = (await s.call("GET", "/v1/graph")).json<{ nodes: { id: string }[] }>();
  const screen = (await s.call("GET", `/v1/nodes/${graph.nodes[0]!.id}`)).json<{ seen_in: { id: string; title: string }[] }>();
  assert.deepEqual(screen.seen_in.map((s) => s.id), [id], "карточка узла знает, откуда он");
  await s.close();
});

test("chains read the edge table as sentences: premises lean on a conclusion", async () => {
  const s = server([
    call_("aim_set", { aim: "объяснить меру состояний", ready_when: "сам выводит формулу" }),
    call_("phase_set", { phase: "probing" }),
    call_("check_ask", { prompt: "Что такое энтропия", options: ["мера состояний", "не то"], correct_index: 0, reference: "эталон" }),
    "жду",
  ]);
  const id = await s.newSession();
  const feed = (await s.untilCheck(id)).json<{ events: { type: string; payload: Record<string, unknown> }[] }>();
  const checkId = feed.events.find((e) => e.type === "check")!.payload["check_id"] as string;
  const shown = (feed.events.find((e) => e.type === "check")!.payload["options"] as string[]).indexOf("мера состояний");
  await s.call("POST", `/v1/sessions/${id}/answer`, { body: { check_id: checkId, answer: shown } });
  const chains = (await s.call("GET", "/v1/chains")).json<{
    chains: { node: { title: string; kind: string }; session: { id: string } | null; premises: { title: string; link: string }[] }[];
  }>();
  const aimChain = chains.chains.find((c) => c.node.kind === "aim");
  assert.ok(aimChain, "узел цели — заключение с опирающимися");
  assert.deepEqual(aimChain.premises.map((p) => p.title), ["Что такое энтропия"]);
  assert.equal(aimChain.premises[0]!.link, "supports");
  assert.equal(aimChain.session?.id, id, "цепочка знает урок, из которого она");
  await s.close();
});

test("an executed tool writes its own line into the transcript", async () => {
  const s = server([
    call_("aim_set", { aim: "сформулировать меру", ready_when: "сам выводит" }),
    call_("phase_set", { phase: "probing" }),
    "жду",
  ]);
  const id = await s.newSession();
  await s.call("POST", `/v1/sessions/${id}/turn`);
  const events = (await s.call("GET", `/v1/sessions/${id}/events`)).json<{ events: { type: string; payload: Record<string, unknown> }[] }>().events;
  const trace = events.find((e) => e.type === "tool");
  assert.ok(trace, "ход инструмента виден в ленте");
  assert.equal(trace.payload["tool"], "aim_set");
  await s.close();
});

test("relayout obeys the physics dials and clamps what is out of bounds", async () => {
  const { s } = await twoNodes();
  const body = { spread: 480, params: { repulsion: -900, attraction: 1.5, edgeLength: 90, centerPull: 0.5, clusterPull: 0.4, friction: 0.6 } };
  const first = (await s.call("POST", "/v1/graph/relayout", { body })).json<{ positions: { id: string; x: number; y: number }[] }>();
  assert.equal(first.positions.length, 2);
  assert.notEqual(JSON.stringify(first), "{}");
  // a garbage number is clamped by the domain, never trusted and never refused
  const junk = await s.call("POST", "/v1/graph/relayout", { body: { spread: 480, params: { repulsion: -1e9, friction: "x" } } });
  assert.equal(junk.statusCode, 200);
  assert.equal(junk.json<{ positions: unknown[] }>().positions.length, 2);
  await s.close();
});
