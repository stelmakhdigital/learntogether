import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createSession, layoutGraph, migrate, moveSubtree, openDb, placeNewClaim, windowOf, LAYER_GAP, NODE_GAP, WINDOW_EDGE_LIMIT, type Db } from "@lth/data";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

function fresh(): { db: Db; sessionId: string } {
  const db = openDb(":memory:");
  migrate(db, { dir: MIGRATIONS, file: ":memory:" });
  return { db, sessionId: createSession(db, { title: "Карта" }).id };
}

/** Тот же силуэт, что в пробе: корни, ветвление, один ребёнок с второй опорой. */
function build(db: Db, sessionId: string, seedStart = 1): void {
  const ins = db.prepare(`insert into claim (id, session_id, text, is_root, created_at) values (?, ?, ?, ?, '2026-01-01T00:00:00Z')`);
  const edge = db.prepare("insert into claim_support (claim_id, depends_on_claim_id) values (?, ?)");
  db.exec("begin");
  for (let r = 0; r < 3; r += 1) ins.run(`cl_r${r}`, sessionId, `корень ${r}`, 1);
  let n = seedStart;
  for (let r = 0; r < 3; r += 1) {
    let frontier = [`cl_r${r}`];
    for (let depth = 0; depth < 4 && n < seedStart + 40; depth += 1) {
      const next: string[] = [];
      for (const p of frontier) {
        for (let k = 0; k < 2; k += 1) {
          const id = `cl_${n}`;
          ins.run(id, sessionId, `узел ${n}`, 0);
          edge.run(id, p);
          next.push(id);
          n += 1;
        }
      }
      if (depth === 1 && next.length > 1) edge.run(next[1]!, "cl_r0"); // вторая опора
      frontier = next;
    }
  }
  db.exec("commit");
}

function posHash(db: Db): string {
  const rows = db.prepare("select id, x, y, layer from claim order by id").all() as { id: string; x: number | null; y: number | null; layer: number | null }[];
  const h = createHash("sha1");
  for (const r of rows) h.update(`${r.id}:${r.x},${r.y},${r.layer};`);
  return h.digest("hex").slice(0, 12);
}

test("layout is deterministic and idempotent: same graph, same hash; second run changes nothing", () => {
  const { db, sessionId } = fresh();
  build(db, sessionId);
  const total = (db.prepare("select count(*) n from claim").get() as { n: number }).n;
  assert.deepEqual(layoutGraph(db), { placed: total, kept: 0 });
  const first = posHash(db);
  const again = layoutGraph(db);
  assert.deepEqual(again, { placed: 0, kept: total }, "повторная раскладка не двигает уже лежащее");
  assert.equal(posHash(db), first);

  const { db: db2, sessionId: s2 } = fresh();
  build(db2, s2);
  layoutGraph(db2);
  assert.equal(posHash(db2), first, "одинаковый вход обязан давать одинаковый выход — позиции хранятся");
});

test("filled coordinates are honoured, holes are filled", () => {
  const { db, sessionId } = fresh();
  build(db, sessionId);
  db.prepare("update claim set x = ?, y = ?, layer = 0 where id = 'cl_r1'").run(7, 999);
  layoutGraph(db);
  const pinned = db.prepare("select x, y from claim where id = 'cl_r1'").get() as { x: number; y: number };
  assert.deepEqual(pinned, { x: 7, y: 999 }, "отdragанное место не перетасовывается");
  const hole = db.prepare("select x, y from claim where id = 'cl_r0'").get() as { x: number | null; y: number | null };
  assert.equal(hole.x, 0);
  assert.equal(typeof hole.y, "number");
});

test("drag moves the subtree as one and leaves neighbours alone", () => {
  const { db, sessionId } = fresh();
  build(db, sessionId);
  layoutGraph(db);
  // Чужой узел — любой, не входящий в поддерево cl_r0.
  const other = db.prepare(
    `select id, x, y from claim where id not in (
       with rec(id) as (select ? union all select s.claim_id from claim_support s join rec on rec.id = s.depends_on_claim_id)
       select id from rec) order by id limit 1`,
  ).get("cl_r0") as { id: string; x: number; y: number };

  const childBefore = db.prepare("select x, y from claim where id = 'cl_4'").get() as { x: number; y: number };
  const moved = moveSubtree(db, "cl_r0", 1000, 2000);
  if (moved === null || moved === "unplaced") assert.fail("drag обязан ответить дельтой");
  assert.ok(moved.moved > 1, "поддерево корня обязано быть больше самого корня");

  const nowRoot = db.prepare("select x, y from claim where id = 'cl_r0'").get() as { x: number; y: number };
  assert.deepEqual(nowRoot, { x: 1000, y: 2000 });
  const nowOther = db.prepare("select x, y from claim where id = ?").get(other.id) as { x: number; y: number };
  assert.deepEqual(nowOther, { x: other.x, y: other.y }, "чужие узлы сдвинуть нельзя");
  const childAfter = db.prepare("select x, y from claim where id = 'cl_4'").get() as { x: number; y: number };
  assert.deepEqual({ dx: childAfter.x - childBefore.x, dy: childAfter.y - childBefore.y }, moved.delta, "внук едет тем же дельта-вектором");
});

test("bbox window: deterministic order, limit honoured, garbage refused at the route", () => {
  const { db, sessionId } = fresh();
  build(db, sessionId);
  layoutGraph(db);
  const a = windowOf(db, { x0: 0, y0: 0, x1: 4 * LAYER_GAP, y1: 10 * NODE_GAP }, 10);
  const b = windowOf(db, { x0: 0, y0: 0, x1: 4 * LAYER_GAP, y1: 10 * NODE_GAP }, 10);
  assert.deepEqual(a, b, "окно обязано быть детерминированным");
  assert.equal(a.nodes.length, 10, "лимит — не украшение");
  assert.ok(a.nodes.every((n, i) => i === 0 || n.x > a.nodes[i - 1]!.x || (n.x === a.nodes[i - 1]!.x && n.y >= a.nodes[i - 1]!.y)), "порядок x,y");
  assert.deepEqual(windowOf(db, { x0: 9e6, y0: 9e6, x1: 9e6 + 10, y1: 9e6 + 10 }, 10).nodes, []);
});

test("bbox on 20k keeps the probe's p95 (150 ms acceptance)", () => {
  const { db, sessionId } = fresh();
  const ins = db.prepare(`insert into claim (id, session_id, text, is_root, created_at) values (?, ?, ?, 0, '2026-01-01T00:00:00Z')`);
  const edge = db.prepare("insert into claim_support (claim_id, depends_on_claim_id) values (?, ?)");
  let seed = 42;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  db.exec("begin");
  for (let i = 0; i < 20; i += 1) ins.run(`cl_r${i}`, sessionId, `корень ${i}`);
  const ids = Array.from({ length: 20 }, (_, i) => `cl_r${i}`);
  let frontier = ids;
  let n = 0;
  while (n < 19980) {
    const next: string[] = [];
    for (const p of frontier) {
      const kids = n % 7 === 0 ? 3 : 2;
      for (let k = 0; k < kids && n < 19980; k += 1) {
        const id = `cl_${n}`;
        ins.run(id, sessionId, `узел ${n}`);
        edge.run(id, p);
        if (rnd() < 0.1) edge.run(id, ids[Math.floor(rnd() * ids.length)]!);
        next.push(id);
        n += 1;
      }
    }
    if (next.length === 0) break;
    frontier = next;
  }
  db.exec("commit");

  const t0 = performance.now();
  const laid = layoutGraph(db);
  const layoutMs = performance.now() - t0;
  assert.equal(laid.placed, 20000);
  assert.ok(layoutMs < 2000, `полная раскладка 20k за ${layoutMs.toFixed(0)} мс — проб обещал 168`);

  seed = 7;
  const times: number[] = [];
  for (let i = 0; i < 1000; i += 1) {
    const x0 = Math.floor(rnd() * 3000);
    const y0 = Math.floor(rnd() * 8000);
    const t = performance.now();
    windowOf(db, { x0, y0, x1: x0 + 1200, y1: y0 + 800 }, 300);
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  const p95 = times[950]!;
  // Проб: 0.12–0.63 мс. Граница 20 ловит регрессию; roadmap-150 не поймала бы и провал в 100.
  assert.ok(p95 < 20, `bbox p95 ${p95.toFixed(2)} мс — регрессия против проба (0.12–0.63)`);
});

test("an old database (nodes with NULL coordinates) shows every node to the window after layout", () => {
  const { db, sessionId } = fresh();
  build(db, sessionId); // узлы «из-под 006»: координат нет вовсе
  const total = (db.prepare("select count(*) n from claim").get() as { n: number }).n;
  assert.equal(windowOf(db, { x0: -1e6, y0: -1e6, x1: 1e6, y1: 1e6 }, 500).nodes.length, 0, "до раскладки окно слепое");
  layoutGraph(db);
  assert.equal(windowOf(db, { x0: -1e6, y0: -1e6, x1: 1e6, y1: 1e6 }, 500).nodes.length, total, "раскладка обязана проявить всех");
});

test("window carries the words and the lesson, and says when it cut", () => {
  const { db, sessionId } = fresh();
  build(db, sessionId);
  layoutGraph(db);
  const total = (db.prepare("select count(*) n from claim").get() as { n: number }).n;
  const cut = windowOf(db, { x0: -1e6, y0: -1e6, x1: 1e6, y1: 1e6 }, 5);
  assert.equal(cut.nodes.length, 5);
  assert.equal(cut.truncated, true, "срезка обязана быть названа");
  assert.deepEqual(Object.keys(cut.nodes[0]!).sort(), ["group", "id", "layer", "session_id", "session_title", "status", "text", "x", "y"]);
  assert.equal(cut.nodes[0]!.session_id, sessionId);

  // Ровно-7 при limit=7 — не «обрезано»: обещание держится на limit+1, не на длине.
  const exact = windowOf(db, { x0: -1e6, y0: -1e6, x1: 1e6, y1: 1e6 }, total);
  assert.equal(exact.nodes.length, total);
  assert.equal(exact.truncated, false, "список ровно по лимиту — это не срезка");
});

test("placeNewClaim stacks under the layer, not under the old x-column", () => {
  const { db, sessionId } = fresh();
  const ins = db.prepare(`insert into claim (id, session_id, text, is_root, layer, x, y, created_at) values (?, ?, ?, 1, 0, ?, ?, '2026-01-01T00:00:00Z')`);
  ins.run("cl_dragged", sessionId, "перетащённый корень", 555, 777); // выпал из x-колонки 0
  db.prepare(`insert into claim (id, session_id, text, is_root, created_at) values ('cl_new', ?, 'новый', 1, '2026-01-01T00:00:00Z')`).run(sessionId);
  const placed = placeNewClaim(db, "cl_new")!;
  assert.ok(placed.y > 777, "новый узел сел поверх перетащённого соседа по слою");
  assert.equal(placeNewClaim(db, "cl_нету"), null, "несуществующий узел не расставляется");
});

test("node with no parents and no children (a lone root) still lands", () => {
  const { db, sessionId } = fresh();
  const ins = db.prepare(`insert into claim (id, session_id, text, is_root, created_at) values (?, ?, 'одинокий', 1, '2026-01-01T00:00:00Z')`);
  ins.run("cl_alone", sessionId);
  layoutGraph(db);
  const row = db.prepare("select x, y, layer from claim where id = 'cl_alone'").get() as { x: number | null; y: number | null; layer: number | null };
  assert.deepEqual(row, { x: 0, y: 0, layer: 0 });
});

test("window carries the real links: support inside the box, open doubt, nothing else", () => {
  const { db, sessionId } = fresh();
  build(db, sessionId);
  layoutGraph(db);
  // противоречие между двумя видимыми узлами
  const a = "cl_r0";
  const b = "cl_1";
  db.prepare(`insert into contradiction (id, session_id, claim_id, against_claim_id, evidence, opened_at)
    values ('cr_1', ?, ?, ?, 'в ответах: …', '2026-01-01T00:00:00Z')`).run(sessionId, b, a);
  const win = windowOf(db, { x0: -1e6, y0: -1e6, x1: 1e6, y1: 1e6 }, 500);
  const hold = win.edges.filter((e) => e.kind === "hold");
  const doubt = win.edges.filter((e) => e.kind === "doubt");
  assert.ok(hold.some((e) => e.from === b && e.to === a), "опора из окна обязана приехать");
  assert.deepEqual(doubt, [{ from: b, to: a, kind: "doubt" }], "открытое противоречие едет стрелкой от сомневающегося");
  assert.equal(win.total, (db.prepare("select count(*) n from claim").get() as { n: number }).n);

  // закрытое противоречие — не сомнение
  db.prepare("update contradiction set resolved_at = '2026-01-02T00:00:00Z', outcome = 'kept' where id = 'cr_1'").run();
  assert.deepEqual(windowOf(db, { x0: -1e6, y0: -1e6, x1: 1e6, y1: 1e6 }, 500).edges.filter((e) => e.kind === "doubt"), []);

  // ребро к узлу за окном не рисуется
  const tiny = windowOf(db, { x0: -1, y0: -1, x1: 1, y1: 1 }, 500);
  assert.ok(tiny.edges.every((e) => tiny.nodes.some((n) => n.id === e.from) && tiny.nodes.some((n) => n.id === e.to)),
    "призрачных рёбер за вьюпорт быть не может");
});

test("edge ceiling has its own truth flag, independent of the node cut", () => {
  const { db, sessionId } = fresh();
  build(db, sessionId);
  layoutGraph(db);
  // Раздуваем паутину до потолка: все рёбра — между узлами одного окна.
  // Паутина плотная: нужно >4000 пар, значит ≥65 узлов в окне.
  const n0 = (db.prepare("select count(*) n from claim").get() as { n: number }).n;
  const insClaim = db.prepare(`insert into claim (id, session_id, text, is_root, status, x, y, layer, created_at)
    values (?, ?, ?, 0, 'ok', ?, 10, 0, '2026-01-01T00:00:00Z')`);
  db.exec("begin");
  for (let i = 0; i < 70; i += 1) insClaim.run(`web_${i}`, sessionId, `паутина ${i}`, 1000 + i * 20);
  const ids = Array.from({ length: 70 }, (_, i) => `web_${i}`);
  for (const a of ids) {
    for (const b of ids) if (a !== b) db.prepare("insert into claim_support (claim_id, depends_on_claim_id) values (?, ?)").run(a, b);
  }
  db.exec("commit");
  void n0;
  const win = windowOf(db, { x0: -1e6, y0: -1e6, x1: 1e6, y1: 1e6 }, 500);
  assert.equal(win.edges.length, WINDOW_EDGE_LIMIT, "за потолок рёбер окно не вывозит");
  assert.equal(win.edges_truncated, true, "подрезка рёбер обязана быть названа");
  assert.equal(win.truncated, false, "узлы при этом целы — флаг рёбер сам по себе");
});

test("window names the lessons it colors: title per node, six freshest for the legend", () => {
  const { db, sessionId } = fresh();
  build(db, sessionId);
  layoutGraph(db);
  const win = windowOf(db, { x0: -1e6, y0: -1e6, x1: 1e6, y1: 1e6 }, 500);
  assert.ok(win.nodes.every((n) => n.session_title === "Карта"), "каждый узел везёт имя своего урока");
  assert.deepEqual(win.lessons, [{ rank: 1, title: "Карта" }], "один урок — одна строка легенды");

  // Восемь уроков: легенда знает ровно шесть свежих, последние по created_at.
  for (let i = 0; i < 7; i += 1) {
    createSession(db, { title: `Свежий ${i}`, now: () => new Date(Date.UTC(2035, 0, 2 + i)) });
  }
  const wide = windowOf(db, { x0: -1e6, y0: -1e6, x1: 1e6, y1: 1e6 }, 500);
  assert.equal(wide.lessons.length, 6);
  assert.equal(wide.lessons.at(-1)!.title, "Свежий 6");
  assert.ok(!wide.lessons.some((l) => l.title === "Карта"), "старый урок выпал из палитры — и это решение Map, не данных");
});
