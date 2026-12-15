import {
  DEFAULT_FSRS_SETTINGS,
  DEFAULT_WEIGHTS,
  fsrsRating,
  grade,
  newCard,
  newId,
  systemClock,
  type CardState,
  type Clock,
  type FsrsSettings,
  type Verdict,
} from "@lth/domain";
import type { Db } from "../migrate.ts";

export type NodeRow = {
  id: string;
  kind: "concept" | "aim" | "source" | "question";
  title: string;
  summary: string;
  rating: number;
  due_at: string | null;
};

export type EdgeRow = {
  id: string;
  from_node: string;
  to_node: string;
  kind: string;
  weight: number;
  note: string;
  resolved_at: string | null;
  resolved_seq: number | null;
};

/** M-08 in its minimal form: an accepted check is a piece of knowledge born.
 * Same title means the same node — a lesson must not clone concepts. */
export function upsertNode(
  db: Db,
  input: { title: string; kind?: NodeRow["kind"]; summary?: string; sessionId?: string },
  now: Clock = systemClock,
): NodeRow {
  const title = input.title.trim();
  if (title === "") throw new Error("узел без названия не рождается");
  const existing = findByTitle(db, title);
  if (existing !== undefined) return existing;
  const id = newId("nd");
  db.prepare(
    "insert into node (id, kind, title, summary, source_session, created_at) values (?, ?, ?, ?, ?, ?)",
  ).run(id, input.kind ?? "concept", title, input.summary ?? "", input.sessionId ?? null, now().toISOString());
  return getNode(db, id) as NodeRow;
}

export function getNode(db: Db, id: string): NodeRow | undefined {
  return db.prepare("select id, kind, title, summary, rating, due_at from node where id = ?").get(id) as
    | NodeRow
    | undefined;
}

export function linkNodes(
  db: Db,
  input: { from: string; to: string; kind?: EdgeRow["kind"]; weight?: number; note?: string },
  now: Clock = systemClock,
): void {
  if (input.from === input.to) throw new Error("узел не опирается на себя");
  db.prepare(
    "insert into edge (id, from_node, to_node, kind, weight, note, created_at) values (?, ?, ?, ?, ?, ?, ?) on conflict (from_node, to_node, kind) do nothing",
  ).run(
    newId("ed"),
    input.from,
    input.to,
    input.kind ?? "supports",
    input.weight ?? 1,
    input.note ?? "",
    now().toISOString(),
  );
}

/**
 * M-19, M-20: a contradiction is raised with a reason and never alongside a
 * support between the same two nodes — in either direction. The check lives here,
 * in the only writer of edges, so the teacher's tool and a person's own
 * «these two do not agree» cannot drift apart (M-21).
 */
export function linkContradiction(
  db: Db,
  input: { from: string; to: string; note: string },
  now: Clock = systemClock,
): EdgeRow {
  const note = input.note.trim();
  if (note === "") throw new Error("противоречие без причины не заводится");
  if (input.from === input.to) throw new Error("узел не противоречит себе");
  const held = db
    .prepare(
      `select kind from edge
       where resolved_at is null and (
         (from_node = ? and to_node = ?) or (from_node = ? and to_node = ?)
       ) and kind in ('supports', 'requires')`,
    )
    .all(input.from, input.to, input.to, input.from) as { kind: string }[];
  if (held.length > 0) throw new Error("узел уже опирается на этот — опора и опровержение не уживаются");
  // A settled dispute that comes back is a live dispute: the unique key keeps one
  // row per pair, so raising again reopens that row instead of quietly doing
  // nothing and leaving the map showing a conflict nobody can see.
  const settled = db
    .prepare(
      `select id from edge
       where kind = 'contradicts' and ((from_node = ? and to_node = ?) or (from_node = ? and to_node = ?))`,
    )
    .get(input.from, input.to, input.to, input.from) as { id: string } | undefined;
  if (settled !== undefined) {
    // Either direction of the pair counts — a conflict raised the other way round
    // earlier is the same dispute, and leaving it settled would hide a live one.
    db.prepare(
      "update edge set from_node = ?, to_node = ?, note = ?, created_at = ?, resolved_at = null, resolved_seq = null where id = ?",
    ).run(input.from, input.to, note, now().toISOString(), settled.id);
  } else {
    linkNodes(db, { from: input.from, to: input.to, kind: "contradicts", note }, now);
  }
  return (
    db
      .prepare("select id, from_node, to_node, kind, weight, note, resolved_at, resolved_seq from edge where from_node = ? and to_node = ? and kind = 'contradicts'")
      .get(input.from, input.to) as EdgeRow
  );
}

/**
 * M-22: a defended side ends the dispute. Returns the edges it settled so the
 * caller can name each one in the transcript — the graph forgets the scar, the
 * lesson keeps the story.
 */
export function resolveContradictions(
  db: Db,
  input: { nodeId: string; seq: number },
  now: Clock = systemClock,
): EdgeRow[] {
  const open = db
    .prepare(
      `select id, from_node, to_node, kind, weight, note, resolved_at, resolved_seq from edge
       where kind = 'contradicts' and resolved_at is null and (from_node = ? or to_node = ?)`,
    )
    .all(input.nodeId, input.nodeId) as EdgeRow[];
  if (open.length === 0) return [];
  const resolved = now().toISOString();
  const settle = db.prepare("update edge set resolved_at = ?, resolved_seq = ? where id = ?");
  db.transaction(() => {
    for (const edge of open) settle.run(resolved, input.seq, edge.id);
  })();
  return open.map((edge) => ({ ...edge, resolved_at: resolved, resolved_seq: input.seq }));
}

/** Open contradictions of a node, with the reason and the other side's title. */
export function contradictionsOf(
  db: Db,
  nodeId: string,
): { other_id: string; other_title: string; note: string; seq: number | null }[] {
  return db
    .prepare(
      `select case when e.from_node = @id then e.to_node else e.from_node end as other_id,
              n.title as other_title, e.note as note, e.created_at as created_at
       from edge e join node n on n.id = (case when e.from_node = @id then e.to_node else e.from_node end)
       where e.kind = 'contradicts' and e.resolved_at is null and (e.from_node = @id or e.to_node = @id)
       order by e.created_at`,
    )
    .all({ id: nodeId }) as { other_id: string; other_title: string; note: string; seq: number | null }[];
}

/** The window is capped by rule, not by hope: the client gets at most this many nodes. */
export const GRAPH_WINDOW_LIMIT = 20_000;

export function graphWindow(db: Db, limit = GRAPH_WINDOW_LIMIT): { nodes: (NodeRow & { x: number; y: number; session: string })[]; edges: EdgeRow[] } {
  const capped = Math.max(1, Math.min(limit, GRAPH_WINDOW_LIMIT));
  const nodes = db
    .prepare(
      `select n.id, n.kind, n.title, n.summary, n.rating, n.due_at, coalesce(l.x, 0) as x, coalesce(l.y, 0) as y,
         coalesce(n.source_session, '') as session
       from node n left join layout l on l.node_id = n.id order by n.created_at limit ?`,
    )
    .all(capped) as (NodeRow & { x: number; y: number; session: string })[];
  const ids = new Set(nodes.map((n) => n.id));
  // Settled disputes are off the map (M-22): a red line that can never go away
  // teaches the learner that contradictions are permanent.
  const edges = db
    .prepare("select id, from_node, to_node, kind, weight, note, resolved_at, resolved_seq from edge where resolved_at is null")
    .all()
    .filter((e) => ids.has((e as EdgeRow).from_node) && ids.has((e as EdgeRow).to_node)) as EdgeRow[];
  return { nodes, edges };
}

export function unpositionedNodeIds(db: Db): string[] {
  return (db.prepare("select id from node where id not in (select node_id from layout)").all() as { id: string }[]).map(
    (row) => row.id,
  );
}

export function savePositions(db: Db, positions: readonly { id: string; x: number; y: number }[]): void {
  const put = db.prepare("insert into layout (node_id, x, y) values (?, ?, ?) on conflict (node_id) do update set x = excluded.x, y = excluded.y");
  db.transaction(() => {
    for (const p of positions) put.run(p.id, p.x, p.y);
  })();
}

export type NeighborLink = { kind: string; direction: "out" | "in"; node: { id: string; kind: NodeRow["kind"]; title: string } };

/** The node screen answers «what holds it, what questions it» straight from
 * the edges — the client must not download the whole graph to answer it. */
export function nodeNeighbors(db: Db, id: string, limit = 40): { node: NodeRow; links: NeighborLink[] } | null {
  const node = getNode(db, id);
  if (node === undefined) return null;
  const rows = db
    .prepare(
      `select e.kind as kind, e.from_node as from_node, e.to_node as to_node,
              n.id as other_id, n.kind as other_kind, n.title as other_title
       from edge e join node n on n.id = case when e.from_node = ? then e.to_node else e.from_node end
       where e.from_node = ? or e.to_node = ?
       order by e.created_at limit ?`,
    )
.all(id, id, id, Math.max(1, Math.min(limit, 200))) as {
      kind: string;
      from_node: string;
      to_node: string;
      other_id: string;
      other_kind: NodeRow["kind"];
      other_title: string;
    }[];
  const links: NeighborLink[] = rows.map((r) => ({
    kind: r["kind"],
    direction: r["from_node"] === id ? "out" : "in",
    node: { id: r.other_id, kind: r.other_kind, title: r.other_title },
  }));
  return { node, links };
}

/** Search is prefix-per-token over the FTS index; fts5 syntax characters are
 * dropped, so a stray quote searches instead of throwing. */
export function searchNodes(
  db: Db,
  query: string,
  limit = 20,
): { id: string; kind: NodeRow["kind"]; title: string }[] {
  const q = query
    .replace(/["()*:^-]/g, " ")
    .split(/\s+/)
    .filter((token) => token !== "")
    .map((token) => `"${token}"*`)
    .join(" ");
  if (q === "") return [];
  return db
    .prepare(
      `select n.id, n.kind, n.title
       from node_search s join node n on n.id = s.node_id
       where node_search match ? order by rank limit ?`,
    )
    .all(q, Math.max(1, Math.min(limit, 100))) as { id: string; kind: NodeRow["kind"]; title: string }[];
}

/** M-13 with FSRS-7: every graded answer moves the node's memory state and the
 * due date; the display rating (graph radius) follows difficulty. Settings stay
 * defaults until the settings screen lets the learner retune them. */
export function reviewNode(
  db: Db,
  id: string,
  verdict: Verdict,
  settings: FsrsSettings = DEFAULT_FSRS_SETTINGS,
  now: Clock = systemClock,
): NodeRow {
  const row = db
    .prepare(
      "select id, due_at, fsrs_state, step, stability, difficulty, stability_fast, reps, lapses, last_at from node where id = ?",
    )
    .get(id) as
    | {
        id: string;
        due_at: string | null;
        fsrs_state: CardState["state"];
        step: number;
        stability: number;
        difficulty: number;
        stability_fast: number;
        reps: number;
        lapses: number;
        last_at: string | null;
      }
    | undefined;
  if (row === undefined) throw new Error("повторяем только существующий узел");
  const at = now().getTime();
  const rating = fsrsRating(verdict);
  if (rating === null) return getNode(db, id) as NodeRow; // no_answer: memory keeps its shape
  const card: CardState =
    row.reps === 0 && row.fsrs_state === "new"
      ? newCard(at)
      : {
          state: row.fsrs_state,
          step: row.step,
          memory: {
            stability: row.stability,
            difficulty: row.difficulty,
            stabilityFast: row.stability_fast > 0 ? row.stability_fast : row.stability,
          },
          reps: row.reps,
          lapses: row.lapses,
          dueAt: row.due_at === null ? at : Date.parse(row.due_at),
          lastAt: row.last_at === null ? at : Date.parse(row.last_at),
        };
  const next = grade([...DEFAULT_WEIGHTS], card, rating, at, settings);
  // Display rating 0..5 from difficulty: an easy card is a known card.
  const display = Math.max(0, Math.min(5, Math.round(6 - next.memory.difficulty)));
  db.prepare(
    `update node set fsrs_state = ?, step = ?, stability = ?, difficulty = ?, stability_fast = ?,
       reps = ?, lapses = ?, last_at = ?, rating = ?, due_at = ?
     where id = ?`,
  ).run(
    next.state,
    next.step,
    next.memory.stability,
    next.memory.difficulty,
    next.memory.stabilityFast,
    next.reps,
    next.lapses,
    new Date(next.lastAt).toISOString(),
    display,
    new Date(next.dueAt).toISOString(),
    id,
  );
  return getNode(db, id) as NodeRow;
}

/** SQLite lower()/NOCASE знают только латиницу — «Указатель» и «указатель»
 * для них разные. Регистронезависимая сверка идёт в JS (ru-locale); граф мал,
 * линейный проход дешевле миграции с title_norm. */
export function findByTitle(db: Db, title: string): NodeRow | undefined {
  const key = title.trim().toLocaleLowerCase("ru");
  if (key === "") return undefined;
  const rows = db.prepare("select id, title from node").all() as { id: string; title: string }[];
  const hit = rows.find((r) => r.title.toLocaleLowerCase("ru") === key);
  return hit === undefined ? undefined : getNode(db, hit.id);
}

export function getNodeByTitle(db: Db, title: string): NodeRow | undefined {
  return findByTitle(db, title);
}

/** Every graded answer with a stated confidence is one observation for the
 * node: lesson checks match by the node title, review verdicts carry the id. */
export function nodeObservations(db: Db, nodeId: string): { confidence: number; correct: boolean }[] {
  const node = getNode(db, nodeId);
  if (node === undefined) return [];
  const rows = db
    .prepare(
      `select e.payload as payload
       from event e
       where e.type = 'verdict'
         and (
           json_extract(e.payload, '$.node_id') = ?
           or exists (
             select 1 from check_item c
             where c.id = json_extract(e.payload, '$.check_id')
               and lower(c.prompt) = lower(?)
           )
         )
         and json_extract(e.payload, '$.confidence') is not null`,
    )
    .all(nodeId, node.title) as { payload: string }[];
  return rows.map((row) => {
    const p = JSON.parse(row.payload) as { confidence?: unknown; verdict?: unknown };
    return { confidence: Number(p.confidence), correct: p.verdict === "correct" };
  });
}

// ── цепочки вывода ───────────────────────────────────────────────────────────
// «Связи между фактами — сами факты»: аргумент {посылки ⇒ заключение} хранится
// отдельно от рёбер, дубль опознаётся по (conclusion, sorted premises).

export type ChainRow = {
  id: string;
  conclusion: string;
  conclusionTitle: string;
  premises: { id: string; title: string }[];
  note: string;
  session: string;
  created_at: string;
};

export function addChain(
  db: Db,
  input: { conclusionId: string; premiseIds: string[]; note?: string; session?: string },
  now: Clock = systemClock,
): ChainRow | undefined {
  const premises = [...new Set(input.premiseIds)].filter((p) => p !== input.conclusionId).sort();
  if (premises.length === 0) return undefined;
  const id = newId("arg");
  const inserted = db
    .prepare(
      "insert into chain (id, conclusion, premises, note, session, created_at) values (?, ?, ?, ?, ?, ?) on conflict (conclusion, premises) do nothing",
    )
    .run(id, input.conclusionId, JSON.stringify(premises), input.note ?? "", input.session ?? "", now().toISOString());
  if (inserted.changes === 0) return undefined;
  return listChains(db).find((c) => c.id === id);
}

export function listChains(db: Db, limit = 2_000): ChainRow[] {
  const rows = db
    .prepare("select id, conclusion, premises, note, session, created_at from chain order by created_at limit ?")
    .all(limit) as { id: string; conclusion: string; premises: string; note: string; session: string; created_at: string }[];
  const title = db.prepare("select title from node where id = ?");
  return rows.map((r) => {
    const ids = JSON.parse(r.premises) as string[];
    return {
      id: r.id,
      conclusion: r.conclusion,
      conclusionTitle: (title.get(r.conclusion) as { title: string } | undefined)?.title ?? "",
      premises: ids.map((id) => ({ id, title: (title.get(id) as { title: string } | undefined)?.title ?? "" })),
      note: r.note,
      session: r.session,
      created_at: r.created_at,
    };
  });
}
