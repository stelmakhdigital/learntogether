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
