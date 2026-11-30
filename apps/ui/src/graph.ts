/**
 * The map's reading of the server's answers. Everything the canvas draws
 * passes through these guards: a half-broken row drops, half-truths about the
 * viewport (a missing `truncated`) do not.
 */
import type { LessonColor, MapEdge, MapNode, MapWindow, NodeBrief, NodeScreen } from "./api.ts";
import type { Key, Language } from "./i18n.ts";
import { when } from "./time.ts";

function str(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** A due date we cannot read as a date is not a date: the panel gets «no date». */
function date(v: unknown): string | null {
  if (typeof v !== "string" || v === "") return null;
  return Number.isNaN(Date.parse(v)) ? null : v;
}

export function parseWindow(raw: unknown): MapWindow {
  const body = (raw ?? {}) as Record<string, unknown>;
  const rawNodes = Array.isArray(body.nodes) ? body.nodes : [];
  const nodes: MapNode[] = [];
  for (const row of rawNodes) {
    const n = (row ?? {}) as Record<string, unknown>;
    const id = str(n.id);
    const text = str(n.text);
    const sessionId = str(n.session_id);
    const x = num(n.x);
    const y = num(n.y);
    if (id === null || text === null || sessionId === null || x === null || y === null) continue;
    const sessionTitle = str(n.session_title);
    if (sessionTitle === null) continue;
    nodes.push({ id, text, session_id: sessionId, session_title: sessionTitle, x, y, layer: num(n.layer) ?? 0, status: str(n.status) ?? "ok", group: num(n.group) });
  }
  const ids = new Set(nodes.map((n) => n.id));
  const rawEdges = Array.isArray(body.edges) ? body.edges : [];
  const edges: MapEdge[] = [];
  for (const row of rawEdges) {
    const e = (row ?? {}) as Record<string, unknown>;
    const from = str(e.from);
    const to = str(e.to);
    const kind = e.kind === "hold" || e.kind === "doubt" ? e.kind : null;
    if (from === null || to === null || kind === null || from === to) continue;
    // An edge to a node the window never showed would draw a ghost.
    if (!ids.has(from) || !ids.has(to)) continue;
    edges.push({ from, to, kind });
  }
  const total = num(body.total) ?? nodes.length;
  const lessons: LessonColor[] = [];
  if (Array.isArray(body.lessons)) {
    for (const row of body.lessons) {
      const l = (row ?? {}) as Record<string, unknown>;
      const rank = num(l.rank);
      const title = str(l.title);
      if (rank === null || title === null) continue;
      lessons.push({ rank, title });
    }
  }
  return { nodes, edges, truncated: body.truncated === true, edgesTruncated: body.edges_truncated === true, total, lessons };
}

function briefs(raw: unknown): NodeBrief[] {
  if (!Array.isArray(raw)) return [];
  const out: NodeBrief[] = [];
  for (const row of raw) {
    const b = (row ?? {}) as Record<string, unknown>;
    const id = str(b.id);
    const text = str(b.text);
    if (id === null || text === null) continue;
    out.push(typeof b.evidence === "string" ? { id, text, evidence: b.evidence } : { id, text });
  }
  return out;
}

export function parseNode(raw: unknown): NodeScreen | null {
  const node = ((raw ?? {}) as Record<string, unknown>).node;
  const n = (node ?? {}) as Record<string, unknown>;
  const id = str(n.id);
  const text = str(n.text);
  const sessionId = str(n.session_id);
  const sessionTitle = str(n.session_title);
  if (id === null || text === null || sessionId === null || sessionTitle === null) return null;
  return {
    id,
    text,
    group: num(n.group),
    status: str(n.status) ?? "ok",
    session_id: sessionId,
    session_title: sessionTitle,
    origin_step_accepted: n.origin_step_accepted === true || n.origin_step_accepted === 1,
    supports: briefs(n.supports),
    supported_by: briefs(n.supported_by),
    doubts: briefs(n.doubts),
    doubted_by: briefs(n.doubted_by),
    review_at: date(n.review_at),
    stability: Math.max(0, num(n.stability) ?? 0),
  };
}

/** One line of the node panel's «when to review» block. */
export type ReviewLine = { key: Key; params?: Record<string, string | number> };

/**
 * What the panel may say about a repeat, from the two facts the server signs:
 * a date, and whether memory was ever measured for this node. No date says
 * nothing else — «not measured» under «no date» would explain a schedule the
 * learner cannot see. Absence of measurement is stability 0, the server's own
 * marker; it is not a zero of forgetting and never reads as one.
 */
export function reviewLines(node: Pick<NodeScreen, "review_at" | "stability">, language: Language): ReviewLine[] {
  if (node.review_at === null) return [{ key: "map.node.review.none" }];
  const lines: ReviewLine[] = [{ key: "map.node.review.date", params: { when: when(node.review_at, language) } }];
  if (node.stability === 0) lines.push({ key: "map.node.review.unmeasured" });
  return lines;
}

/** World rectangle the viewport shows at this view. The window query rides it. */
export function viewportBox(
  view: { x: number; y: number; k: number },
  width: number,
  height: number,
  pad = 60,
): { x0: number; y0: number; x1: number; y1: number } {
  return {
    x0: (0 - view.x - pad) / view.k,
    y0: (0 - view.y - pad) / view.k,
    x1: (width - view.x + pad) / view.k,
    y1: (height - view.y + pad) / view.k,
  };
}

/** Zoom to a factor around a screen point; the point stays under the cursor. */
export function zoomAround(view: { x: number; y: number; k: number }, k2: number, px: number, py: number) {
  const k = Math.min(3, Math.max(0.25, k2));
  return { x: px - (px - view.x) * (k / view.k), y: py - (py - view.y) * (k / view.k), k };
}

/** Fit all nodes into the viewport. A narrow screen enters at 0.55× — bird-flight on a phone is noise, not a design. */
export function fitView(nodes: MapNode[], width: number, height: number) {
  if (nodes.length === 0 || width <= 0 || height <= 0) return { x: 40, y: 40, k: 1 };
  const xs = nodes.map((n) => n.x);
  const ys = nodes.map((n) => n.y);
  const minX = Math.min(...xs) - 100;
  const minY = Math.min(...ys) - 100;
  const w = Math.max(...xs) + 100 - minX;
  const h = Math.max(...ys) + 100 - minY;
  const minK = width < 620 ? 0.55 : 0.25;
  const k = Math.max(minK, Math.min(1.2, Math.min(width / w, height / h)));
  // The floor says «no bird flight». When the graph still overflows at the floor,
  // centering would clip it on both ends — pin the top-left corner instead, so
  // the root is always on screen and the rest is one pan away.
  const x = w * k > width ? 20 - minX * k : (width - w * k) / 2 - minX * k;
  const y = h * k > height ? 20 - minY * k : (height - h * k) / 2 - minY * k;
  return { x, y, k };
}

/** Center one node (search and node-to-node jumps). */
export function centerOn(view: { x: number; y: number; k: number }, node: { x: number; y: number }, width: number, height: number) {
  const k = Math.max(view.k, 1);
  return { x: width / 2 - node.x * k, y: height / 2 - node.y * k, k };
}

/** Below this the words stop helping; the shape of the graph reads better. */
export const LABELS_MIN_ZOOM = 0.55;

/**
 * The color of a node: only the six freshest lessons are painted, and the
 * tone is (rank−1) mod 6 — stable for a lesson, different across any six
 * consecutive ranks. Everything older reads neutral.
 */
export function colorOf(group: number | null, lessons: LessonColor[]): number | null {
  if (group === null) return null;
  return lessons.some((l) => l.rank === group) ? ((group - 1) % 6) + 1 : null;
}
