// node_add/link_add: уроки питают граф — понятие из диалога рождается узлом,
// связка проводится между существующими, дубль по titles не плодится (C-19).
import assert from "node:assert/strict";
import test from "node:test";
import { TOOLS } from "../src/teach.ts";
import { upsertNode } from "@lth/data";
import { startServer } from "../src/index.ts";

async function fresh() {
  const s = startServer({ dbFile: ":memory:", token: "t" });
  const auth = { authorization: `Bearer ${s.token}` };
  const id = (
    await s.app.inject({ method: "POST", url: "/v1/sessions", headers: auth, payload: { title: "указатели" } })
  ).json<{ id: string }>().id;
  return { s, id };
}

test("node_add рождает узел со связкой к основе и не дублируется", async () => {
  const { s, id } = await fresh();
  upsertNode(s.db, { title: "Понять указатели", kind: "aim", sessionId: id });
  const run = (name: "node_add" | "link_add", args: Record<string, unknown>) =>
    TOOLS[name]!.run(s.db, id, args) as { ok: boolean; message: string };
  const r = run("node_add", { title: "Указатель", summary: "адрес в памяти", link_to: "Понять указатели", link_kind: "supports" });
  assert.ok(r.ok, r.message);
  const again = run("node_add", { title: "указатель" });
  assert.ok(again.ok);
  assert.ok(again.message.includes("Указатель"), "регистронезависимый дубль возвращает тот же узел");
  const row = s.db.prepare("select source_session, kind from node where title = 'Указатель'").get() as { source_session: string | null; kind: string };
  assert.equal(row.source_session, id, "узел помнит урок-источник");
  assert.equal(row.kind, "concept");
  const edge = s.db.prepare("select count(*) c from edge").get() as { c: number };
  assert.equal(edge.c, 1, "ребро к основе заведено");
});

test("link_add связывает существующие и отвергает выдуманные", async () => {
  const { s, id } = await fresh();
    const run = (name: "node_add" | "link_add", args: Record<string, unknown>) =>
    TOOLS[name]!.run(s.db, id, args) as { ok: boolean; message: string };
  run("node_add", { title: "Дробь" });
  run("node_add", { title: "Знаменатель" });
  const ok = run("link_add", { from: "Знаменатель", to: "Дробь", kind: "requires" });
  assert.ok(ok.ok, ok.message);
  const bad = run("link_add", { from: "Знаменатель", to: "Телепатия", kind: "supports" });
  assert.ok(!bad.ok, "связь только между названным");
});
