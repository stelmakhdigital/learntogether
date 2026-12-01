// Server-side layout of the knowledge graph: layered by support chains
// (the probe chose it; force-directed died at 4.3 min on 20k nodes).
import type { Db } from "../db.ts";

/** A viewport can carry a dense web; past this the edges stop being honest anyway. */
export const WINDOW_EDGE_LIMIT = 4000;

/** Column per layer, nodes stacked vertically inside the layer (probe geometry). */
export const LAYER_GAP = 320;
export const NODE_GAP = 36;

export type Placed = { id: string; x: number; y: number; layer: number };

/** What a map marker needs: the node, its words, the lesson to jump back to,
 * and whether it stands under a question. */
export type MapNode = Placed & { text: string; session_id: string; status: string; group: number | null; session_title: string };

/** The freshest lessons, oldest-first: the map paints these six and only these. */
export type LessonColor = { rank: number; title: string };

type Row = { id: string; layer: number | null; x: number | null; y: number | null };

function loadGraph(db: Db): { claims: Row[]; kids: Map<string, string[]>; parents: Map<string, string[]> } {
  const claims = db.prepare("select id, layer, x, y from claim order by id").all() as Row[];
  const edges = db.prepare("select claim_id, depends_on_claim_id from claim_support order by claim_id, depends_on_claim_id").all() as {
    claim_id: string;
    depends_on_claim_id: string;
  }[];
  const kids = new Map<string, string[]>();
  const parents = new Map<string, string[]>();
  for (const e of edges) {
    (kids.get(e.depends_on_claim_id) ?? kids.set(e.depends_on_claim_id, []).get(e.depends_on_claim_id)!).push(e.claim_id);
    (parents.get(e.claim_id) ?? parents.set(e.claim_id, []).get(e.claim_id)!).push(e.depends_on_claim_id);
  }
  return { claims, kids, parents };
}

/** BFS layer from roots; orphans (unreachable, cycles) get layer after their placed parents. */
function computeLayers(claims: Row[], kids: Map<string, string[]>, parents: Map<string, string[]>): Map<string, number> {
  const layer = new Map<string, number>();
  const roots = claims.filter((c) => !parents.has(c.id)).map((c) => c.id);
  let wave = [...roots].sort();
  for (const id of wave) layer.set(id, 0);
  while (wave.length > 0) {
    const next: string[] = [];
    for (const id of wave) {
      for (const kid of kids.get(id) ?? []) {
        if (!layer.has(kid)) {
          layer.set(kid, (layer.get(id) ?? 0) + 1);
          next.push(kid);
        }
      }
    }
    wave = next;
  }
  // Cycles and nodes pointing at nothing: repeat until placed, layer after the deepest placed parent.
  const ids = claims.map((c) => c.id).sort();
  let moved = true;
  while (moved) {
    moved = false;
    for (const id of ids) {
      if (layer.has(id)) continue;
      const known = (parents.get(id) ?? []).map((p) => layer.get(p));
      if (known.some((v) => v === undefined)) continue;
      layer.set(id, known.length === 0 ? 0 : Math.max(...(known as number[])) + 1);
      moved = true;
    }
  }
  for (const id of ids) if (!layer.has(id)) layer.set(id, 0); // a cycle of roots: deterministic floor
  return layer;
}

/**
 * Fill empty coordinates only — a node the learner dragged keeps its place
 * (full rebuild is an explicit call, per the roadmap). Deterministic: roots
 * sorted by id, layers stacked in BFS order below whatever is already placed.
 */
export function layoutGraph(db: Db): { placed: number; kept: number } {
  const { claims, kids, parents } = loadGraph(db);
  const layer = computeLayers(claims, kids, parents);
  const byLayer = new Map<number, Row[]>();
  for (const c of claims) {
    const l = layer.get(c.id) ?? 0;
    (byLayer.get(l) ?? byLayer.set(l, []).get(l)!).push(c);
  }
  const updates: Placed[] = [];
  let kept = 0;
  for (const [l, rows] of [...byLayer.entries()].sort((a, b) => a[0] - b[0])) {
    const x = l * LAYER_GAP;
    let cursor = 0;
    for (const r of rows) if (r.x !== null && r.y !== null) cursor = Math.max(cursor, r.y + NODE_GAP);
    for (const r of rows) {
      if (r.x !== null && r.y !== null) {
        kept += 1;
        continue;
      }
      updates.push({ id: r.id, x, y: cursor, layer: l });
      cursor += NODE_GAP;
    }
  }
  db.transaction(() => {
    const up = db.prepare("update claim set x = ?, y = ?, layer = ? where id = ?");
    for (const u of updates) up.run(u.x, u.y, u.layer, u.id);
  })();
  return { placed: updates.length, kept };
}

/**
 * A node born from node_record must land on the map at once (item: the rail
 * and the map agree). Right under its deepest parent's column, stacked last.
 */
export function placeNewClaim(db: Db, claimId: string): Placed | null {
  if (!db.prepare("select 1 from claim where id = ?").get(claimId)) return null;
  const parents = db
    .prepare("select c.layer as layer from claim_support s join claim c on c.id = s.depends_on_claim_id where s.claim_id = ?")
    .all(claimId) as { layer: number | null }[];
  if (parents.length === 0 && db.prepare("select 1 from claim where id = ? and is_root = 0").get(claimId)) return null;
  const layer = parents.length === 0 ? 0 : Math.max(...parents.map((p) => p.layer ?? 0)) + 1;
  const x = layer * LAYER_GAP;
  // «Кто в колонке» — по слою, не по x: перетащенный узел выпал из x-колонки,
  // но место в строке слоя он занимает, и новый садится под него.
  const below = db.prepare("select max(y) as y from claim where layer = ? and id <> ?").get(layer, claimId) as { y: number | null };
  const y = below.y === null ? 0 : below.y + NODE_GAP;
  db.prepare("update claim set x = ?, y = ?, layer = ? where id = ?").run(x, y, layer, claimId);
  return { id: claimId, x, y, layer };
}

/**
 * Drag: the node goes to (x,y) and its whole support-subtree moves by the same
 * delta, in ONE transaction (the probe: 5 ms with it, 263 ms without).
 */
export function moveSubtree(db: Db, id: string, x: number, y: number): { moved: number; delta: { dx: number; dy: number } } | "unplaced" | null {
  const current = db.prepare("select x, y from claim where id = ?").get(id) as { x: number | null; y: number | null } | undefined;
  if (!current) return null;
  if (current.x === null || current.y === null) return "unplaced";
  // The subtree is walked in the base, not through memory: one drag must not
  // read the whole graph (every claim, every edge) to move one branch.
  // `union` dedups, so a mistaken support cycle cannot spin the walk.
  const delta = { dx: x - current.x!, dy: y - current.y! };
  const moved = db.transaction(() => {
    // Only placed descendants ride along; the unplaced ones belong to layoutGraph.
    const size = db
      .prepare(
        `with recursive sub(id) as (
           select @root
           union
           select s.claim_id from claim_support s join sub on sub.id = s.depends_on_claim_id
         ) select count(*) as n from sub`,
      )
      .get({ root: id }) as { n: number };
    db.prepare(
      `with recursive sub(id) as (
         select @root
         union
         select s.claim_id from claim_support s join sub on sub.id = s.depends_on_claim_id
       ) update claim set x = x + @dx, y = y + @dy
         where x is not null and y is not null and id in (select id from sub)`,
    ).run({ root: id, dx: delta.dx, dy: delta.dy });
    return size.n;
  })();
  return { moved, delta };
}

/** Viewport read: deterministic order, hard limit; the bbox rides claim_pos(x,y). */
/** A drawn link: an support (a holds onto b) or an open contradiction (a doubts b). */
export type MapEdge = { from: string; to: string; kind: "hold" | "doubt" };

export type MapWindow = { nodes: MapNode[]; edges: MapEdge[]; truncated: boolean; edges_truncated: boolean; total: number; lessons: LessonColor[] };

export function windowOf(
  db: Db,
  box: { x0: number; y0: number; x1: number; y1: number },
  limit: number,
): MapWindow {
  // Ask for one more than we show: only a real extra row says «cut». A list
  // exactly as long as the limit is not «truncated» — it is just that long.
  const rows = db
    .prepare(
      `select claim.id, claim.text, claim.session_id, claim.status, claim.x, claim.y, claim.layer,
             claim."group" as "group", session.title as session_title
         from claim join session on session.id = claim.session_id
        where claim.x is not null and claim.y is not null and claim.x between ? and ? and claim.y between ? and ?
        order by claim.x, claim.y, claim.id limit ?`,
    )
    .all(box.x0, box.x1, box.y0, box.y1, limit + 1) as MapNode[];
  const nodes = rows.slice(0, limit);
  const delivered = new Set(nodes.map((n) => n.id));
  // Edges ride the same box, both ends inside: the map draws what the viewport
  // can actually see, and an edge to an unseen node would draw a ghost.
  const box4 = [box.x0, box.x1, box.y0, box.y1] as const;
  const edges = db
    .prepare(
      `select s.claim_id as from_id, s.depends_on_claim_id as to_id, 'hold' as kind
         from claim_support s
         join claim a on a.id = s.claim_id
         join claim b on b.id = s.depends_on_claim_id
        where a.x between ? and ? and a.y between ? and ?
          and b.x between ? and ? and b.y between ? and ?
        union all
       select c.claim_id, c.against_claim_id, 'doubt'
         from contradiction c
         join claim a on a.id = c.claim_id
         join claim b on b.id = c.against_claim_id
        where c.resolved_at is null
          and a.x between ? and ? and a.y between ? and ?
          and b.x between ? and ? and b.y between ? and ?
        order by kind, from_id, to_id limit ?`,
    )
    // One more than we draw: only a real extra row says the web was cut.
    .all(...box4, ...box4, ...box4, ...box4, WINDOW_EDGE_LIMIT + 1) as { from_id: string; to_id: string; kind: "hold" | "doubt" }[];
  const edgesCut = edges.length > WINDOW_EDGE_LIMIT;
  const total = (db.prepare("select count(*) as n from claim where x is not null and y is not null").get() as { n: number }).n;
  return {
    nodes,
    // The box filter above is cheap pre-selection; the promise to the caller is
    // stricter: an edge rides only when both ends are nodes this response delivers.
    edges: edges
      .slice(0, WINDOW_EDGE_LIMIT)
      .map((e) => ({ from: e.from_id, to: e.to_id, kind: e.kind }))
      .filter((e) => delivered.has(e.from) && delivered.has(e.to)),
    truncated: rows.length > limit,
    // Edges have their own ceiling and say their own truth about it.
    edges_truncated: edgesCut,
    // The census says «drawn N of M»: M is every placed node, not just this box.
    total,
    // Colors belong to the six freshest lessons — the legend names them too.
    lessons: db
      .prepare(
        `select r as rank, title from (
           select title, dense_rank() over (order by created_at, rowid) as r
             from session
         )
         where r > (select coalesce(max(r), 0) - 6 from (select dense_rank() over (order by created_at, rowid) as r from session))
         order by r`,
      )
      .all() as LessonColor[],
  };
}
