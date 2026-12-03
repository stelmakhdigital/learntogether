import { useEffect, useMemo, useRef, useState } from "react";
import { api, type GraphData, type NodeScreen, type SearchResult } from "./api.ts";
import {
  adjacency,
  fitMiniMap,
  chunkIds,
  hitTest,
  labelBudget,
  labelCandidates,
  nodeShape,
  miniToWorld,
  placeLabels,
  visibleBounds,
  worldToMini,
  type Camera,
} from "./lib/graph-view.ts";
import { translate } from "./i18n.ts";
import type { Lang } from "./i18n.ts";

type Props = { lang: Lang; theme: string };

function cssVar(el: Element | null, name: string): string {
  return getComputedStyle(el ?? document.documentElement).getPropertyValue(name).trim() || "#888";
}

/**
 * Knowledge graph renderer: server positions, client camera. Canvas 2D for the
 * picture, DOM for labels — one coordinate system for both, so a node and its
 * label cannot disagree. WebGL is a wave 3 perf spike, not a v0 requirement.
 */
export function Graph({ lang, theme }: Props): React.ReactElement {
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
  // Fit owns the camera until the user touches it; resizes after that are the
  // user's business.
  const userMoved = useRef(false);

  useEffect(() => {
    api.graph().then(setData).catch(() => setError(true));
  }, []);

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
    if (data === null || size.w === 0) return [];
    const candidates = labelCandidates(data.nodes, visibleBounds(camera, size.w, size.h), labelBudget(size.w, size.h)).map((node) => ({
      id: node.id,
      title: node.title,
      rating: node.rating,
      sx: (node.x - camera.x) * camera.zoom + size.w / 2,
      sy: size.h / 2 - (node.y - camera.y) * camera.zoom,
    }));
    // Overlap is resolved where it happens — in screen space.
    return placeLabels(candidates, size.w, size.h);
  }, [data, camera, size]);

  // One paint pass draws the whole picture in css pixels; the label layer uses
  // the identical transform, so the two layers always agree.
  useEffect(() => {
    const el = canvas.current;
    if (el === null || data === null || size.w === 0) return;
    const ctx = el.getContext("2d");
    if (ctx === null) return;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = cssVar(el, "--bg");
    ctx.fillRect(0, 0, size.w, size.h);

    const sx = (x: number) => (x - camera.x) * camera.zoom + size.w / 2;
    // World y grows up (layouts, math); screen y grows down.
    const sy = (y: number) => size.h / 2 - (y - camera.y) * camera.zoom;

    const byId = new Map(data.nodes.map((node) => [node.id, node]));
    // An open conflict is drawn apart from support lines: it is the one edge kind
    // the learner is meant to notice and settle, and a settled one never reaches
    // this list at all (M-22).
    // The theme's own refusal colour, not a new token: an open conflict and a
    // rejected action are the same kind of news on screen.
    const conflict = cssVar(el, "--bad");
    for (const edge of data.edges) {
      const a = byId.get(edge.from_node);
      const b = byId.get(edge.to_node);
      if (a === undefined || b === undefined) continue;
      const opposed = edge.kind === "contradicts";
      ctx.strokeStyle = opposed ? conflict : cssVar(el, "--graph-edge");
      ctx.lineWidth = opposed ? 1.5 : 1;
      ctx.globalAlpha = opposed ? 0.95 : 0.7;
      ctx.setLineDash(opposed ? [5, 3] : []);
      ctx.beginPath();
      ctx.moveTo(sx(a.x), sy(a.y));
      ctx.lineTo(sx(b.x), sy(b.y));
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
    for (const node of data.nodes) {
      ctx.fillStyle = colors[node.kind] ?? colors["concept"]!;
      const r = (5 + node.rating) * Math.min(Math.max(camera.zoom, 0.5), 2);
      const cx = sx(node.x);
      const cy = sy(node.y);
      // Kind is readable in the silhouette too: color is the first channel, not the only one.
      ctx.beginPath();
      const shape = nodeShape(node.kind);
      if (shape === "circle") ctx.arc(cx, cy, r, 0, Math.PI * 2);
      else if (shape === "square") ctx.rect(cx - r * 0.9, cy - r * 0.9, r * 1.8, r * 1.8);
      else if (shape === "diamond") {
        ctx.moveTo(cx, cy - r * 1.2);
        ctx.lineTo(cx + r * 1.2, cy);
        ctx.lineTo(cx, cy + r * 1.2);
        ctx.lineTo(cx - r * 1.2, cy);
        ctx.closePath();
      } else {
        ctx.moveTo(cx, cy - r * 1.25);
        ctx.lineTo(cx + r * 1.15, cy + r * 0.9);
        ctx.lineTo(cx - r * 1.15, cy + r * 0.9);
        ctx.closePath();
      }
      ctx.fill();
    }
  }, [data, camera, size, theme]);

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

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const jumpTo = (id: string): void => {
    const node = data?.nodes.find((n) => n.id === id);
    if (node !== undefined) {
      userMoved.current = true;
      setCamera((c) => ({ ...c, x: node.x, y: node.y }));
    }
    setSelected(id);
    setResults(null);
    setQuery("");
  };

  return (
    <div className="graph-wrap view-in">
      <div className="graph-search">
        <input
          type="search"
          value={query}
          placeholder={translate(lang, "graph.search")}
          aria-label={translate(lang, "graph.search")}
          onChange={(event) => {
            const q = event.target.value;
            setQuery(q);
            if (q.trim() === "") setResults(null);
            else void api.search(q).then((r) => setResults(r.results ?? [])).catch(() => setResults([]));
          }}
        />
        {results !== null && (
          <ul className="search-results graph-overlay-box" role="listbox" aria-label={translate(lang, "graph.search")}>
            {results.length === 0 && <li className="muted">{translate(lang, "graph.search.none")}</li>}
            {results.map((hit) => (
              <li key={hit.id}>
                <button onClick={() => jumpTo(hit.id)}>
                  <span className="node-link-kind">{translate(lang, `node.kind.${hit.kind}`)}</span> {hit.title}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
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
              : hitTest(data.nodes, { x: event.clientX - rect.left, y: event.clientY - rect.top }, camera, size);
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
          if (drag.current === null) return;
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
              const hit = hitTest(data.nodes, { x: event.clientX - rect.left, y: event.clientY - rect.top }, camera, size);
              setSelected(hit?.id ?? null);
            }
          }
          press.current = null;
          drag.current = null;
        }}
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
      {data !== null && data.nodes.length > 0 && (
        <div className="graph-legend graph-overlay-box" aria-hidden="true">
          <span className="chip" data-shape="circle">{translate(lang, "node.kind.concept")}</span>
          <span className="chip" data-shape="diamond" style={{ ["--chip-color"]: "var(--graph-aim)" } as React.CSSProperties}>{translate(lang, "node.kind.aim")}</span>
          <span className="chip" data-shape="square" style={{ ["--chip-color"]: "var(--graph-source)" } as React.CSSProperties}>{translate(lang, "node.kind.source")}</span>
          <span className="chip" data-shape="triangle" style={{ ["--chip-color"]: "var(--graph-question)" } as React.CSSProperties}>{translate(lang, "node.kind.question")}</span>
        </div>
      )}
      {data !== null && data.nodes.length > 0 && (
        <div className="graph-hint graph-overlay-box" aria-hidden="true">
          {translate(lang, "graph.hint")}
        </div>
      )}
      {/* Words for the same edges the canvas paints: a canvas gives a screen
          reader nothing and a keyboard no handle. Closed by default — the map is
          the point of this screen, the list is the way out of it. */}
      {data !== null && data.nodes.length > 0 && (
        <details className="graph-list graph-overlay-box">
          <summary>{translate(lang, "graph.list.toggle")}</summary>
          <ul>
            {adjacency(data.nodes, data.edges).map((row) => (
              <li key={row.id}>
                <button type="button" onClick={() => jumpTo(row.id)}>{row.title}</button>
                {row.links.length === 0 ? (
                  <span className="graph-list-links muted"> {translate(lang, "graph.node.lonely")}</span>
                ) : (
                  <span className="graph-list-links">
                    {row.links.map((link, index) => (
                      <span key={index}>
                        {index > 0 ? " · " : ""}
                        {translate(lang, `link.${link.kind}.${link.direction}`)} {link.title}
                      </span>
                    ))}
                    {row.more > 0 && (
                      <span className="muted">
                        {" · "}
                        {translate(lang, "graph.list.more", { n: String(row.more) })}
                      </span>
                    )}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {selected !== null && <NodePanel id={selected} t={(k, vars) => translate(lang, k, vars)} onClose={() => setSelected(null)} />}
      <div className="graph-labels" aria-hidden="true">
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
      <div className="node-panel-head">
        <strong>{screen?.node.title ?? props.t("graph.loading")}</strong>
        <button onClick={props.onClose} aria-label={props.t("graph.node.close")}>
          ×
        </button>
      </div>
      {failed && <p className="state state-error">{props.t("graph.error")}</p>}
      {screen !== null && (
        <>
          {screen.node.summary !== "" && <p>{screen.node.summary}</p>}
          <p className="node-meta">
            <span>{props.t(`node.kind.${screen.node.kind}`)}</span>
            <span>
              {props.t("graph.node.rating")} {screen.node.rating}/5
            </span>
            {screen.node.due_at !== null && (
              <span>
                {props.t("graph.node.due")} {screen.node.due_at.slice(0, 10)}
              </span>
            )}
          </p>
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
