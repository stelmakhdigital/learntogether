import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { failureText, graphNode, graphWindow, moveNode, parseHits, searchGraph, type ApiConfig, type LessonColor, type MapEdge, type MapNode, type NodeScreen as NodeDto, type SearchHit } from "./api.ts";
import { centerOn, colorOf, fitView, LABELS_MIN_ZOOM, parseNode, parseWindow, reviewLines, viewportBox, zoomAround } from "./graph.ts";
import type { Key, Language } from "./i18n.ts";
import { failed, kindOf, loaded, type Load } from "./state.ts";

type T = (key: Key, params?: Record<string, string | number>) => string;

type View = { x: number; y: number; k: number };

const NODE_R = 10;

/** A window of the map: the Load state of its nodes plus the facts drawn with them. */
type WinState = Load<MapNode> & { edges: MapEdge[]; truncated: boolean; total: number; lessons: LessonColor[] };

function technical(error: unknown, t: T, fallback: string): string {
  return failureText(error, t) ?? (error instanceof Error ? error.message : fallback);
}

/** The node screen's list of jumps; empty sections do not print their title. */
function NodeLinks({ title, items, onGo }: { title: string; items: { id: string; text: string; evidence?: string }[]; onGo: (id: string) => void }) {
  if (items.length === 0) return null;
  return (
    <>
      <h3>{title}</h3>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <button type="button" onClick={() => onGo(item.id)}>
              {item.text}
            </button>
            {item.evidence !== undefined && <p className="evidence">{item.evidence}</p>}
          </li>
        ))}
      </ul>
    </>
  );
}

export function MapScreen({ config, t, language, currentSessionId }: { config: ApiConfig; t: T; language: Language; currentSessionId: string | null }) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [view, setView] = useState<View>({ x: 40, y: 40, k: 1 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const [win, setWin] = useState<WinState | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const openIdRef = useRef<string | null>(null);
  openIdRef.current = openId;
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const [node, setNode] = useState<Load<NodeDto>>({ status: "idle" });
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [noHit, setNoHit] = useState<string | null>(null);
  const [clipOn, setClipOn] = useState(false);
  const [edgesCut, setEdgesCut] = useState(false);
  const [drag, setDrag] = useState<{ id: string; x: number; y: number } | null>(null);
  // The live drag lives in a ref: the pointer listeners are made once and must
  // read the newest coordinates, never the render that created them.
  const dragRef = useRef<{ id: string; x: number; y: number; moved: boolean; startX: number; startY: number } | null>(null);
  const panRef = useRef<{ x: number; y: number } | null>(null);

  const size = () => {
    const el = svgRef.current;
    return { w: el?.clientWidth ?? 0, h: el?.clientHeight ?? 0 };
  };

  // Viewport read: settled views fetch, jitter does not.
  const box = viewportBox(view, size().w, size().h);
  const boxKey = `${Math.round(box.x0)}:${Math.round(box.y0)}:${Math.round(box.x1)}:${Math.round(box.y1)}`;
  useEffect(() => {
    if (size().w === 0) {
      // The canvas has no pixels before the first layout — ask again after it paints.
      const timer = setTimeout(() => setAttempt((n) => n + 1), 0);
      return () => clearTimeout(timer);
    }
    let alive = true;
    const timer = setTimeout(() => {
      graphWindow(config, viewportBox(view, size().w, size().h))
        .then((raw) => {
          if (!alive) return;
          const parsed = parseWindow(raw);
          setEdgesCut(parsed.edgesTruncated);
          setWin({
            ...loaded(parsed.nodes),
            edges: parsed.edges,
            truncated: parsed.truncated,
            total: parsed.total,
            lessons: parsed.lessons,
          });
        })
        .catch((error: unknown) => {
          if (!alive) return;
          setWin((previous) => ({
            ...failed(technical(error, t, t("map.error")), previous ?? undefined),
            edges: previous?.edges ?? [],
            truncated: false,
            total: previous?.total ?? 0,
            lessons: previous?.lessons ?? [],
          }));
        });
    }, 150);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // view is read through the settled boxKey, not as a raw dependency.
  }, [boxKey, attempt, config]);

  const nodes: MapNode[] = win === null ? [] : win.status === "ready" ? win.items : "stale" in win ? win.stale ?? [] : [];
  const edges = win && "edges" in win && win.edges ? win.edges : [];
  const total = win && "total" in win ? win.total : 0;
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const shown = nodes.length;

  const focusNode = useCallback((id: string) => {
    const el = document.querySelector<SVGGElement>(`g.node[data-id="${CSS.escape(id)}"]`);
    if (el) el.focus();
    else svgRef.current?.focus();
  }, []);

  const openSeqRef = useRef(0);
  const openNode = useCallback((id: string) => {
    const seq = ++openSeqRef.current;
    setOpenId(id);
    setNode({ status: "loading", stale: null });
    graphNode(config, id)
      .then((raw) => {
        if (openSeqRef.current !== seq) return; // a later node is open already
        const parsed = parseNode(raw);
        setNode(parsed === null ? failed(t("map.error")) : loaded([parsed]));
      })
      .catch((error: unknown) => {
        if (openSeqRef.current === seq) setNode(failed(technical(error, t, t("map.error"))));
      });
  }, [config, t]);

  const goTo = useCallback((id: string) => {
    const target = byId.get(id);
    if (target) {
      const { w, h } = size();
      setView((previous) => centerOn(previous, { x: target.x, y: target.y }, w, h));
    }
    void openNode(id);
  }, [byId, openNode]);

  // The reading column takes the focus when it opens (also on a jump-to-jump),
  // and gives it back to the node when it closes — the learner never lands on body.
  useEffect(() => {
    if (openId !== null) closeRef.current?.focus();
  }, [openId]);

  const closeNode = useCallback(() => {
    const id = openIdRef.current;
    setOpenId(null);
    if (id !== null) focusNode(id);
  }, [focusNode]);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      // Escape inside the search field belongs to the field. A synthetic
      // stopPropagation cannot silence a window listener — the source checks here.
      const target = event.target instanceof HTMLElement && event.target.closest(".find");
      if (event.key === "Escape" && !target && openIdRef.current !== null) closeNode();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [closeNode]);

  // Legend folds itself on narrow screens: an unfolded list of lesson titles
  // would cover half the canvas and swallow HUD taps. Desktop opens it.
  const [legendOpen, setLegendOpen] = useState(() => matchMedia("(min-width: 600px)").matches);

  // Search: the server's FTS, the screen's honesty. No combobox theatre —
  // the list is a list of buttons under a labelled search field.
  useEffect(() => {
    const words = query.trim();
    if (words === "") {
      setHits(null);
      setNoHit(null);
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      searchGraph(config, words)
        .then((raw) => {
          if (!alive) return;
          const found = parseHits(raw);
          setHits(found);
          setNoHit(found.length === 0 ? words : null);
        })
        .catch(() => {
          if (alive) setHits(null);
        });
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [config, query]);

  const zoom = (factor: number) => {
    const { w, h } = size();
    setView((previous) => zoomAround(previous, previous.k * factor, w / 2, h / 2));
  };

  // React binds wheel passive at the root, so a synthetic preventDefault here
  // would not stop the page from scrolling under the cursor. A native
  // non-passive listener on the canvas is the only honest zoom.
  useEffect(() => {
    const svg = svgRef.current;
    if (svg === null) return;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const rect = svg.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      setView((previous) => zoomAround(previous, previous.k * (event.deltaY < 0 ? 1.12 : 0.9), px, py));
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, []);

  const onBackgroundDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.button !== 0) return;
    panRef.current = { x: event.clientX, y: event.clientY };
    const move = (ev: PointerEvent) => {
      const last = panRef.current;
      if (!last) return;
      setView((previous) => ({ ...previous, x: previous.x + (ev.clientX - last.x), y: previous.y + (ev.clientY - last.y) }));
      panRef.current = { x: ev.clientX, y: ev.clientY };
    };
    const up = () => {
      panRef.current = null;
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", up);
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    // pointercancel: the pointer leaving the window or the OS taking the
    // gesture over must end the pan, or it keeps following an invisible finger.
    addEventListener("pointercancel", up);
  };

  const onNodeDown = (event: ReactPointerEvent<SVGGElement>, node: MapNode) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    const grip = { id: node.id, x: node.x, y: node.y, moved: false, startX: event.clientX, startY: event.clientY };
    dragRef.current = grip;
    const move = (ev: PointerEvent) => {
      if (dragRef.current !== grip) return;
      if (Math.abs(ev.clientX - grip.startX) + Math.abs(ev.clientY - grip.startY) > 3) grip.moved = true;
      if (!grip.moved) return;
      const k = viewRef.current.k;
      grip.x = node.x + (ev.clientX - grip.startX) / k;
      grip.y = node.y + (ev.clientY - grip.startY) / k;
      setDrag({ id: grip.id, x: grip.x, y: grip.y });
    };
    const up = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", up);
      if (dragRef.current === grip) dragRef.current = null;
      if (grip.moved) {
        // The commit rides on release — one PATCH, the subtree follows server-side.
        void moveNode(config, grip.id, Math.round(grip.x), Math.round(grip.y)).then(() => setAttempt((n) => n + 1)).catch(() => setAttempt((n) => n + 1));
      } else {
        void openNode(node.id);
      }
      setDrag(null);
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", up);
  };

  const onNodeKey = (event: KeyboardEvent<SVGGElement>, id: string) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void openNode(id);
    }
  };

  const fit = () => {
    const { w, h } = size();
    if (w === 0 || total === 0) return;
    graphWindow(config, { x0: -1e9, y0: -1e9, x1: 1e9, y1: 1e9 }, 500)
      .then((raw) => {
        const parsed = parseWindow(raw);
        setView(fitView(parsed.nodes, w, h));
      })
      .catch(() => undefined);
  };

  const kind = kindOf(win ?? ({ status: "idle" } as WinState));
  const dto = node.status === "ready" ? node.items[0] ?? null : null;
  // «Empty» is only when nothing was ever placed. An empty box over a non-empty
  // graph is «look elsewhere», and must not eat the clicks meant for the HUD.
  const empty = kind === "empty" && total === 0;
  const outside = kind === "empty" && total > 0;
  const clip = clipOn ? viewportBox(view, size().w, size().h, 0) : null;
  const lessons = (win && "lessons" in win ? win.lessons : []) ?? [];
  // Цвет = урок: легенда и aria называют урок своим именем, старшие — нейтральны.
  const colorWord = (title: string, group: number | null, color: number | null) =>
    group === null ? t("map.node.color.unknown") : color === null ? t("map.node.color.old", { title }) : t("map.node.color.lesson", { title });

  return (
    <section className="map-shell" aria-label={t("map.title")}>
      <h2 className="vh">{t("map.title")}</h2>
      <div className="map-wrap">
        {/* Grid rows, not an overlay: a floating search bar used to sit on the
            graph's root — layer 0 always lands top-left, where the bar lives. */}
        <form className="find" role="search" onSubmit={(event) => event.preventDefault()}>
          <input
            type="search"
            value={query}
            placeholder={t("map.search.placeholder")}
            aria-label={t("map.search.label")}
            autoComplete="off"
            onChange={(event) => setQuery(event.target.value)}
            // Escape here belongs to the field: clear the words, keep the column.
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setQuery("");
              }
            }}
          />
          {hits !== null && hits.length > 0 && (
            <ul id="map-hits" className="hits">
              {hits.map((hit) => (
                <li key={hit.id}>
                  <button type="button" onClick={() => { goTo(hit.id); setHits(null); }}>
                    {hit.text}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {noHit !== null && (
            <p className="none" role="status">
              {t("search.empty", { query: noHit })}
            </p>
          )}
        </form>

        <div className="map-canvas">
        <svg
          ref={svgRef}
          className={`map${view.k < LABELS_MIN_ZOOM ? " no-labels" : ""}`}
          role="group"
          aria-label={t("map.map.label")}
          tabIndex={-1}
          onPointerDown={onBackgroundDown}
        >
          <defs>
            <marker id="arr" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0L8 4L0 8z" className="arr-hold" />
            </marker>
            <marker id="arrd" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0L8 4L0 8z" className="arr-doubt" />
            </marker>
          </defs>
          <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
            <g aria-hidden="true">
              {edges.map((edge) => {
                const a = byId.get(edge.from);
                const b = byId.get(edge.to);
                if (!a || !b) return null;
                const ax = drag && drag.id === a.id ? drag.x : a.x;
                const ay = drag && drag.id === a.id ? drag.y : a.y;
                const bx = drag && drag.id === b.id ? drag.x : b.x;
                const by = drag && drag.id === b.id ? drag.y : b.y;
                const dx = bx - ax;
                const dy = by - ay;
                const len = Math.hypot(dx, dy) || 1;
                return (
                  <line
                    key={`${edge.kind}:${edge.from}:${edge.to}`}
                    className={edge.kind === "hold" ? "edge-hold" : "edge-doubt"}
                    x1={ax + (dx * 12) / len}
                    y1={ay + (dy * 12) / len}
                    x2={bx - (dx * 18) / len}
                    y2={by - (dy * 18) / len}
                    markerEnd={edge.kind === "hold" ? "url(#arr)" : "url(#arrd)"}
                  />
                );
              })}
            </g>
            <g aria-hidden="true" pointer-events="none">
              {nodes.map((node) => {
                const x = drag && drag.id === node.id ? drag.x : node.x;
                const y = drag && drag.id === node.id ? drag.y : node.y;
                return (
                  <text key={`label:${node.id}`} className="label" x={x} y={y + NODE_R + 16}>
                    {node.text.length > 24 ? `${node.text.slice(0, 24)}…` : node.text}
                  </text>
                );
              })}
              {nodes.map((node) => {
                if (node.status !== "question") return null;
                const x = drag && drag.id === node.id ? drag.x : node.x;
                const y = drag && drag.id === node.id ? drag.y : node.y;
                return (
                  <text key={`mark:${node.id}`} className="mark" x={x + NODE_R - 4} y={y - NODE_R + 6}>?</text>
                );
              })}
            </g>
            <g>
              {nodes.map((node) => {
                const x = drag && drag.id === node.id ? drag.x : node.x;
                const y = drag && drag.id === node.id ? drag.y : node.y;
                const doubt = node.status === "question";
                const color = colorOf(node.group, lessons);
                const label = t("map.node.label", {
                  text: node.text,
                  group: colorWord(node.session_title, node.group, color),
                  state: doubt ? t("map.state.question") : t("map.state.accepted"),
                });
                return (
                  <g
                    key={node.id}
                    className={`node${doubt ? " doubt" : ""}`}
                    data-id={node.id}
                    data-group={colorOf(node.group, lessons) ?? undefined}
                    tabIndex={0}
                    role="button"
                    aria-label={label}
                    onPointerDown={(event) => onNodeDown(event, node)}
                    onKeyDown={(event) => onNodeKey(event, node.id)}
                  >
                    {currentSessionId !== null && node.session_id === currentSessionId && (
                      <circle className="halo" r={NODE_R + 5} cx={x} cy={y} />
                    )}
                    <circle className="body" r={NODE_R} cx={x} cy={y} />
                    <circle className="hit" r={NODE_R + 8} cx={x} cy={y} fill="transparent" />
                  </g>
                );
              })}
            </g>
          </g>
          {clip !== null && (
            <rect className="clip-box" x={clip.x0 * view.k + view.x} y={clip.y0 * view.k + view.y} width={(clip.x1 - clip.x0) * view.k} height={(clip.y1 - clip.y0) * view.k} />
          )}
        </svg>

        <div className="hud">
          {/* Icons are drawn, not typed: ＋ − ⤢ arrived as tofu in headless
              Chromium. The buttons keep their aria-labels; the strokes below
              are decoration for the eye only. */}
          <button type="button" aria-label={t("map.hud.in")} onClick={() => zoom(1.2)}>
            <svg aria-hidden={true} viewBox="0 0 16 16"><path d="M8 3v10M3 8h10" /></svg>
          </button>
          <button type="button" aria-label={t("map.hud.out")} onClick={() => zoom(1 / 1.2)}>
            <svg aria-hidden={true} viewBox="0 0 16 16"><path d="M3 8h10" /></svg>
          </button>
          <button type="button" aria-label={t("map.hud.fit")} onClick={fit}>
            <svg aria-hidden={true} viewBox="0 0 16 16"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" /></svg>
          </button>
          <button type="button" aria-pressed={clipOn} aria-label={t("map.clip")} onClick={() => setClipOn((on) => !on)}>
            <svg aria-hidden={true} viewBox="0 0 16 16"><rect x="3" y="3" width="10" height="10" /></svg>
          </button>
        </div>

        <p className="census">
          {win === null || kind === "loading" ? (
            <span aria-live="polite">{t("map.loading")}</span>
          ) : (
            <>
              <span aria-live="polite">{t("map.census.count", { shown, total })}</span>
              <span aria-hidden="true"> · {t("map.census.zoom", { zoom: view.k.toFixed(2) })}</span>
            </>
          )}
        </p>
        {!empty && (
          // Легенда — сведения (какой урок каким цветом), она доступна не только
          // зрению. На узких экранах свёрнута: развернутый список заголовков
          // лёг бы на канву и съел тач-цели.
          <details className="legend" open={legendOpen} onToggle={(e) => setLegendOpen(e.currentTarget.open)}>
            <summary>{t("map.legend.summary", { count: lessons.length })}</summary>
            <div className="legend-rows">
              {lessons.map((lesson) => (
                <span key={lesson.rank}><i data-color={((lesson.rank - 1) % 6) + 1} />{lesson.title}</span>
              ))}
              <span><i className="dot none" />{t("map.legend.older")}</span>
              <span><i className="dot q" />{t("map.state.question")}</span>
              <span><i className="edge solid" />{t("map.legend.hold")}</span>
              <span><i className="edge dashed" />{t("map.legend.doubt")}</span>
              {edgesCut && <span>{t("map.legend.edgesCut")}</span>}
            </div>
          </details>
        )}
        {kind === "error" && (
          <p role="alert" className="error map-error">
            {win?.status === "error" ? win.message : t("map.error")}{" "}
            <button type="button" className="ghost" onClick={() => setAttempt((n) => n + 1)}>{t("common.retry")}</button>
          </p>
        )}
        {empty && (
          <div className="empty-map">
            <p>{t("map.empty")}</p>
          </div>
        )}
        {outside && (
          <div className="empty-map">
            <p role="status">{t("map.empty.here", { total })}</p>
          </div>
        )}
        </div>
      </div>

      {openId !== null && (
        <aside className="node-view" aria-label={t("map.node.title")}>
          <button type="button" className="ghost" ref={closeRef} onClick={closeNode}>{t("map.node.close")}</button>
          {kindOf(node) === "loading" && <p role="status">{t("map.loading")}</p>}
          {node.status === "error" && <p role="alert" className="error">{node.message}</p>}
          {dto !== null && (
            <>
              <h2>{dto.text}</h2>
              <p className="chip"><i data-color={colorOf(dto.group, lessons) ?? undefined} className={colorOf(dto.group, lessons) === null ? "none" : undefined} />{colorWord(dto.session_title, dto.group, colorOf(dto.group, lessons))}</p>
              <p className={`status ${dto.status === "question" ? "q" : "ok"}`}>
                {dto.status === "question" ? t("map.node.status.question") : t("map.node.status.accepted")}
              </p>
              {dto.supports.length === 0 && dto.supported_by.length === 0 && dto.status !== "question" && (
                <p className="plain">{t("map.node.orphan")}</p>
              )}
              <NodeLinks title={t("map.node.holds")} items={dto.supports} onGo={goTo} />
              <NodeLinks title={t("map.node.heldBy")} items={dto.supported_by} onGo={goTo} />
              <NodeLinks title={t("map.node.doubts")} items={dto.doubts} onGo={goTo} />
              <NodeLinks title={t("map.node.shakes")} items={dto.doubted_by} onGo={goTo} />
              <h3>{t("map.node.lessonHeading")}</h3>
              <p className="plain">
                {dto.origin_step_accepted
                  ? t("map.node.lesson", { title: dto.session_title })
                  : t("map.node.origin.unknown")}
              </p>
              <h3>{t("map.node.reviewHeading")}</h3>
              {reviewLines(dto, language).map((line) => (
                <p className="plain" key={line.key}>{t(line.key, line.params)}</p>
              ))}
            </>
          )}
        </aside>
      )}
    </section>
  );
}
