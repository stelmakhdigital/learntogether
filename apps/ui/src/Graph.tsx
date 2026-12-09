import { useEffect, useMemo, useRef, useState } from "react";
import { api, type GraphData, type NodeScreen } from "./api.ts";
import { Icon } from "./Icon.tsx";
import {
  adjacency,
  fitMiniMap,
  chunkIds,
  hitTest,
  labelBudget,
  labelCandidates,
  nodeRadius,
  nodeShape,
  showsLabel,
  miniToWorld,
  placeLabels,
  visibleBounds,
  type NodeShape,
  worldToMini,
  type Camera,
} from "./lib/graph-view.ts";
import { translate } from "./i18n.ts";
import type { Lang } from "./i18n.ts";

type Props = {
  lang: Lang;
  theme: string;
  /** «Focus this node» from the capsule — a nonce, so the same node twice still
   * walks the camera back to it. */
  focusOn?: { id: string; nonce: number };
};

/**
 * Silhouettes of the concept: an aim is a wide-cornered landmark, a question is
 * the same outline crossed. Both stay readable without colour and without a label.
 */
function traceShape(ctx: CanvasRenderingContext2D, shape: NodeShape, x: number, y: number, r: number): void {
  ctx.beginPath();
  if (shape === "square") {
    ctx.rect(x - r, y - r, r * 2, r * 2);
    return;
  }
  if (shape === "circle") {
    ctx.arc(x, y, r, 0, Math.PI * 2);
    return;
  }
  // Corner pull: an aim is cut wider (a landmark reads as a solid stone), a
  // question keeps almost straight sides so the cross inside stays legible.
  const k = shape === "crossed-octagon" ? 0.87 : 0.62;
  ctx.moveTo(x, y - r);
  ctx.lineTo(x + r * k, y - r * k);
  ctx.lineTo(x + r, y);
  ctx.lineTo(x + r * k, y + r * k);
  ctx.lineTo(x, y + r);
  ctx.lineTo(x - r * k, y + r * k);
  ctx.lineTo(x - r, y);
  ctx.lineTo(x - r * k, y - r * k);
  ctx.closePath();
  if (shape === "crossed-octagon") {
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
    ctx.closePath();
  }
}

// The dock covers the right edge, so a searched node is centred a little to the
// left of it — otherwise the answer lands behind the panel that explains it.
const DOCK_NUDGE = 200;
// The text alternative to the map is a list, and a list without a ceiling is a
// wall: rows and links per row are budgeted, and the budget is locked by tests.
const ADJACENCY_ROWS = 40;

function cssVar(el: Element | null, name: string): string {
  return getComputedStyle(el ?? document.documentElement).getPropertyValue(name).trim() || "#888";
}

/**
 * Knowledge graph renderer: server positions, client camera. Canvas 2D for the
 * picture, DOM for labels — one coordinate system for both, so a node and its
 * label cannot disagree. WebGL is a wave 3 perf spike, not a v0 requirement.
 */
/** The screen names the date in the way a person reads it — DD.MM.YYYY HH:mm
 * in their own timezone — not the ISO stamp of the machine that wrote it. */
export function dueWhen(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Knobs of the picture (a device taste, kept in this browser) plus the
 * spacing of the world (a fact about the graph, applied only on request). */
type GraphView = {
  scale: number;
  edgeAlpha: number;
  glow: boolean;
  labelSize: number;
  labelEarly: boolean;
  spread: number;
};

const VIEW_DEFAULT: GraphView = { scale: 1, edgeAlpha: 0.85, glow: true, labelSize: 12, labelEarly: false, spread: 480 };

function readView(): GraphView {
  try {
    const raw = localStorage.getItem("lth.graphview");
    return raw === null ? VIEW_DEFAULT : { ...VIEW_DEFAULT, ...(JSON.parse(raw) as Partial<GraphView>) };
  } catch {
    return VIEW_DEFAULT;
  }
}

export function Graph({ lang, theme, focusOn }: Props): React.ReactElement {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const [data, setData] = useState<GraphData | null>(null);
  const [error, setError] = useState(false);
  const [camera, setCamera] = useState<Camera>({ x: 0, y: 0, zoom: 1 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const drag = useRef<{ px: number; py: number } | null>(null);
  const nodeDrag = useRef<{ ids: string[]; px: number; py: number; moved: boolean } | null>(null);
  const press = useRef<{ px: number; py: number } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const mini = useRef<HTMLCanvasElement | null>(null);
  // Knobs of the picture and the spacing of the world. The knobs are a device
  // taste — they live in this browser, not in the database; the spacing is a
  // fact about the graph and only «apply» writes it down.
  const [view, setView] = useState<GraphView>(readView);
  const [tuning, setTuning] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [preview, setPreview] = useState<Map<string, { x: number; y: number }> | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const previewTimer = useRef(0);
  useEffect(() => {
    localStorage.setItem("lth.graphview", JSON.stringify(view));
  }, [view]);
  // Fit owns the camera until the user touches it; resizes after that are the
  // user's business.
  const userMoved = useRef(false);

  useEffect(() => {
    api.graph().then(setData).catch(() => setError(true));
  }, [reloadTick]);

  // the sliders ask the server to rebuild the picture at another spacing;
  // only the Apply button lets that answer overwrite the stored world
  const askSpread = (spread: number, apply: boolean): void => {
    window.clearTimeout(previewTimer.current);
    setView((v) => ({ ...v, spread }));
    previewTimer.current = window.setTimeout(() => {
      void api
        .relayout(spread, apply)
        .then((r) => {
          if (apply) {
            setPreview(null);
            setReloadTick((n) => n + 1);
          } else {
            setPreview(new Map(r.positions.map((p) => [p.id, { x: p.x, y: p.y }])));
          }
        })
        .catch(() => undefined);
    }, apply ? 0 : 180);
  };

  const rendered = useMemo<GraphData | null>(() => {
    if (data === null) return null;
    if (preview === null) return data;
    return {
      ...data,
      nodes: data.nodes.map((node) => {
        const p = preview.get(node.id);
        return p === undefined ? node : { ...node, x: p.x, y: p.y };
      }),
    };
  }, [data, preview]);

  // The first picture should show the graph, not the empty origin: center on
  // the centroid and zoom so that the whole cloud fits with a margin. Refits
  // on data/size changes until the user pans or zooms.
  useEffect(() => {
    if (userMoved.current) return;
    if (data === null || data.nodes.length === 0 || size.w === 0 || size.h === 0) return;
    const cx = data.nodes.reduce((sum, node) => sum + node.x, 0) / data.nodes.length;
    const cy = data.nodes.reduce((sum, node) => sum + node.y, 0) / data.nodes.length;
    const spreadX = Math.max(...data.nodes.map((n) => n.x)) - Math.min(...data.nodes.map((n) => n.x)) + 160;
    const spreadY = Math.max(...data.nodes.map((n) => n.y)) - Math.min(...data.nodes.map((n) => n.y)) + 160;
    const zoom = Math.min(4, Math.max(0.1, 0.9 * Math.min(size.w / spreadX, size.h / spreadY)));
    setCamera({ x: cx, y: cy, zoom });
  }, [data, size]);

  // The backing store follows layout; labels read the same css size.
  useEffect(() => {
    const el = canvas.current;
    if (el === null) return;
    const apply = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = el.clientWidth;
      const h = el.clientHeight;
      el.width = Math.max(1, Math.round(w * dpr));
      el.height = Math.max(1, Math.round(h * dpr));
      // Always a fresh object: an element resize clears the backing store, and
      // the paint effect keyed on this state must run again afterwards.
      setSize({ w, h });
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const labels = useMemo(() => {
    if (rendered === null || size.w === 0) return [];
    // A plate is a chip of the screen, so it is spent on what a person can read:
    // the selected node, landmarks and held concepts, or anything once the camera
    // has come close enough to walk the map.
    const candidates = labelCandidates(rendered.nodes, visibleBounds(camera, size.w, size.h), labelBudget(size.w, size.h))
      .filter((node) => showsLabel(node.kind, node.rating, node.id === selected, view.labelEarly ? 99 : camera.zoom))
      .map((node) => {
        const r = nodeRadius(node.kind, node.rating, camera.zoom) * view.scale;
        return {
          id: node.id,
          title: node.title,
          rating: node.rating,
          r,
          sx: (node.x - camera.x) * camera.zoom + size.w / 2,
          sy: size.h / 2 - (node.y - camera.y) * camera.zoom + r,
        };
      });
    // Overlap is resolved where it happens — in screen space.
    return placeLabels(candidates, size.w, size.h);
  }, [rendered, camera, size, selected, view.scale, view.labelEarly]);

  // One paint pass draws the whole picture in css pixels; the label layer uses
  // the identical transform, so the two layers always agree.
  useEffect(() => {
    const el = canvas.current;
    if (el === null || rendered === null || size.w === 0) return;
    const ctx = el.getContext("2d");
    if (ctx === null) return;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = cssVar(el, "--map-bg");
    ctx.fillRect(0, 0, size.w, size.h);

    // Dot grid: the map is a place, not a void. The dots stop when they would
    // stand closer than 14px apart — at that density they are noise, not scale.
    const grid = 96 * camera.zoom;
    if (grid > 14) {
      ctx.fillStyle = cssVar(el, "--map-grid");
      const phase = (value: number): number => ((value % grid) + grid) % grid;
      for (let gx = phase(-camera.x * camera.zoom + size.w / 2); gx < size.w; gx += grid) {
        for (let gy = phase(-camera.y * camera.zoom + size.h / 2); gy < size.h; gy += grid) {
          ctx.fillRect(gx - 1, gy - 1, 2, 2);
        }
      }
    }

    const sx = (x: number) => (x - camera.x) * camera.zoom + size.w / 2;
    // World y grows up (layouts, math); screen y grows down.
    const sy = (y: number) => size.h / 2 - (y - camera.y) * camera.zoom;

    const byId = new Map(rendered.nodes.map((node) => [node.id, node]));
    // Edges bow sideways so two parallel edges between nearby nodes stay tellable
    // apart, and each kind carries its own dash: an open conflict is the one line
    // the learner is meant to notice and settle (M-22), a settled one never
    // reaches this list at all.
    const edgeStyle: Record<string, { color: string; dash: number[] }> = {
      supports: { color: cssVar(el, "--graph-edge"), dash: [] },
      requires: { color: cssVar(el, "--graph-edge"), dash: [1, 3] },
      contradicts: { color: cssVar(el, "--graph-conflict"), dash: [6, 5] },
      relates: { color: cssVar(el, "--graph-relates"), dash: [2, 4] },
    };
    ctx.lineWidth = 1.6;
    ctx.globalAlpha = view.edgeAlpha;
    for (const edge of rendered.edges) {
      const a = byId.get(edge.from_node);
      const b = byId.get(edge.to_node);
      if (a === undefined || b === undefined) continue;
      const px = sx(a.x);
      const py = sy(a.y);
      const qx = sx(b.x);
      const qy = sy(b.y);
      const style = edgeStyle[edge.kind] ?? edgeStyle["relates"]!;
      const bowX = (px + qx) / 2 + (qy - py) * 0.09;
      const bowY = (py + qy) / 2 - (qx - px) * 0.09;
      ctx.strokeStyle = style.color;
      ctx.setLineDash(style.dash);
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.quadraticCurveTo(bowX, bowY, qx, qy);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    // Color carries meaning: kind is a fact about the node, an id hash is noise.
    const colors: Record<string, string> = {
      concept: cssVar(el, "--graph-node"),
      aim: cssVar(el, "--graph-aim"),
      source: cssVar(el, "--graph-source"),
      question: cssVar(el, "--graph-question"),
    };
    const outline = cssVar(el, "--map-outline");
    const ring = cssVar(el, "--map-ring");
    for (const node of rendered.nodes) {
      const cx = sx(node.x);
      const cy = sy(node.y);
      if (cx < -60 || cx > size.w + 60 || cy < -60 || cy > size.h + 60) continue;
      // Size is world-space: an aim is a landmark at any zoom, a concept grows
      // with the rating it earned. Zooming in must not shrink the hierarchy.
      const r = nodeRadius(node.kind, node.rating, camera.zoom) * view.scale;
      const shape = nodeShape(node.kind);
      if (node.id === selected) {
        ctx.strokeStyle = ring;
        ctx.lineWidth = 3.5;
        traceShape(ctx, shape, cx, cy, r + 6);
        ctx.stroke();
      }
      traceShape(ctx, shape, cx, cy, r);
      const paint = colors[node.kind] ?? colors["concept"]!;
      // the constellation glow: a lamp, not a sticker — off for flat looks
      if (view.glow) {
        ctx.shadowBlur = Math.min(22, 4 + r * 1.6);
        ctx.shadowColor = paint;
      }
      ctx.fillStyle = paint;
      ctx.fill();
      ctx.shadowBlur = 0;
      // Every node is outlined against the map: paper-coloured concepts would
      // otherwise disappear on a light theme's canvas.
      ctx.strokeStyle = outline;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }, [rendered, camera, size, theme, selected, view]);

  // Minimap: the whole graph in a corner box, the viewport as a rectangle.
  // A click there moves the camera — jumping around a big graph stays cheap.
  const map = useMemo(() => {
    if (data === null || data.nodes.length === 0) return null;
    const xs = data.nodes.map((n) => n.x);
    const ys = data.nodes.map((n) => n.y);
    return fitMiniMap({ minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) }, { w: 160, h: 120 });
  }, [data]);

  useEffect(() => {
    const el = mini.current;
    if (el === null || data === null || map === null) return;
    const ctx = el.getContext("2d");
    if (ctx === null) return;
    const dpr = window.devicePixelRatio || 1;
    el.width = 160 * dpr;
    el.height = 120 * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, 160, 120);
    ctx.fillStyle = cssVar(el, "--graph-node");
    for (const node of data.nodes) {
      const p = worldToMini(node.x, node.y, map);
      ctx.fillRect(p.x - 0.5, p.y - 0.5, 1.5, 1.5);
    }
    ctx.strokeStyle = cssVar(el, "--accent");
    ctx.strokeRect(
      worldToMini(camera.x - size.w / 2 / camera.zoom, camera.y + size.h / 2 / camera.zoom, map).x,
      worldToMini(camera.x - size.w / 2 / camera.zoom, camera.y + size.h / 2 / camera.zoom, map).y,
      (size.w / camera.zoom) * map.scale,
      (size.h / camera.zoom) * map.scale,
    );
  }, [data, camera, size, map, theme]);

  // The search field lives in the capsule over the map, not in this component:
  // the map is the whole screen, and one pill cannot belong to two owners. It
  // arrives here as «focus this node» and the camera walks there, nudged left so
  // the node does not hide behind the dock.
  useEffect(() => {
    if (focusOn === undefined || data === null) return;
    const node = data.nodes.find((n) => n.id === focusOn.id);
    if (node === undefined) return;
    userMoved.current = true;
    setCamera((c) => ({ ...c, x: node.x + DOCK_NUDGE / c.zoom, y: node.y }));
    setSelected(node.id);
  }, [focusOn, data]);

  return (
    <div className="graph-wrap view-in">
      <canvas
        ref={canvas}
        className="graph-canvas"
        onWheel={(event) => {
          event.preventDefault();
          userMoved.current = true;
          const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
          setCamera((c) => ({ ...c, zoom: Math.min(8, Math.max(0.1, c.zoom * factor)) }));
        }}
        onPointerDown={(event) => {
          userMoved.current = true;
          const rect = event.currentTarget.getBoundingClientRect();
          const hit =
            data === null
              ? null
              : hitTest(rendered?.nodes ?? [], { x: event.clientX - rect.left, y: event.clientY - rect.top }, camera, size);
          if (hit !== null && data !== null) {
            // Pressing a node grabs its chunk, not the camera.
            nodeDrag.current = {
              ids: chunkIds(hit.id, data.edges, data.nodes.length),
              px: event.clientX,
              py: event.clientY,
              moved: false,
            };
            return;
          }
          drag.current = { px: event.clientX, py: event.clientY };
          press.current = { px: event.clientX, py: event.clientY };
        }}
        onPointerMove={(event) => {
          if (nodeDrag.current !== null && data !== null) {
            const dx = (event.clientX - nodeDrag.current.px) / camera.zoom;
            const dy = (event.clientY - nodeDrag.current.py) / camera.zoom;
            if (Math.hypot(event.clientX - nodeDrag.current.px, event.clientY - nodeDrag.current.py) >= 4) {
              nodeDrag.current.moved = true;
            }
            nodeDrag.current.px = event.clientX;
            nodeDrag.current.py = event.clientY;
            if (!nodeDrag.current.moved) return;
            const ids = new Set(nodeDrag.current.ids);
            setData({
              ...data,
              nodes: data.nodes.map((n) => (ids.has(n.id) ? { ...n, x: n.x - dx, y: n.y + dy } : n)),
            });
            return;
          }
          if (drag.current === null) {
            // a still cursor asks what it is over: the card answers in one line,
            // the full dock opens on click — hover reads the picture already here
            const rect = (event.currentTarget as Element).getBoundingClientRect();
            const hit = hitTest(rendered?.nodes ?? [], { x: event.clientX - rect.left, y: event.clientY - rect.top }, camera, size);
            setHover(hit?.id ?? null);
            return;
          }
          const dx = (event.clientX - drag.current.px) / camera.zoom;
          const dy = (event.clientY - drag.current.py) / camera.zoom;
          drag.current = { px: event.clientX, py: event.clientY };
          setCamera((c) => ({ ...c, x: c.x - dx, y: c.y + dy }));
        }}
        onPointerUp={(event) => {
          if (nodeDrag.current !== null) {
            const grab = nodeDrag.current;
            nodeDrag.current = null;
            if (grab.moved && data !== null) {
              const ids = new Set(grab.ids);
              void api
                .graphPositions(data.nodes.filter((n) => ids.has(n.id)).map((n) => ({ id: n.id, x: n.x, y: n.y })))
                .catch(() => undefined);
            } else {
              setSelected(grab.ids[0] ?? null);
            }
            return;
          }
          // A press that barely moved is a pick, not a pan.
          if (press.current !== null && data !== null) {
            const rect = event.currentTarget.getBoundingClientRect();
            const moved = Math.hypot(event.clientX - press.current.px, event.clientY - press.current.py);
            if (moved < 4) {
              const hit = hitTest(rendered?.nodes ?? [], { x: event.clientX - rect.left, y: event.clientY - rect.top }, camera, size);
              setSelected(hit?.id ?? null);
            }
          }
          press.current = null;
          drag.current = null;
        }}
        onPointerLeave={() => setHover(null)}
      />
      {error && <p className="state state-error">{translate(lang, "graph.error")}</p>}
      {!error && data !== null && data.nodes.length === 0 && (
        <p className="state">{translate(lang, "graph.empty")}</p>
      )}
      {data !== null && data.nodes.length > 0 && (
        <canvas
          ref={mini}
          className="graph-minimap"
          width={160}
          height={120}
          onPointerDown={(event) => {
            if (map === null) return;
            const rect = event.currentTarget.getBoundingClientRect();
            const world = miniToWorld(event.clientX - rect.left, event.clientY - rect.top, map);
            userMoved.current = true;
            setCamera((c) => ({ ...c, x: world.x, y: world.y }));
          }}
        />
      )}
      {/* The map is a canvas: everything a person could read off it has to exist
          as text somewhere too. The legend and the list of links live in one
          quiet pill at the bottom-left instead of a strip of chrome. */}
      <details className="map-notes">
        <summary>{translate(lang, "graph.notes")}</summary>
        <div className="graph-legend">
          <span className="chip" data-shape="circle" style={{ ["--chip-color"]: "var(--graph-node)" } as React.CSSProperties}>{translate(lang, "node.kind.concept")}</span>
          <span className="chip" data-shape="octagon" style={{ ["--chip-color"]: "var(--graph-aim)" } as React.CSSProperties}>{translate(lang, "node.kind.aim")}</span>
          <span className="chip" data-shape="square" style={{ ["--chip-color"]: "var(--graph-source)" } as React.CSSProperties}>{translate(lang, "node.kind.source")}</span>
          <span className="chip" data-shape="crossed-octagon" style={{ ["--chip-color"]: "var(--graph-question)" } as React.CSSProperties}>{translate(lang, "node.kind.question")}</span>
        </div>
        {data !== null && (
          <details className="graph-list">
            <summary>{translate(lang, "graph.list.toggle")}</summary>
            <ul>
              {adjacency(data.nodes, data.edges).slice(0, ADJACENCY_ROWS).map((row) => (
                <li key={row.id}>
                  <button className="graph-list-title" onClick={() => setSelected(row.id)}>
                    {row.title}
                  </button>
                  {row.links.length === 0 ? (
                    <span className="graph-list-links muted"> {translate(lang, "graph.node.lonely")}</span>
                  ) : (
                    <span className="graph-list-links">
                      {row.links.map((link, index) => (
                        <span key={`${link.kind}-${link.direction}-${index}`}>
                          {translate(lang, `link.${link.kind}.${link.direction}`)} {link.title}
                          {" · "}
                        </span>
                      ))}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </details>
        )}
        <p className="map-hint">{translate(lang, "graph.hint")}</p>
      </details>
      {hover !== null &&
        hover !== selected &&
        rendered !== null &&
        (() => {
          const node = rendered.nodes.find((n) => n.id === hover);
          if (node === undefined) return null;
          const x = (node.x - camera.x) * camera.zoom + size.w / 2;
          const y = size.h / 2 - (node.y - camera.y) * camera.zoom;
          return (
            <div className="graph-hover" aria-hidden="true" style={{ left: x, top: y }}>
              <strong>{node.title}</strong>
              {node.summary !== "" && <span>{node.summary}</span>}
            </div>
          );
        })()}
      {selected !== null && <NodePanel id={selected} t={(k, vars) => translate(lang, k, vars)} onClose={() => setSelected(null)} />}
      <button className="icon-btn graph-gear" aria-expanded={tuning} aria-label={translate(lang, "graph.tune")} onClick={() => setTuning((v) => !v)}>
        <Icon name="gear" />
      </button>
      {tuning && (
        <div className="graph-tune" role="group" aria-label={translate(lang, "graph.tune")}>
          <label>
            {translate(lang, "graph.tune.scale")} {view.scale.toFixed(2)}
            <input type="range" min="0.5" max="2" step="0.05" value={view.scale} onChange={(e) => setView((v) => ({ ...v, scale: Number(e.target.value) }))} />
          </label>
          <label>
            {translate(lang, "graph.tune.alpha")} {Math.round(view.edgeAlpha * 100)}%
            <input type="range" min="0" max="1" step="0.05" value={view.edgeAlpha} onChange={(e) => setView((v) => ({ ...v, edgeAlpha: Number(e.target.value) }))} />
          </label>
          <label>
            {translate(lang, "graph.tune.labels")} {view.labelSize}px
            <input type="range" min="9" max="16" step="1" value={view.labelSize} onChange={(e) => setView((v) => ({ ...v, labelSize: Number(e.target.value) }))} />
          </label>
          <label className="graph-tune-check">
            <input type="checkbox" checked={view.glow} onChange={(e) => setView((v) => ({ ...v, glow: e.target.checked }))} />
            {translate(lang, "graph.tune.glow")}
          </label>
          <label className="graph-tune-check">
            <input type="checkbox" checked={view.labelEarly} onChange={(e) => setView((v) => ({ ...v, labelEarly: e.target.checked }))} />
            {translate(lang, "graph.tune.early")}
          </label>
          <label>
            {translate(lang, "graph.tune.spread")} {view.spread}
            <input type="range" min="160" max="1600" step="20" value={view.spread} onChange={(e) => askSpread(Number(e.target.value), false)} />
          </label>
          <p className="graph-tune-note">{translate(lang, "graph.tune.spread.note")}</p>
          <div className="graph-tune-actions">
            <button className="btn-primary btn-sm" onClick={() => askSpread(view.spread, true)}>
              {translate(lang, "graph.tune.apply")}
            </button>
            <button
              className="btn-ghost btn-sm"
              onClick={() => {
                setView(VIEW_DEFAULT);
                setPreview(null);
              }}
            >
              {translate(lang, "graph.tune.reset")}
            </button>
          </div>
        </div>
      )}
      <div className="graph-labels" aria-hidden="true" style={{ fontSize: view.labelSize }}>
        {labels.map((node) => (
          <span
            key={node.id}
            style={{
              left: node.sx,
              top: node.sy,
            }}
          >
            {node.title}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Clicking a node answers «what holds it, what questions it» from the edge
 * table — the panel fetches neighbors, it never waits for the whole graph. */
function NodePanel(props: { id: string; t: (key: string, vars?: Record<string, string>) => string; onClose: () => void }): React.ReactElement {
  const [screen, setScreen] = useState<NodeScreen | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    setScreen(null);
    setFailed(false);
    api.node(props.id).then((s) => alive && setScreen(s)).catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [props.id]);
  return (
    <aside className="node-panel" aria-label={props.t("graph.node.panel")}>
      {/* Read top-down like the concept: what kind of thing this is, its name,
          how well it is held, then what it says. */}
      {screen !== null && (
        <span className="node-kind">{props.t(`node.kind.${screen.node.kind}`)}</span>
      )}
      <div className="node-panel-head">
        <strong>{screen?.node.title ?? props.t("state.loading")}</strong>
        <button onClick={props.onClose} aria-label={props.t("graph.node.close")}>
          <Icon name="close" />
        </button>
      </div>
      {failed && <p className="state state-error">{props.t("graph.error")}</p>}
      {screen !== null && (
        <>
          <p className="node-meta">
            <span>
              {props.t("graph.node.rating")} {screen.node.rating}/5
            </span>
            {screen.node.due_at !== null && <span aria-hidden="true">·</span>}
            {screen.node.due_at !== null && (
              <span>
                {props.t("graph.node.due")} {dueWhen(screen.node.due_at)}
              </span>
            )}
          </p>
          {screen.node.summary !== "" && <p className="node-summary">{screen.node.summary}</p>}
          {/* Confidence against reality — the number the learner argued with. */}
          {screen.calibration !== null ? (
            <p className="node-calibration">
              {props.t("graph.node.calibration", {
                conf: screen.calibration.meanConfidence.toFixed(1),
                hits: `${Math.round(screen.calibration.accuracy * screen.calibration.n)}/${screen.calibration.n}`,
                brier: screen.calibration.brier.toFixed(2),
              })}
            </p>
          ) : (
            <p className="node-calibration muted">{props.t("graph.node.calibration.none")}</p>
          )}
          {/* An open conflict is named with its reason and its other side: the dock
              is where a person decides whether the accusation holds. */}
          {screen.contradictions.length > 0 && (
            <ul className="node-conflicts">
              {screen.contradictions.map((conflict) => (
                <li key={conflict.other_id}>
                  <strong>{props.t("graph.node.conflict")}</strong> {conflict.other_title}
                  <span className="conflict-why"> — {conflict.note}</span>
                </li>
              ))}
            </ul>
          )}
          {/* Coverage is a claim about material; the fragments themselves ride
              along, so a person can check it instead of trusting the count. */}
          {screen.fragments.length > 0 && (
            <details className="node-fragments">
              <summary>
                {props.t("graph.node.fragments", { count: String(screen.fragments.length) })}
              </summary>
              <ul>
                {screen.fragments.slice(0, 8).map((fragment) => (
                  <li key={fragment.id}>
                    <span className="node-fragment-id">{fragment.id}</span>
                    <span>{fragment.heading !== "" ? fragment.heading : fragment.excerpt}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {screen.links.length === 0 && <p className="muted">{props.t("graph.node.lonely")}</p>}
          <ul className="node-links">
            {screen.links.map((link, index) => (
              <li key={index} className={`node-link node-link-${link.kind}`}>
                <span className="node-link-kind">{props.t(`link.${link.kind}.${link.direction}`)}</span>
                <span>{link.node.title}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </aside>
  );
}
