// Viewport math without WebGL: what the camera sees, what gets drawn, what
// earns a label. Testable headless; the renderer only feeds it and draws it.

export type GraphNode = { id: string; kind: string; title: string; x: number; y: number; rating: number };
export type GraphEdge = { id: string; from_node: string; to_node: string; kind: string };

export type Camera = { x: number; y: number; zoom: number };

export type Bounds = { minX: number; minY: number; maxX: number; maxY: number };

/** Visible world rectangle for a viewport of w×h css pixels. */
export function visibleBounds(camera: Camera, width: number, height: number): Bounds {
  const halfW = width / 2 / camera.zoom;
  const halfH = height / 2 / camera.zoom;
  return { minX: camera.x - halfW, maxX: camera.x + halfW, minY: camera.y - halfH, maxY: camera.y + halfH };
}

export function inBounds(node: { x: number; y: number }, bounds: Bounds, margin = 0): boolean {
  return (
    node.x >= bounds.minX - margin &&
    node.x <= bounds.maxX + margin &&
    node.y >= bounds.minY - margin &&
    node.y <= bounds.maxY + margin
  );
}

/** Labels are the scarce resource: only the strongest visible nodes get one. */
export function labelCandidates(nodes: readonly GraphNode[], bounds: Bounds, limit = 24): GraphNode[] {
  return nodes
    .filter((node) => inBounds(node, bounds))
    .sort((a, b) => b.rating - a.rating || a.title.localeCompare(b.title))
    .slice(0, Math.max(0, limit));
}

/** Shape is the second channel for a node's kind: color alone fails in a gray
 * print and for a person who does not separate the four hues. One shape per kind,
 * the legend draws the same silhouette the renderer draws.
 */
export type AdjacencyLink = { kind: string; direction: "out" | "in"; title: string };
export type AdjacencyRow = { id: string; title: string; links: AdjacencyLink[]; more: number };

/** The same edges the canvas paints, in words: a canvas hands a screen reader
 * nothing and a keyboard no handle. Most connected first — the hub is the thing
 * worth reading about; a flat list of every node is a wall, not an alternative.
 * Both caps are tested; a growing graph must not turn the panel into a wall.
 */
export function adjacency(
  nodes: readonly { id: string; title: string }[],
  edges: readonly GraphEdge[],
  limit = 40,
  linksPerRow = 3,
): AdjacencyRow[] {
  const titles = new Map(nodes.map((n) => [n.id, n.title]));
  const byNode = new Map<string, AdjacencyLink[]>();
  for (const node of nodes) byNode.set(node.id, []);
  for (const edge of edges) {
    const from = titles.get(edge.from_node);
    const to = titles.get(edge.to_node);
    if (from !== undefined && byNode.has(edge.from_node)) {
      byNode.get(edge.from_node)?.push({ kind: edge.kind, direction: "out", title: to ?? edge.to_node });
    }
    if (to !== undefined && byNode.has(edge.to_node)) {
      byNode.get(edge.to_node)?.push({ kind: edge.kind, direction: "in", title: from ?? edge.from_node });
    }
  }
  return [...byNode.entries()]
    .map(([id, links]) => ({
      id,
      title: titles.get(id) ?? id,
      links: links.slice(0, linksPerRow),
      more: Math.max(0, links.length - linksPerRow),
    }))
    .sort((a, b) => b.links.length + b.more - (a.links.length + a.more) || a.title.localeCompare(b.title))
    .slice(0, limit);
}

export type NodeShape = "circle" | "square" | "octagon" | "crossed-octagon";

// Silhouettes from the concept: an aim is a wide-cornered landmark, a question is
// the same outline crossed — both stay distinguishable without colour or a label.
const SHAPES: Record<string, NodeShape> = { aim: "octagon", source: "square", question: "crossed-octagon" };

export function nodeShape(kind: string): NodeShape {
  return SHAPES[kind] ?? "circle";
}

/**
 * Radius in world units (concepts/c-map.html): an aim is a landmark, a concept
 * grows with the rating it earned, a source stays a small square. Size carries
 * importance, so it is not free — the numbers come from the concept, not from eye.
 */
export function nodeWorldRadius(kind: string, rating: number): number {
  if (kind === "aim") return 26;
  if (kind === "source") return 15;
  if (kind === "question") return 15 + Math.max(0, rating);
  return 12 + Math.max(0, rating) * 2.2;
}

/** A label plate costs a chip of the screen; the concept shows one under three
 * conditions: the node is selected, is a landmark (aim) or a held concept, or the
 * person has come close enough to read the map at all. */
export function showsLabel(kind: string, rating: number, selected: boolean, zoom: number): boolean {
  if (selected) return true;
  if (kind === "aim") return true;
  if (kind === "concept" && rating >= 2) return true;
  return zoom > 0.72;
}

/** A label costs a plate of text over the picture: how many fit is a function of
 * the viewport, not a wish. ~60k px² per label, bounded so a tiny window still
 * names something and a huge one does not turn into a newspaper.
 */
export function labelBudget(width: number, height: number): number {
  return Math.min(28, Math.max(6, Math.round((width * height) / 60000)));
}

/** World coordinates from a pointer position: the drag code and the renderer
 * must agree exactly, so the formula lives here once. */
export function screenToWorld(camera: Camera, width: number, height: number, px: number, py: number): { x: number; y: number } {
  return { x: (px - width / 2) / camera.zoom + camera.x, y: (py - height / 2) / camera.zoom + camera.y };
}

/** Screen-space radius must match the painter exactly, or clicks land wrong.
 * Linear in zoom on purpose: zooming in must not flatten the hierarchy. */
export function nodeRadius(kind: string, rating: number, zoom: number): number {
  return nodeWorldRadius(kind, rating) * zoom;
}

/** Pick: the nearest node whose circle covers the click point, or none. */
export function hitTest<T extends { id: string; kind: string; x: number; y: number; rating: number }>(
  nodes: readonly T[],
  point: { x: number; y: number },
  camera: Camera,
  size: { w: number; h: number },
): T | null {
  let best: T | null = null;
  let bestDist = Infinity;
  for (const node of nodes) {
    const dx = (node.x - camera.x) * camera.zoom + size.w / 2 - point.x;
    const dy = size.h / 2 - (node.y - camera.y) * camera.zoom - point.y;
    const dist = Math.hypot(dx, dy);
    if (dist <= nodeRadius(node.kind, node.rating, camera.zoom) + 4 && dist < bestDist) {
      best = node;
      bestDist = dist;
    }
  }
  return best;
}

/** Minimap mapping: the whole world fits into a small box with a margin;
 * the same scale serves both directions, so dot and viewport never drift. */
export type MiniMap = { ox: number; oy: number; scale: number };

export function fitMiniMap(world: { minX: number; maxX: number; minY: number; maxY: number }, box: { w: number; h: number }): MiniMap {
  const spanX = Math.max(1, world.maxX - world.minX);
  const spanY = Math.max(1, world.maxY - world.minY);
  const scale = 0.9 * Math.min(box.w / spanX, box.h / spanY);
  const cx = (world.minX + world.maxX) / 2;
  const cy = (world.minY + world.maxY) / 2;
  return { ox: box.w / 2 - cx * scale, oy: box.h / 2 + cy * scale, scale };
}

export const worldToMini = (x: number, y: number, m: MiniMap): { x: number; y: number } => ({
  x: x * m.scale + m.ox,
  y: -y * m.scale + m.oy,
});

export const miniToWorld = (x: number, y: number, m: MiniMap): { x: number; y: number } => ({
  x: (x - m.ox) / m.scale,
  y: -(y - m.oy) / m.scale,
});

/** Projected label candidates for placeLabels: sx/sy are css pixels on screen. */
export type LabelCandidate = { id: string; title: string; sx: number; sy: number; rating: number; r?: number };

// 13px Manrope 600 — the size the concept measures its label plates at.
const LABEL_CHAR_PX = 6.6;
const LABEL_MAX_W = 240;
const LABEL_H = 21;
const LABEL_PAD = 14;

function labelRect(c: LabelCandidate): { x: number; y: number; w: number; h: number } {
  const w = Math.min(LABEL_MAX_W, c.title.length * LABEL_CHAR_PX + LABEL_PAD);
  // The plate hangs under the node and is centered on it: a label to the side of
  // a dot reads as a second dot, and the map is read from a node downward.
  return { x: c.sx - w / 2, y: c.sy + (c.r ?? 0) + 6, w, h: LABEL_H };
}

/**
 * Greedy label placement: strongest first, a label is kept only if its pill
 * touches no kept pill. Overlapping mush at default zoom is unreadable; the
 * weaker label returns when zoom or pan separates them.
 */
export function placeLabels(candidates: readonly LabelCandidate[], width: number, height: number): LabelCandidate[] {
  const ordered = [...candidates].sort((a, b) => b.rating - a.rating || a.title.localeCompare(b.title));
  const kept: { c: LabelCandidate; r: { x: number; y: number; w: number; h: number } }[] = [];
  for (const c of ordered) {
    const r = labelRect(c);
    if (r.x > width || r.x + r.w < 0 || r.y < 0 || r.y + r.h > height) continue;
    const hits = kept.some((k) => r.x < k.r.x + k.r.w + 4 && r.x + r.w + 4 > k.r.x && r.y < k.r.y + k.r.h + 2 && r.y + r.h + 2 > k.r.y);
    if (!hits) kept.push({ c, r });
  }
  return kept.map((k) => k.c);
}

/** Which nodes move together when a person drags one: the connected chunk
 * around it. A chunk that is the whole graph is not a chunk — when the graph
 * is one hairball, dragging moves the one node under the pointer, not the
 * world. */
export function chunkIds(
  rootId: string,
  edges: readonly { from_node: string; to_node: string }[],
  nodeCount: number,
): string[] {
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    (adjacency.get(edge.from_node) ?? adjacency.set(edge.from_node, []).get(edge.from_node)!).push(edge.to_node);
    (adjacency.get(edge.to_node) ?? adjacency.set(edge.to_node, []).get(edge.to_node)!).push(edge.from_node);
  }
  const seen = new Set<string>([rootId]);
  const queue = [rootId];
  while (queue.length > 0) {
    for (const next of adjacency.get(queue.shift()!) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  if (seen.size >= nodeCount && nodeCount > 12) return [rootId];
  return [...seen];
}
