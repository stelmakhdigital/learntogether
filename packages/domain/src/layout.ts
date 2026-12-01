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

/**
 * A calm force layout: repulsion between all pairs, springs along edges, a mild
 * pull to the origin so nothing drifts off. Iterations are fixed, so a bigger
 * graph costs time once and buys the client a static picture.
 */
export function computeLayout(
  nodes: readonly LayoutNode[],
  edges: readonly LayoutEdge[],
  opts: { iterations?: number; spread?: number; seedText?: string } = {},
): Point[] {
  const iterations = opts.iterations ?? 220;
  const spread = opts.spread ?? 480;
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

  const restLength = spread / Math.sqrt(Math.max(nodes.length, 2));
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
        const force = (restLength * restLength) / dist2;
        xs[i]! -= dx * force * 0.05 * temperature;
        ys[i]! -= dy * force * 0.05 * temperature;
        xs[j]! += dx * force * 0.05 * temperature;
        ys[j]! += dy * force * 0.05 * temperature;
      }
    }
    for (const [a, b] of links) {
      const dx = xs[b]! - xs[a]!;
      const dy = ys[b]! - ys[a]!;
      const dist = Math.sqrt(dx * dx + dy * dy) || 1;
      const pull = ((dist - restLength) / dist) * 0.08 * temperature;
      xs[a]! += dx * pull;
      ys[a]! += dy * pull;
      xs[b]! -= dx * pull;
      ys[b]! -= dy * pull;
    }
    for (let i = 0; i < nodes.length; i += 1) {
      xs[i]! *= 1 - 0.002;
      ys[i]! *= 1 - 0.002;
    }
  }
  return nodes.map((node, i) => ({ id: node.id, x: Math.round(xs[i]! * 100) / 100, y: Math.round(ys[i]! * 100) / 100 }));
}
