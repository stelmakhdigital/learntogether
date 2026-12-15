// Путь к цели: план-дерево, метка шага на проверке, цепочки вывода,
// очередь добычи графа на held (методика C-19: пути рисуются, а не импровизятся).
import assert from "node:assert/strict";
import test from "node:test";
import { TOOLS } from "../src/teach.ts";
import { setPhase, setAim } from "@lth/data";
import { startServer } from "../src/index.ts";

async function fresh() {
  const s = startServer({ dbFile: ":memory:", token: "t" });
  const auth = { authorization: `Bearer ${s.token}` };
  const id = (
    await s.app.inject({ method: "POST", url: "/v1/sessions", headers: auth, payload: { title: "энтропия" } })
  ).json<{ id: string }>().id;
  const run = (name: string, args: Record<string, unknown>) =>
    TOOLS[name]!.run(s.db, id, args) as { ok: boolean; message: string };
  return { s, id, run };
}

test("plan_set рисует дерево, отвергает цикл и дубли id", async () => {
  const { s, id, run } = await fresh();
  const ok = run("plan_set", {
    nodes: [
      { id: "vera", title: "Микро- и макросостояния" },
      { id: "mnozh", title: "Число микросостояний" },
    ],
    edges: [["vera", "mnozh"]],
  });
  assert.ok(ok.ok, ok.message);
  const cycle = run("plan_set", {
    nodes: [
      { id: "aa", title: "А" },
      { id: "bb", title: "Б" },
    ],
    edges: [["aa", "bb"], ["bb", "aa"]],
  });
  assert.ok(!cycle.ok && cycle.message.includes("цикл"), "цикл в пути не проходит");
  const dup = run("plan_set", { nodes: [{ id: "aa", title: "А" }, { id: "aa", title: "А2" }], edges: [] });
  assert.ok(!dup.ok, "дубль id отвергнут");
  const events = s.db.prepare("select payload from event where session_id = ? and type = 'plan'").all(id) as { payload: string }[];
  assert.equal(events.length, 1);
  assert.ok((JSON.parse(events[0]!.payload) as { version: number }).version === 1);
});

test("проверка помнит шаг пути, лента несёт метку", async () => {
  const { s, run } = await fresh();
  run("plan_set", { nodes: [{ id: "shag", title: "Шаг" }], edges: [] });
  const q = run("check_ask", {
    prompt: "вопрос про шаг",
    options: ["а", "б"],
    correct_index: 0,
    reference: "эталон",
    plan_node: "shag",
  });
  assert.ok(q.ok, q.message);
  const row = s.db.prepare("select plan_node from check_item").get() as { plan_node: string };
  assert.equal(row.plan_node, "shag");
  const ev = s.db.prepare("select payload from event where type = 'check'").get() as { payload: string };
  assert.equal((JSON.parse(ev.payload) as { plan_node: string }).plan_node, "shag");
});

test("chain_add заводит цепочку один раз, без несуществующих узлов не заводит", async () => {
  const { run } = await fresh();
  run("node_add", { title: "Однородность" });
  run("node_add", { title: "Аддитивность" });
  run("node_add", { title: "Энтропия растёт" });
  const bad = run("chain_add", { premises: ["Однородность", "Нет-такого"], conclusion: "Энтропия растёт" });
  assert.ok(!bad.ok && bad.message.includes("Нет-такого"), "несуществующая посылка названа");
  const first = run("chain_add", { premises: ["Однородность", "Аддитивность"], conclusion: "Энтропия растёт", note: "сумма по частям" });
  assert.ok(first.ok, first.message);
  const again = run("chain_add", { premises: ["Аддитивность", "Однородность"], conclusion: "Энтропия растёт" });
  assert.ok(again.ok && again.message.includes("уже есть"), "переставленные посылки — та же цепочка");
});

test("удержание урока ставит добычу графа в очередь", async () => {
  const { s, id, run } = await fresh();
  setAim(s.db, id, "цель", "готов");
  setPhase(s.db, id, "probing");
  setPhase(s.db, id, "planned");
  setPhase(s.db, id, "teaching");
  const r = run("phase_set", { phase: "held" });
  assert.ok(r.ok, r.message);
  const job = s.db.prepare("select kind from job where session_id = ?").get(id) as { kind: string } | undefined;
  assert.equal(job?.kind, "graph_extract");
});
