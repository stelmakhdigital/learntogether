// Stage 3 acceptance, the number D-011 asks for: the graph limits are pinned by
// a test, not by a comment. 20 000 nodes in a real file database, and the reads
// the map, the search, the node screen and the queue actually take stay inside
// 150 ms (roadmap этап 3).
//
// Why a file and not ":memory:": the shipped app reads a file, and WAL plus the
// page cache are part of what a budget is allowed to cost.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createSession,
  layoutGraph,
  migrate,
  nodeScreen,
  openDb,
  placeNewClaim,
  reviewQueue,
  searchClaims,
  windowOf,
  WINDOW_EDGE_LIMIT,
  type Db,
} from "@lth/data";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

/** The acceptance number, from roadmap этап 3. Not to be lowered silently. */
const BUDGET_MS = 150;

/** Layout runs at startup and on demand, not per request, so it carries its own rail. */
const LAYOUT_BUDGET_MS = 400;

const TOTAL_NODES = 20_000;
const LESSONS = 100;

/** Words spread over every node, so FTS gets a real corpus and not one term. */
const WORDS =
  "термодинамика равновесие энтропия энергия работа тепло рычаг момент сила опора поле поток частица заряд спираль ритм план корень лист ветвь слой".split(
    " ",
  );

const tmp: string[] = [];

function openMigrated(name: string): { db: Db; file: string } {
  const dir = mkdtempSync(join(tmpdir(), `lth-load-${name}-`));
  tmp.push(dir);
  const file = join(dir, "graph.db");
  const db = openDb(file);
  migrate(db, { dir: MIGRATIONS, file });
  return { db, file };
}

/**
 * The 20 000-node graph: 100 lessons, a root per lesson and support chains
 * three wide, a cross-link every 25th node, `group` = lesson rank. Built once
 * for the process — the tests below read it, none of them rebuild it.
 */
function build20k(): Db {
  const { db } = openMigrated("graph");
  const insSession = db.prepare("insert into session (id, title, created_at) values (?, ?, ?)");
  const insClaim = db.prepare(
    `insert into claim (id, session_id, text, is_root, "group", created_at) values (?, ?, ?, ?, ?, '2026-01-01T00:00:00Z')`,
  );
  const link = db.prepare("insert into claim_support (claim_id, depends_on_claim_id) values (?, ?)");

  db.exec("begin");
  const perLesson = Math.ceil(TOTAL_NODES / LESSONS);
  let made = 0;
  for (let lesson = 0; lesson < LESSONS && made < TOTAL_NODES; lesson += 1) {
    const sessionId = `ses_${String(lesson).padStart(4, "0")}`;
    insSession.run(sessionId, `Урок ${lesson}`, new Date(Date.UTC(2026, 0, 1, 0, 0, lesson)).toISOString());
    const text = (n: number, kind: string): string =>
      `${WORDS[n % WORDS.length]} ${kind} ${n}: связь ${WORDS[(n * 7) % WORDS.length]} и ${WORDS[(n * 11) % WORDS.length]}`;

    const root = `clm_${made}`;
    insClaim.run(root, sessionId, text(made, "корень"), 1, lesson + 1);
    made += 1;

    let frontier = [root];
    // Breadth-first down the chain until the lesson has its share of nodes.
    while (frontier.length > 0 && made % perLesson !== 0 && made < TOTAL_NODES) {
      const next: string[] = [];
      for (const parent of frontier) {
        for (let child = 0; child < 3 && made % perLesson !== 0 && made < TOTAL_NODES; child += 1) {
          const id = `clm_${made}`;
          insClaim.run(id, sessionId, text(made, "узел"), 0, lesson + 1);
          link.run(id, parent);
          if (made % 25 === 0 && frontier.length > 1) link.run(id, frontier[0]!);
          next.push(id);
          made += 1;
        }
      }
      frontier = next;
    }
  }
  db.exec("commit");

  const placed = layoutGraph(db);
  assert.equal(placed.placed, TOTAL_NODES, "раскладка обязана поставить все узлы");
  assert.equal((db.prepare("select count(*) n from claim where x is not null").get() as { n: number }).n, TOTAL_NODES);
  return db;
}

const map = build20k();
const span = map.prepare("select min(x) a, min(y) b, max(x) c, max(y) d from claim").get() as {
  a: number;
  b: number;
  c: number;
  d: number;
};

/** Median of `runs` timings: one cold page must not decide the gate. */
function medianMs(fn: () => unknown, runs = 5): number {
  fn();
  const times: number[] = [];
  for (let i = 0; i < runs; i += 1) {
    const start = performance.now();
    fn();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return times[Math.floor(runs / 2)]!;
}

test(`20 000 nodes: the map window answers within ${BUDGET_MS} ms`, () => {
  const whole = { x0: span.a - 1, y0: span.b - 1, x1: span.c + 1, y1: span.d + 1 };
  // Zoomed out over the whole map — the largest box there is: every node inside.
  const zoomedOut = medianMs(() => {
    const view = windowOf(map, whole, 500);
    assert.equal(view.nodes.length, 500, "окно режется по limit, а не по размеру базы");
    assert.equal(view.truncated, true);
    assert.ok(view.edges.length <= WINDOW_EDGE_LIMIT, "рёбра имеют собственный предел");
    assert.equal(view.total, TOTAL_NODES, "«N из M» считает все узлы, а не окно");
  });

  // A screen-sized viewport: the box the map asks for while scrolling and zooming.
  const viewport = medianMs(() => {
    const view = windowOf(map, { x0: span.a, y0: span.b, x1: span.a + 640, y1: span.b + 900 }, 300);
    assert.ok(view.nodes.length > 0, "окно пустое там, где узлы есть");
  });

  // Off the map: panning into the dark must not turn into a full scan either.
  const empty = medianMs(() => windowOf(map, { x0: 1e7, y0: 1e7, x1: 1e7 + 200, y1: 1e7 + 200 }, 300));

  console.log(`  · window: whole ${zoomedOut.toFixed(1)} ms, viewport ${viewport.toFixed(1)} ms, empty ${empty.toFixed(1)} ms`);
  for (const [name, took] of [["whole map", zoomedOut], ["viewport", viewport], ["empty box", empty]] as const) {
    assert.ok(took <= BUDGET_MS, `${name} window took ${took.toFixed(1)} ms`);
  }
});

test(`20 000 nodes: FTS search answers within ${BUDGET_MS} ms`, () => {
  const queries = ["равновесие", "связь", "термодинамика узла", "рычаг момент сила", "энтроп*", "такого слова нет вовсе"];
  const timing: string[] = [];
  for (const query of queries) {
    const took = medianMs(() => searchClaims(map, query, 20));
    timing.push(`${query} ${took.toFixed(1)} ms`);
    assert.ok(took <= BUDGET_MS, `search "${query}" took ${took.toFixed(1)} ms`);
  }
  // The corpus is real: a common word fills the list, a nonsense phrase empties it.
  assert.equal(searchClaims(map, "равновесие", 20).length, 20);
  assert.deepEqual(searchClaims(map, "такого слова нет вовсе", 20), []);
  console.log(`  · search: ${timing.join(", ")}`);
});

test(`20 000 nodes: the node screen and the review queue answer within ${BUDGET_MS} ms`, () => {
  const ids = map.prepare("select id from claim order by id limit 20").all() as { id: string }[];
  let index = 0;
  const screen = medianMs(() => {
    assert.ok(nodeScreen(map, ids[index++ % ids.length]!.id));
  });

  // Every node here matured long ago: the queue reads its worst case, 20 000 due.
  const queue = medianMs(() => {
    assert.equal(reviewQueue(map, new Date("2026-06-01T00:00:00Z"), 50).reviews.length, 50);
  });

  console.log(`  · node screen ${screen.toFixed(1)} ms, review queue ${queue.toFixed(1)} ms`);
  assert.ok(screen <= BUDGET_MS, `node screen took ${screen.toFixed(1)} ms`);
  assert.ok(queue <= BUDGET_MS, `review queue took ${queue.toFixed(1)} ms`);
});

test(`the one-off layout of 20 000 nodes stays inside ${LAYOUT_BUDGET_MS} ms`, () => {
  // Measured on this machine: ~180 ms for a full placement (round-1 report).
  // The rail is that number with room for a slower disk — and it is a startup
  // cost, not a request path: GET /api/graph/window only ever reads positions.
  const { db } = openMigrated("layout");
  const sessionId = createSession(db, { title: "Раскладка" }).id;
  db.exec("begin");
  const ins = db.prepare(`insert into claim (id, session_id, text, is_root, "group", created_at) values (?, ?, ?, 1, 1, '2026-01-01T00:00:00Z')`);
  for (let i = 0; i < TOTAL_NODES; i += 1) ins.run(`clm_${i}`, sessionId, `узел ${i}`);
  db.exec("commit");

  const wipe = db.prepare("update claim set x = null, y = null, layer = null");
  const full = medianMs(() => {
    wipe.run();
    assert.equal(layoutGraph(db).placed, TOTAL_NODES);
  }, 3);

  // Steady state: the same call over an already placed graph moves nothing.
  const repeat = medianMs(() => {
    const result = layoutGraph(db);
    assert.equal(result.placed, 0);
    assert.equal(result.kept, TOTAL_NODES);
  });

  // And the path a lesson takes: a node born from an accepted step must land on
  // the map at once, under its deepest parent.
  let bornCount = 0;
  const born = medianMs(() => {
    const id = `clm_born_${bornCount++}`;
    db.prepare(`insert into claim (id, session_id, text, is_root, "group", created_at) values (?, ?, ?, 0, 1, '2026-01-01T00:00:00Z')`).run(
      id,
      sessionId,
      `новый узел ${id}`,
    );
    db.prepare("insert into claim_support (claim_id, depends_on_claim_id) values (?, 'clm_0')").run(id);
    assert.ok(placeNewClaim(db, id), "новый узел обязан сесть на карту сразу");
  });

  console.log(`  · layout: full ${full.toFixed(1)} ms, repeat ${repeat.toFixed(1)} ms, one new node ${born.toFixed(1)} ms`);
  assert.ok(full <= LAYOUT_BUDGET_MS, `full layout took ${full.toFixed(1)} ms`);
  assert.ok(repeat <= BUDGET_MS, `idempotent layout took ${repeat.toFixed(1)} ms`);
  assert.ok(born <= BUDGET_MS, `placing one new node took ${born.toFixed(1)} ms`);
});

process.on("exit", () => {
  map.close();
  for (const dir of tmp) rmSync(dir, { recursive: true, force: true });
});
