import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { claimMemory, createSession, migrate, openDb, recordClaim, recordReview, type Db } from "@lth/data";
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

test("фикстура gate-56: «ещё» ищется по «еще» на живом роутере", async () => {
  const { app, db } = seeded();
  const sessionId = (db.prepare("select id from session limit 1").get() as { id: string }).id;
  const { recordClaim } = await import("@lth/data");
  const node = `pn_${Date.now()}`;
  const step = `st_${Date.now()}`;
  db.prepare("insert into plan_node (id, session_id, title, why, ready_when, position) values (?, ?, 'ещё', 'зачем', 'как', 9)").run(node, sessionId);
  db.prepare(`insert into step (id, session_id, plan_node_id, status, created_at, accepted_at)
    values (?, ?, ?, 'accepted', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`).run(step, sessionId, node);
  const first = (db.prepare("select id from claim limit 1").get() as { id: string }).id;
  recordClaim(db, { sessionId, text: "Узел про счёт и ещё всё", dependsOn: [first], originStepId: step });
  const hit = await app.inject({ method: "GET", url: "/api/search?q=" + encodeURIComponent("еще счет"), headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(hit.json().results.length, 1, "фикстура из досье gate-56 обязана находиться по обоим написаниям");
  assert.match(hit.json().results[0].text, /счёт и ещё/);
});

test("map routes: window refuses garbage, drag moves the subtree, missing node is 404", async () => {
  const { app, db } = seeded();
  const { layoutGraph } = await import("@lth/data");
  layoutGraph(db);
  const auth = { authorization: `Bearer ${TOKEN}` };

  const bad = await app.inject({ method: "GET", url: "/api/graph/window?x0=1&y0=1&x1=0&y1=5", headers: auth });
  assert.equal(bad.statusCode, 400);
  assert.equal(bad.json().code, "bad_box");
  const ok = await app.inject({ method: "GET", url: "/api/graph/window?x0=-100&y0=-100&x1=1000&y1=1000&limit=1", headers: auth });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().nodes.length, 1);
  assert.equal(ok.json().truncated, true, "срезка обязана быть названа — 3b не прочитает её как «все»");
  const all = await app.inject({ method: "GET", url: "/api/graph/window?x0=-100&y0=-100&x1=1000&y1=1000", headers: auth });
  assert.equal(all.json().truncated, false);
  assert.ok(all.json().edges.some((e: { kind: string }) => e.kind === "hold"), "опора из окна не доехала");
  assert.equal(typeof all.json().total, "number", "счётчику нужно знаменатель");
  assert.ok(all.json().nodes.length >= 2, "оба узла seeded видны из старта");
  assert.ok(all.json().nodes[0].text && all.json().nodes[0].session_id, "окно подписывает узел и даёт урок");

  const far = await app.inject({ method: "PATCH", url: "/api/graph/node/anything/position", headers: auth, payload: { x: 1e308, y: -1e308 } });
  assert.equal(far.statusCode, 400, "страж границ обязан не пускать ±1e308");

  const drag = await app.inject({ method: "PATCH", url: "/api/graph/node/claude/position", headers: auth, payload: { x: 10, y: 20 } });
  assert.equal(drag.statusCode, 404, "несуществующий узел не двигается");
  const first = (db.prepare("select id from claim where is_root = 1 limit 1").get() as { id: string }).id;
  const wrong = await app.inject({ method: "PATCH", url: `/api/graph/node/${first}/position`, headers: auth, payload: { x: "10", y: 20 } });
  assert.equal(wrong.statusCode, 400);
  const moved = await app.inject({ method: "PATCH", url: `/api/graph/node/${first}/position`, headers: auth, payload: { x: 500, y: 600 } });
  assert.equal(moved.statusCode, 200);
  assert.ok(moved.json().moved >= 2, "ребёнок едет за родителем");
  const row = db.prepare("select x, y from claim where id = ?").get(first) as { x: number; y: number };
  assert.deepEqual(row, { x: 500, y: 600 });

  // Узел без координаты — не свалка в точку, а честный 409.
  const sessionId2 = (db.prepare("select id from session limit 1").get() as { id: string }).id;
  void 0;
  db.prepare(`insert into claim (id, session_id, text, is_root, created_at) values ('cl_null', ?, 'без координат', 0, '2026-01-01T00:00:00Z')`).run(sessionId2);
  const unplaced = await app.inject({ method: "PATCH", url: "/api/graph/node/cl_null/position", headers: auth, payload: { x: 10, y: 10 } });
  assert.equal(unplaced.statusCode, 409);
  assert.equal(unplaced.json().code, "claim_not_placed");
});

test("node_record drops a coordinate onto the map immediately", async () => {
  const { db } = seeded();
  const sessionId = (db.prepare("select id from session limit 1").get() as { id: string }).id;
  db.prepare("update session set phase = 'teaching' where id = ?").run(sessionId);
  for (const capability of ["phase.write", "step.write", "step.accept", "check.write", "graph.write", "graph.read"]) {
    db.prepare("insert into session_capability (session_id, capability, granted_at) values (?, ?, '2026-01-01T00:00:00Z') on conflict do nothing").run(sessionId, capability);
  }
  const { executeTool } = await import("../src/teach/tools.ts");
  db.prepare("insert into plan_node (id, session_id, title, why, ready_when, position) values ('pn_fresh', ?, 'свежий', 'зачем', 'как', 9)").run(sessionId);
  db.prepare(`insert into step (id, session_id, plan_node_id, status, created_at, accepted_at)
    values ('st_fresh', ?, 'pn_fresh', 'accepted', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`).run(sessionId);
  const root = executeTool(db, { sessionId, name: "node_record", args: { text: "новый корень карты", isRoot: true, originStepId: "st_fresh" } });
  assert.ok(root.ok, JSON.stringify(root));
  assert.ok(root.ok);
  const id = (root.effect as unknown as { claim_id: string }).claim_id;
  const row = db.prepare("select x, y, layer from claim where id = ?").get(id) as { x: number | null; y: number | null; layer: number | null };
  assert.ok(row.x !== null && row.y !== null && row.layer === 0, "узел без координаты — карта его не увидит");
});

test("the documented start path (main.ts) lays old nodes out — window shows them without any CLI", async () => {
  const { spawn } = await import("node:child_process");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { migrate, openDb } = await import("@lth/data");

  const file = join(mkdtempSync(join(tmpdir(), "lth-main-")), "app.db");
  const seed = openDb(file);
  migrate(seed, { dir: MIGRATIONS, file });
  const sessionId = createSession(seed, { title: "Старая база" }).id;
  // Узел, рождённый до раскладки: координат нет вовсе.
  seed.prepare(`insert into claim (id, session_id, text, is_root, created_at) values ('cl_old', ?, 'держал годами', 1, '2026-01-01T00:00:00Z')`).run(sessionId);
  seed.close();

  const port = 18000 + Math.floor(Math.random() * 2000);
  const child = spawn(process.execPath, ["packages/server/src/main.ts"], {
    env: { ...process.env, LTH_DB: file, LTH_PORT: String(port), LTH_TOKEN: "main-test-token" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  try {
    // Ждём и строку раскладки: её отсутствие после READY — это и есть блокер.
    const ready = await new Promise<boolean>((resolve) => {
      const deadline = setTimeout(() => resolve(false), 20000);
      child.stdout.on("data", (chunk: Buffer) => {
        out += chunk.toString();
        if (out.includes("LTH_READY") && /раскладка:/.test(out)) {
          clearTimeout(deadline);
          resolve(true);
        }
      });
    });
    assert.ok(ready, `main.ts не расставил старые узлы (или не поднялся): ${out}`);
    assert.match(out, /раскладка: расставлено 1, занято 0/);
    const res = await fetch(`http://127.0.0.1:${port}/api/graph/window?x0=-1000&y0=-1000&x1=100000&y1=100000`, {
      headers: { authorization: "Bearer main-test-token" },
    });
    const body = (await res.json()) as { nodes: { id: string }[] };
    assert.ok(body.nodes.some((n) => n.id === "cl_old"), "документированный путь старта обязан расставить старые узлы");
  } finally {
    child.kill("SIGTERM");
  }
});

test("node screen answers the roadmap questions or 404s", async () => {
  const { app, db } = seeded();
  const root = (db.prepare("select id from claim where is_root = 1 limit 1").get() as { id: string }).id;
  const child = (db.prepare("select id from claim where is_root = 0 limit 1").get() as { id: string }).id;
  const sessionId = (db.prepare("select id from session limit 1").get() as { id: string }).id;
  db.prepare(`insert into contradiction (id, session_id, claim_id, against_claim_id, evidence, opened_at)
    values ('cr_x', ?, ?, ?, 'в ответах: ученик спутал…', '2026-01-01T00:00:00Z')`).run(sessionId, child, root);

  const auth = { authorization: `Bearer ${TOKEN}` };
  const res = await app.inject({ method: "GET", url: `/api/graph/node/${root}`, headers: auth });
  assert.equal(res.statusCode, 200);
  const { node } = res.json();
  assert.deepEqual(node.supports, [], "корень ни за что не держится");
  assert.equal(node.supported_by[0].id, child, "что держится на нём — видно");
  assert.equal(node.doubted_by[0].id, child, "кто шатает — видно, с основанием");
  assert.match(node.doubted_by[0].evidence, /ученик/);
  assert.equal(node.session_title, "Энтропия", "происхождение — фактом");
  // Экран «когда повторять» обязан называть срок: то же значение читает очередь.
  assert.match(node.review_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, "срок — настоящая дата, а не вечный null");
  assert.ok(Date.parse(node.review_at) > Date.now(), "свежего узла касался только триггер рождения: срок через сутки");
  assert.equal(node.stability, 0, "узла ещё не касался планировщик: 0 = «не измерялось», а не «забыт»");

  recordReview(db, { claimId: root, rating: 3, now: new Date("2026-01-02T00:00:00Z") });
  const after = (await app.inject({ method: "GET", url: `/api/graph/node/${root}`, headers: auth })).json().node;
  assert.equal(after.review_at, claimMemory(db, root)!.due_at, "после ответа экран зовёт новый срок, а не прежний");
  assert.ok(after.stability > 0, "появилось измерение памяти");

  const gone = await app.inject({ method: "GET", url: "/api/graph/node/cl_нету", headers: auth });
  assert.equal(gone.statusCode, 404);
  const anon = await app.inject({ method: "GET", url: `/api/graph/node/${root}` });
  assert.equal(anon.statusCode, 401);
});
