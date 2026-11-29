import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createSession, heldClaims, layoutGraph, migrate, observations, openDb, recordAnswer, windowOf, type Db } from "@lth/data";
import { optionOrder } from "@lth/domain";
import { executeTool, toolJournal, GRAPH_LOOKUP_LIMIT, type ToolOutcome } from "../../src/teach/tools.ts";
import { GRAPH_SEARCH_LIMIT } from "../../src/teach/tools/graph.ts";

const MIGRATIONS = fileURLToPath(new URL("../../../../packages/data/migrations", import.meta.url));

function lesson(): { db: Db; sessionId: string } {
  const db = openDb(":memory:");
  migrate(db, { dir: MIGRATIONS, file: ":memory:" });
  return { db, sessionId: createSession(db, { title: "Энтропия" }).id };
}

function call(db: Db, sessionId: string, name: string, args?: unknown): ToolOutcome {
  return executeTool(db, { sessionId, name, args });
}

function effect(result: ToolOutcome): Record<string, unknown> {
  if (!result.ok) throw new Error(`ожидался успех, получен отказ ${result.code}: ${result.hint}`);
  return result.effect;
}

function code(result: ToolOutcome): string | null {
  return result.ok ? null : result.code;
}

/** The learner answers. Not a tool: only the repository writes learner facts. */
function learnerAnswer(db: Db, checkId: string, right: boolean): void {
  const options = (db.prepare("select count(*) as n from check_option where check_id = ?").get(checkId) as { n: number }).n;
  const key = (db.prepare(`select correct_choice as k from "check" where id = ?`).get(checkId) as { k: number }).k;
  const wanted = right ? key : (key + 1) % options;
  recordAnswer(db, { checkId, chosen: optionOrder(checkId, options).indexOf(wanted), confidence: 80 });
}

/** Probing, goal, three nodes, planned, first step open, teaching. */
function readyToTeach(db: Db, sessionId: string): { nodes: string[]; step0: string } {
  call(db, sessionId, "set_phase", { to: "probing", reason: "замер" });
  call(db, sessionId, "goal_set", { aim: "объяснить второе начало", readyWhen: "сформулирует" });
  const nodes = ["корень", "неубывание", "границы"].map(
    (title) => String(effect(call(db, sessionId, "plan_add", { title, why: "зачем", readyWhen: "как" })).plan_node_id),
  );
  effect(call(db, sessionId, "set_phase", { to: "planned", reason: "три узла и цель" }));
  const step0 = String(effect(call(db, sessionId, "step_open", { planNodeId: nodes[0] })).step_id);
  effect(call(db, sessionId, "set_phase", { to: "teaching", reason: "первый шаг открыт" }));
  return { nodes, step0 };
}

/** Step over a node, check passed, step accepted, claim recorded. Returns the claim id. */
function claimFromNode(db: Db, sessionId: string, nodeId: string, text: string, dependsOn: string[], stepId?: string): string {
  const step = { step_id: stepId ?? effect(call(db, sessionId, "step_open", { planNodeId: nodeId })).step_id };
  const asked = effect(
    call(db, sessionId, "check_ask", { kind: "choice", stem: "Что не убывает?", options: ["энтропия", "порядок"], correct: 0 }),
  );
  learnerAnswer(db, String(asked.check_id), true);
  effect(call(db, sessionId, "step_accept", { stepId: step.step_id }));
  return String(
    effect(
      call(
        db,
        sessionId,
        "node_record",
        dependsOn.length > 0 ? { text, dependsOn } : { text, isRoot: true },
      ),
    ).claim_id,
  );
}

test("probe_record writes what the teacher saw, in the phase that may look", () => {
  const { db, sessionId } = lesson();
  const result = call(db, sessionId, "probe_record", {
    observations: [
      { sign: "называет энтропию беспорядком", relation: "holds" },
      { sign: "условие замкнутости", relation: "confused", note: "  путает с окружением  " },
    ],
  });

  assert.deepEqual(effect(result), { recorded: 2, relations: ["holds", "confused"] });
  assert.deepEqual(
    observations(db, sessionId).map((row) => row.relation),
    ["holds", "confused"],
  );
  assert.deepEqual(toolJournal(db, sessionId).map((row) => row.denial), [null]);
});

test("an unknown relation is refused; the schema named the vocabulary to the model", () => {
  const { db, sessionId } = lesson();
  assert.equal(code(call(db, sessionId, "probe_record", { observations: "holds" })), "bad_args");
  assert.equal(code(call(db, sessionId, "probe_record", { observations: [{ sign: "что-то" }] })), "bad_args");
  // Перечень отношений объявлен в схеме инструмента — значение вне его это
  // ошибка формы. Правила репозиторий держит и сам (test/observations.test.ts).
  assert.equal(code(call(db, sessionId, "probe_record", { observations: [{ sign: "что-то", relation: "на глаз" }] })), "bad_args");
  assert.equal(code(call(db, sessionId, "probe_record", { observations: [{ sign: "   ", relation: "holds" }] })), "observation_sign_missing");
  assert.deepEqual(observations(db, sessionId), [], "ни одного наблюдения не записано");
});

test("M-08 a claim needs an accepted step, and the tool finds that step itself", () => {
  const { db, sessionId } = lesson();
  assert.equal(code(call(db, sessionId, "node_record", { text: "энтропия", isRoot: true })), "no_capability");

  const { step0 } = readyToTeach(db, sessionId);
  assert.equal(code(call(db, sessionId, "node_record", { text: "энтропия", isRoot: true })), "claim_needs_accepted_step");

  const step = { step_id: step0 };
  const asked = effect(
    call(db, sessionId, "check_ask", { kind: "choice", stem: "Что не убывает?", options: ["энтропия", "порядок"], correct: 0 }),
  );
  learnerAnswer(db, String(asked.check_id), false);
  assert.equal(code(call(db, sessionId, "step_accept", { stepId: step.step_id })), "check_not_passed");
  assert.equal(code(call(db, sessionId, "node_record", { text: "энтропия", isRoot: true })), "claim_needs_accepted_step");

  const retry = effect(
    call(db, sessionId, "check_ask", { kind: "choice", stem: "Тогда что не убывает?", options: ["энтропия", "порядок"], correct: 0 }),
  );
  learnerAnswer(db, String(retry.check_id), true);
  effect(call(db, sessionId, "step_accept", { stepId: step.step_id }));

  const claim = effect(call(db, sessionId, "node_record", { text: "энтропия мера беспорядка", isRoot: true }));
  assert.ok(String(claim.claim_id).startsWith("clm_"));
  assert.equal(code(call(db, sessionId, "node_record", { text: "ещё что-то", isRoot: true })), "claim_duplicate_step");
  assert.equal(code(call(db, sessionId, "node_record", { text: "ещё что-то", originStepId: step.step_id })), "claim_needs_support");
  assert.equal(code(call(db, sessionId, "node_record", { text: "ещё что-то", isRoot: true, originStepId: "stp_нет" })), "step_missing");
});

test("M-09 the graph tools open and close a clash, and lookup hides the clashed nodes", () => {
  const { db, sessionId } = lesson();
  const { nodes, step0 } = readyToTeach(db, sessionId);
  const first = claimFromNode(db, sessionId, nodes[0]!, "энтропия всегда растёт", [], step0);
  const second = claimFromNode(db, sessionId, nodes[1]!, "в замкнутой системе энтропия не убывает", [first]);

  assert.equal(code(call(db, sessionId, "contradiction_open", { claimId: first, againstClaimId: first, evidence: "есть" })), "contradiction_same_claim");
  assert.equal(code(call(db, sessionId, "contradiction_open", { claimId: first, againstClaimId: second, evidence: "   " })), "contradiction_needs_evidence");

  const opened = effect(
    call(db, sessionId, "contradiction_open", { claimId: first, againstClaimId: second, evidence: "в ответе про чашку энтропия убывает" }),
  );
  const during = effect(call(db, sessionId, "graph_lookup", {})) as { claims: unknown[]; shown: number; total: number };
  assert.deepEqual(during.claims, [], "оба узла с открытым противоречием не выдаются как удержанные");
  assert.deepEqual({ shown: during.shown, total: during.total }, { shown: 0, total: 0 });
  assert.deepEqual(heldClaims(db), []);

  assert.equal(code(call(db, sessionId, "contradiction_resolve", { contradictionId: opened.contradiction_id, outcome: "как-то" })), "bad_args");
  assert.equal(code(call(db, sessionId, "contradiction_resolve", { contradictionId: opened.contradiction_id, outcome: "kept" })), null);

  const after = effect(call(db, sessionId, "graph_lookup", {})) as { claims: { text: string }[]; shown: number; cap: number };
  assert.equal(after.shown, 2);
  assert.equal(after.cap, GRAPH_LOOKUP_LIMIT);
  assert.deepEqual(after.claims.map((row) => row.text).sort(), ["в замкнутой системе энтропия не убывает", "энтропия всегда растёт"]);
});

test("graph_lookup is capped, and the cap is named", () => {
  const { db, sessionId } = lesson();
  const { nodes, step0 } = readyToTeach(db, sessionId);
  const first = claimFromNode(db, sessionId, nodes[0]!, "узел 0", [], step0);
  const second = claimFromNode(db, sessionId, nodes[1]!, "узел 1", [first]);
  claimFromNode(db, sessionId, nodes[2]!, "узел 2", [second]);

  const small = effect(call(db, sessionId, "graph_lookup", { limit: 2 })) as { shown: number; total: number; claims: unknown[] };
  assert.deepEqual({ shown: small.shown, total: small.total, claims: small.claims.length }, { shown: 2, total: 3, claims: 2 });

  const greedy = effect(call(db, sessionId, "graph_lookup", { limit: 100_000 })) as { shown: number; cap: number };
  assert.equal(greedy.cap, GRAPH_LOOKUP_LIMIT);
  assert.equal(greedy.shown, 3);
  assert.equal(code(call(db, sessionId, "graph_lookup", { limit: 0 })), "bad_args");
});

test("graph_search finds held claims by word, without coordinates, capped", () => {
  const { db, sessionId } = lesson();
  const { nodes, step0 } = readyToTeach(db, sessionId);
  const first = claimFromNode(db, sessionId, nodes[0]!, "энтропия — мера числа микросостояний", [], step0);
  claimFromNode(db, sessionId, nodes[1]!, "рычаг сохраняется, пока момент равен нулю", [first]);

  const found = effect(call(db, sessionId, "graph_search", { q: "энтроп*" })) as {
    results: { id: string; text: string; group: unknown; layer: unknown }[];
    shown: number;
    cap: number;
  };
  assert.equal(found.shown, 1);
  assert.equal(found.results[0]!.id, first);
  assert.deepEqual(Object.keys(found.results[0]!).sort(), ["group", "id", "layer", "session_id", "text"], "учителю положен урок и не положены координаты");
  assert.equal(found.cap, GRAPH_SEARCH_LIMIT);

  assert.equal(code(call(db, sessionId, "graph_search", { q: "   " })), "bad_args", "пустой запрос — отказ по имени");
  assert.equal(code(call(db, sessionId, "graph_search", { q: "рычаг", limit: 0 })), "bad_args");
  const miss = effect(call(db, sessionId, "graph_search", { q: "космология" })) as { shown: number };
  assert.equal(miss.shown, 0, "промах — пустой список, не отказ");
});

test("a doubt on the map: contradiction_open paints the node under question, full tool path", () => {
  const { db, sessionId } = lesson();
  const { nodes } = readyToTeach(db, sessionId);
  const root = claimFromNode(db, sessionId, nodes[0]!, "энтропия не убывает", []);
  const doubt = claimFromNode(db, sessionId, nodes[1]!, "всегда растёт", [root]);
  const opened = effect(call(db, sessionId, "contradiction_open", { claimId: doubt, againstClaimId: root, evidence: "в ответах: назвал адиабату изотермой" }));
  layoutGraph(db);

  const win = windowOf(db, { x0: -1e6, y0: -1e6, x1: 1e6, y1: 1e6 }, 100);
  const doubted = win.nodes.find((n) => n.id === root);
  const doubter = win.nodes.find((n) => n.id === doubt);
  assert.equal(doubted?.status, "question", "окно везёт вопрос узла — карта нарисует пунктир и ?");
  assert.equal(doubter?.status, "ok");
  assert.ok(win.edges.some((e) => e.kind === "doubt" && e.from === doubt && e.to === root));
  void opened;
});
