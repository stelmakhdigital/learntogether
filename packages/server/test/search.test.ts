import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createSession, migrate, openDb, recordClaim, type Db } from "@lth/data";
import { MODEL_FIELD_LIMITS } from "@lth/domain";
import { executeTool } from "../src/teach/tools.ts";
import { lessonJournal } from "../src/teach/lesson.ts";
import { buildApp } from "../src/index.ts";

const TOKEN = "[скрыто:token]";
const MIGRATIONS = fileURLToPath(new URL("../../data/migrations", import.meta.url));

function seeded(): { app: ReturnType<typeof buildApp>; db: Db } {
  const db = openDb(":memory:");
  migrate(db, { dir: MIGRATIONS, file: ":memory:" });
  const sessionId = createSession(db, { title: "Энтропия" }).id;
  db.prepare(`insert into plan_node (id, session_id, title, why, ready_when, position)
    values ('pn_1', ?, 'корень', 'зачем', 'как', 0)`).run(sessionId);
  db.prepare(`insert into plan_node (id, session_id, title, why, ready_when, position)
    values ('pn_2', ?, 'неубывание', 'зачем', 'как', 1)`).run(sessionId);
  for (const [n, node] of [["1", "pn_1"], ["2", "pn_2"]] as const) {
    db.prepare(`insert into step (id, session_id, plan_node_id, status, created_at, accepted_at)
      values (?, ?, ?, 'accepted', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`).run(`st_${n}`, sessionId, node);
  }
  const root = recordClaim(db, { sessionId, text: "энтропия — мера числа микросостояний", isRoot: true, originStepId: "st_1" });
  recordClaim(db, { sessionId, text: "рычаг сохраняется, пока момент равен нулю", dependsOn: [root.id], originStepId: "st_2" });
  db.prepare(`update claim set "group" = 2, layer = 1 where text like 'энтропия%'`).run();
  const app = buildApp({ db, token: TOKEN, uiDist: join(tmpdir(), "lth-нет-интерфейса") });
  return { app, db };
}

test("search needs words and a token", async () => {
  const { app } = seeded();
  assert.equal((await app.inject({ method: "GET", url: "/api/search?q=энтроп*" })).statusCode, 401);
  const empty = await app.inject({ method: "GET", url: "/api/search?q=%20%20", headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(empty.statusCode, 400);
  assert.equal(empty.json().code, "empty_query");
});

test("search answers hits without coordinates, limit clamped to 20", async () => {
  const { app } = seeded();
  const ok = await app.inject({ method: "GET", url: "/api/search?q=энтроп*&limit=50", headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(ok.statusCode, 200);
  const { results } = ok.json() as { results: Record<string, unknown>[] };
  assert.equal(results.length, 1);
  assert.deepEqual(Object.keys(results[0]!).sort(), ["group", "id", "layer", "session_id", "text"]);
  assert.equal(results[0]!.group, 2, "группа не доехала до экрана");
  assert.equal(results[0]!.layer, 1);

  const nothing = await app.inject({ method: "GET", url: "/api/search?q=«!?»", headers: { authorization: `Bearer ${TOKEN}` } });
  assert.deepEqual(nothing.json(), { results: [] }, "мусорный запрос обязан быть пустым, а не ошибкой");
});

test("the tool answers the lesson too, and the journal keeps q under the ceiling", async () => {
  const { app, db } = seeded();
  const sessionId = (db.prepare("select id from session limit 1").get() as { id: string }).id;
  const found = executeTool(db, { sessionId, name: "graph_search", args: { q: "энтроп*" } });
  assert.ok(found.ok, JSON.stringify(found));
  const results = (found.effect as unknown as { results: Record<string, unknown>[] }).results;
  assert.deepEqual(Object.keys(results[0]!).sort(), ["group", "id", "layer", "session_id", "text"], "учителю положен урок, координаты — нет");
  assert.equal(results[0]!.session_id, sessionId);

  const runaway = "рычаг ".repeat(300).trim();
  executeTool(db, { sessionId, name: "graph_search", args: { q: runaway } });
  const journal = lessonJournal(db, sessionId) as { calls: { name: string; args: Record<string, unknown> }[] };
  const call = journal.calls.find((row) => row.name === "graph_search" && typeof row.args.q === "string" && (row.args.q as string).length > 10)!;
  // capField оставляет потолок плюс «…» — как у всех полей.
  assert.ok((call.args.q as string).length <= MODEL_FIELD_LIMITS.q + 1 && (call.args.q as string).endsWith("…"), "q в журнале длиннее потолка поля");

  const http = await app.inject({ method: "GET", url: `/api/search?q=${encodeURIComponent(runaway)}`, headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(http.statusCode, 200, "длинный запрос клиента режется потолком, а не падает");
});
