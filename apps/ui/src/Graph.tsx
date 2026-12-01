import { useEffect, useMemo, useRef, useState } from "react";
import { api, type GraphData } from "./api.ts";
import { labelCandidates, visibleBounds, type Camera } from "./lib/graph-view.ts";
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
    if (data === null) return [];
    return labelCandidates(data.nodes, visibleBounds(camera, size.w, size.h), 24);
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
    ctx.strokeStyle = cssVar(el, "--graph-edge");
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.7;
    for (const edge of data.edges) {
      const a = byId.get(edge.from_node);
      const b = byId.get(edge.to_node);
      if (a === undefined || b === undefined) continue;
      ctx.beginPath();
      ctx.moveTo(sx(a.x), sy(a.y));
      ctx.lineTo(sx(b.x), sy(b.y));
      ctx.stroke();
    }

    ctx.globalAlpha = 1;
    ctx.fillStyle = cssVar(el, "--graph-node");
    for (const node of data.nodes) {
      const r = (5 + node.rating) * Math.min(Math.max(camera.zoom, 0.5), 2);
      ctx.beginPath();
      ctx.arc(sx(node.x), sy(node.y), r, 0, Math.PI * 2);
      ctx.fill();
    }
  }, [data, camera, size, theme]);

  return (
    <div className="graph-wrap">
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
          drag.current = { px: event.clientX, py: event.clientY };
        }}
        onPointerMove={(event) => {
          if (drag.current === null) return;
          const dx = (event.clientX - drag.current.px) / camera.zoom;
          const dy = (event.clientY - drag.current.py) / camera.zoom;
          drag.current = { px: event.clientX, py: event.clientY };
          setCamera((c) => ({ ...c, x: c.x - dx, y: c.y + dy }));
        }}
        onPointerUp={() => (drag.current = null)}
      />
      {error && <p className="state state-error">{translate(lang, "graph.error")}</p>}
      {!error && data !== null && data.nodes.length === 0 && (
        <p className="state">{translate(lang, "graph.empty")}</p>
      )}
      <div className="graph-labels" aria-hidden="true">
        {labels.map((node) => (
          <span
            key={node.id}
            style={{
              left: (node.x - camera.x) * camera.zoom + size.w / 2,
              top: size.h / 2 - (node.y - camera.y) * camera.zoom,
            }}
          >
            {node.title}
          </span>
        ))}
      </div>
    </div>
  );
}
