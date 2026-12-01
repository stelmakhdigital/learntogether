import { newId, nextDueAt, nextRating, systemClock, type Clock, type Verdict } from "@lth/domain";
import type { Db } from "../migrate.ts";

export type NodeRow = {
  id: string;
  kind: "concept" | "aim" | "source" | "question";
  title: string;
  summary: string;
  rating: number;
  due_at: string | null;
};

export type EdgeRow = { id: string; from_node: string; to_node: string; kind: string; weight: number };

/** M-08 in its minimal form: an accepted check is a piece of knowledge born.
 * Same title means the same node — a lesson must not clone concepts. */
export function upsertNode(
  db: Db,
  input: { title: string; kind?: NodeRow["kind"]; summary?: string; sessionId?: string },
  now: Clock = systemClock,
): NodeRow {
  const title = input.title.trim();
  if (title === "") throw new Error("узел без названия не рождается");
  const existing = db.prepare("select id from node where lower(title) = lower(?)").get(title) as
    | { id: string }
    | undefined;
  if (existing !== undefined) return getNode(db, existing.id) as NodeRow;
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
  input: { from: string; to: string; kind?: EdgeRow["kind"]; weight?: number },
  now: Clock = systemClock,
): void {
  if (input.from === input.to) throw new Error("узел не опирается на себя");
  db.prepare(
    "insert into edge (id, from_node, to_node, kind, weight, created_at) values (?, ?, ?, ?, ?, ?) on conflict (from_node, to_node, kind) do nothing",
  ).run(newId("ed"), input.from, input.to, input.kind ?? "supports", input.weight ?? 1, now().toISOString());
}

/** The window is capped by rule, not by hope: the client gets at most this many nodes. */
export const GRAPH_WINDOW_LIMIT = 20_000;

export function graphWindow(db: Db, limit = GRAPH_WINDOW_LIMIT): { nodes: (NodeRow & { x: number; y: number })[]; edges: EdgeRow[] } {
  const capped = Math.max(1, Math.min(limit, GRAPH_WINDOW_LIMIT));
  const nodes = db
    .prepare(
      `select n.id, n.kind, n.title, n.summary, n.rating, n.due_at, coalesce(l.x, 0) as x, coalesce(l.y, 0) as y
       from node n left join layout l on l.node_id = n.id order by n.created_at limit ?`,
    )
    .all(capped) as (NodeRow & { x: number; y: number })[];
  const ids = new Set(nodes.map((n) => n.id));
  const edges = db
    .prepare("select id, from_node, to_node, kind, weight from edge")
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

/** M-13: the verdict moves the rating and the due date follows the rating.
 * The scheduler lives in the domain; the row only stores its answer. */
export function reviewNode(db: Db, id: string, verdict: Verdict, now: Clock = systemClock): NodeRow {
  const node = getNode(db, id);
  if (node === undefined) throw new Error("повторяем только существующий узел");
  const rating = nextRating(node.rating, verdict);
  const due = nextDueAt(rating, now().toISOString());
  db.prepare("update node set rating = ?, due_at = ? where id = ?").run(rating, due, id);
  return getNode(db, id) as NodeRow;
}

export function getNodeByTitle(db: Db, title: string): NodeRow | undefined {
  const row = db.prepare("select id from node where lower(title) = lower(?)").get(title.trim()) as
    | { id: string }
    | undefined;
  return row === undefined ? undefined : getNode(db, row.id);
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
