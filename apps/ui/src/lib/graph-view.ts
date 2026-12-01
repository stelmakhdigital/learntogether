// Viewport math without WebGL: what the camera sees, what gets drawn, what
// earns a label. Testable headless; the renderer only feeds it and draws it.

export type GraphNode = { id: string; title: string; x: number; y: number; rating: number };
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

/** World coordinates from a pointer position: the drag code and the renderer
 * must agree exactly, so the formula lives here once. */
export function screenToWorld(camera: Camera, width: number, height: number, px: number, py: number): { x: number; y: number } {
  return { x: (px - width / 2) / camera.zoom + camera.x, y: (py - height / 2) / camera.zoom + camera.y };
}

/** Screen-space radius must match the painter exactly, or clicks land wrong. */
export function nodeRadius(rating: number, zoom: number): number {
  return (5 + rating) * Math.min(Math.max(zoom, 0.5), 2);
}

/** Pick: the nearest node whose circle covers the click point, or none. */
export function hitTest<T extends { id: string; x: number; y: number; rating: number }>(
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
    if (dist <= nodeRadius(node.rating, camera.zoom) + 4 && dist < bestDist) {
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
