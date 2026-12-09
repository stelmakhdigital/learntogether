// Deterministic layout: same graph in, same picture out. The server computes
// positions once; the client renders them and may drag a node (pinned), but
// never runs its own simulation as the source of truth.

export type LayoutNode = { id: string };
export type LayoutEdge = { from: string; to: string };

export type Point = { id: string; x: number; y: number };

function hashSeed(state0: number, text: string): number {
  let state = state0 >>> 0;
  for (const ch of text) {
    state ^= ch.charCodeAt(0);
    state = Math.imul(state, 16777619) >>> 0;
  }
  return state;
}

function nextRandom(state: number): [number, number] {
  // xorshift32 — small, reproducible, boring on purpose
  let x = state >>> 0;
  x ^= x << 13;
  x >>>= 0;
  x ^= x >>> 17;
  x ^= x << 5;
  x >>>= 0;
  return [x / 0xffffffff, x];
}

/** Every dial the graph-tuning panel owns. Names read as the panel reads them:
 * repulsion is negative (it pushes), attraction is a spring coefficient,
 * friction is how fast a settling step dies out. */
export type LayoutParams = {
  repulsion?: number;
  attraction?: number;
  edgeLength?: number;
  centerPull?: number;
  clusterPull?: number;
  friction?: number;
};

export const LAYOUT_DEFAULTS = {
  repulsion: -224,
  attraction: 0.87,
  edgeLength: 40,
  centerPull: 0.12,
  clusterPull: 0.15,
  friction: 0.4,
} as const;

/** Bounds the panel (and the server) enforce: no free-for-all numbers. */
export const LAYOUT_LIMITS = {
  repulsion: [-900, -20],
  attraction: [0, 2],
  edgeLength: [10, 240],
  centerPull: [0, 1],
  clusterPull: [0, 1],
  friction: [0, 0.95],
} as const;

export function clampParams(raw: Partial<LayoutParams>): Required<LayoutParams> {
  const out = { ...LAYOUT_DEFAULTS };
  for (const key of Object.keys(LAYOUT_DEFAULTS) as (keyof LayoutParams)[]) {
    const value = raw[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      const [lo, hi] = LAYOUT_LIMITS[key];
      out[key] = Math.min(hi, Math.max(lo, value)) as never;
    }
  }
  return out;
}

/**
 * A calm force layout: repulsion between all pairs, springs along edges, a mild
 * pull to the origin so nothing drifts off, and a pull that keeps nodes born in
 * the same lesson together (clusters). Iterations are fixed, so a bigger graph
 * costs time once and buys the client a static picture.
 */
export function computeLayout(
  nodes: readonly (LayoutNode & { cluster?: string | null })[],
  edges: readonly LayoutEdge[],
  opts: { iterations?: number; spread?: number; seedText?: string } & LayoutParams = {},
): Point[] {
  const iterations = opts.iterations ?? 220;
  const spread = opts.spread ?? 480;
  const params = clampParams(opts);
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  if (nodes.length === 0) return [];

  const xs = new Float64Array(nodes.length);
  const ys = new Float64Array(nodes.length);
  let state = hashSeed(2166136261, opts.seedText ?? "lth-layout");
  for (let i = 0; i < nodes.length; i += 1) {
    let r: number;
    [r, state] = nextRandom(state);
    const angle = r * Math.PI * 2;
    let r2: number;
    [r2, state] = nextRandom(state);
    xs[i] = Math.cos(angle) * spread * Math.sqrt(r2);
    ys[i] = Math.sin(angle) * spread * Math.sqrt(r2);
  }

  const links = edges
    .map((edge) => [index.get(edge.from), index.get(edge.to)] as const)
    .filter((pair): pair is [number, number] => pair[0] !== undefined && pair[1] !== undefined);

  // clusters: nodes born in one lesson orbit one centroid. The centroid moves
  // with the cluster, so a pulled cluster drags its own gravity with it.
  const clusters = new Map<string, number[]>();
  nodes.forEach((node, i) => {
    if (node.cluster == null) return;
    const list = clusters.get(node.cluster) ?? [];
    list.push(i);
    clusters.set(node.cluster, list);
  });
  const clusterKeys = [...clusters.keys()];

  const restLength = params.edgeLength + spread / Math.sqrt(Math.max(nodes.length, 2));
  const repulsion = -params.repulsion; // the panel says -224; here it is a magnitude
  // friction is the speed at which a settling step dies out: 0 glides, 0.95 stops
  const settle = 1 - 0.002 * (1 + params.friction * 5);
  for (let step = 0; step < iterations; step += 1) {
    const temperature = 1 - step / iterations;
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) {
        let dx = xs[j]! - xs[i]!;
        let dy = ys[j]! - ys[i]!;
        let dist2 = dx * dx + dy * dy;
        if (dist2 < 0.01) {
          dx = 0.1;
          dy = 0.1;
          dist2 = 0.02;
        }
        const force = (repulsion / 224) * (restLength * restLength) / dist2 * 0.05;
        xs[i]! -= dx * force * temperature;
        ys[i]! -= dy * force * temperature;
        xs[j]! += dx * force * temperature;
        ys[j]! += dy * force * temperature;
      }
    }
    for (const [a, b] of links) {
      const dx = xs[b]! - xs[a]!;
      const dy = ys[b]! - ys[a]!;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const pull = ((dist - restLength) / dist) * 0.08 * (params.attraction / 0.87) * temperature;
      xs[a]! += dx * pull;
      ys[a]! += dy * pull;
      xs[b]! -= dx * pull;
      ys[b]! -= dy * pull;
    }
    // center pull: the whole graph keeps a home instead of drifting off-screen
    const gravity = 0.002 * (params.centerPull / 0.12);
    for (let i = 0; i < nodes.length; i += 1) {
      xs[i]! *= 1 - gravity;
      ys[i]! *= 1 - gravity;
    }
    // cluster pull: toward the cluster's own centroid, gently
    if (params.clusterPull > 0) {
      for (const key of clusterKeys) {
        const list = clusters.get(key)!;
        if (list.length < 2) continue;
        let cx = 0;
        let cy = 0;
        for (const i of list) {
          cx += xs[i]!;
          cy += ys[i]!;
        }
        cx /= list.length;
        cy /= list.length;
        const tug = 0.01 * (params.clusterPull / 0.15) * temperature;
        for (const i of list) {
          xs[i]! += (cx - xs[i]!) * tug;
          ys[i]! += (cy - ys[i]!) * tug;
        }
      }
    }
    for (let i = 0; i < nodes.length; i += 1) {
      xs[i]! *= settle;
      ys[i]! *= settle;
    }
  }
  return nodes.map((node, i) => ({ id: node.id, x: Math.round(xs[i]! * 100) / 100, y: Math.round(ys[i]! * 100) / 100 }));
}
