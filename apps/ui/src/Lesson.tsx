import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, type CoverageView, type EventRow, type LessonRow, type PresetView, type TurnResult } from "./api.ts";
import { failureText } from "./lib/failure.ts";
import { Icon } from "./Icon.tsx";
import {
  checkState,
  mergeBySeq,
  openCheckId,
  planNodeStates,
  probeBoundary,
  probeRows,
  toFeed,
  type FeedItem,
  type PlanNodeState,
  type ProbeRow,
} from "./lib/feed.ts";
import { keyAction } from "./lib/keys.ts";
import { MathText } from "./MathText.tsx";
import { translate, type Lang } from "./i18n.ts";

type Screen =
  | { kind: "loading" }
  | { kind: "error" }
  | {
      kind: "ready";
      events: EventRow[];
      lesson: LessonRow;
      tail: number;
      head: number;
      truncated: boolean;
      coverage: CoverageView[];
    };

export /** Coverage of lesson material: the count and the uncovered list arrive from
 * one server query, and the screen shows both — a percentage alone would hide
 * exactly the part the learner has not read (M-17, M-18). */
/**
 * A person raises a conflict here, in the lesson, because the transcript is what
 * records which lesson the dispute belongs to (M-21). Positions are typed against
 * the node search — the same list the map uses — so a conflict cannot be raised
 * against a position that was never named.
 */
function ConflictForm(props: {
  sessionId: string;
  t: (key: string, params?: Record<string, string>) => string;
  onRaised: () => void;
}): React.ReactElement {
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [why, setWhy] = useState("");
  const [options, setOptions] = useState<string[]>([]);
  const [state, setState] = useState<"idle" | "searching" | "none">("idle");
  const [failure, setFailure] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const look = (value: string): void => {
    if (value.trim().length < 2) {
      setOptions([]);
      setState("idle");
      return;
    }
    setState("searching");
    void api
      .search(value)
      .then((result) => {
        const titles = (result.results ?? []).map((hit) => hit.title);
        setOptions(titles);
        setState(titles.length === 0 ? "none" : "idle");
      })
      .catch(() => {
        setOptions([]);
        setState("none");
      });
  };

  const ready = !sending && a.trim() !== "" && b.trim() !== "" && why.trim() !== "" && a.trim() !== b.trim();

  return (
    <details className="conflict-form">
      <summary>{props.t("lesson.conflict")}</summary>
      <div className="conflict-fields">
        <label>
          {props.t("lesson.conflict.a")}
          <input
            value={a}
            list="conflict-nodes"
            autoComplete="off"
            onChange={(event) => {
              setA(event.target.value);
              look(event.target.value);
            }}
          />
        </label>
        <label>
          {props.t("lesson.conflict.b")}
          <input
            value={b}
            list="conflict-nodes"
            autoComplete="off"
            onChange={(event) => {
              setB(event.target.value);
              look(event.target.value);
            }}
          />
        </label>
        <label>
          {props.t("lesson.conflict.why")}
          <textarea
            rows={2}
            maxLength={300}
            value={why}
            onChange={(event) => setWhy(event.target.value)}
            placeholder={props.t("lesson.conflict.why.hint")}
          />
        </label>
        {state === "none" && <p className="conflict-hint">{props.t("lesson.conflict.none")}</p>}
        {/* A refusal («this node already builds on that one») is the readable
            outcome of the field, not something to swallow. */}
        {failure !== null && <p className="state state-error">{failure}</p>}
        <button
          className="btn-ghost"
          disabled={!ready}
          onClick={() => {
            setSending(true);
            setFailure(null);
            void api
              .contradict(props.sessionId, { node: a.trim(), other: b.trim(), why: why.trim() })
              .then(() => {
                setA("");
                setB("");
                setWhy("");
                setSending(false);
                props.onRaised();
              })
              .catch((error: unknown) => {
                setSending(false);
                setFailure(String(error instanceof Error ? error.message : error));
              });
          }}
        >
          {props.t(sending ? "lesson.conflict.raising" : "lesson.conflict.raise")}
        </button>
      </div>
      <datalist id="conflict-nodes">
        {options.map((title) => (
          <option key={title} value={title} />
        ))}
      </datalist>
    </details>
  );
}

/** The lesson opens with its own map: boxes and arrows, dependencies laid top
 * to bottom — the learner sees where the lesson is going before answering it. */
type MapPlan = { rows: { id: string; title: string }[][]; links: { a: [number, number]; b: [number, number] }[] };

function LessonMap(props: { sessionId: string; t: (key: string) => string }): React.ReactElement | null {
  const [plan, setPlan] = useState<MapPlan | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    api
      .graph()
      .then((g) => {
        if (!live) return;
        const mine = g.nodes.filter((n) => n.session === props.sessionId);
        if (mine.length < 2) {
          setPlan(null);
          return;
        }
        const ids = new Set(mine.map((n) => n.id));
        const links = g.edges.filter((e) => ids.has(e.from_node) && ids.has(e.to_node));
        // depth is the longest incoming chain; a cycle sits at zero, not forever
        const depth = new Map<string, number>();
        const visit = (id: string, stack: Set<string>): number => {
          const known = depth.get(id);
          if (known !== undefined) return known;
          if (stack.has(id)) return 0;
          stack.add(id);
          const ups = links.filter((e) => e.to_node === id).map((e) => visit(e.from_node, stack) + 1);
          stack.delete(id);
          const d = ups.length === 0 ? 0 : Math.max(...ups);
          depth.set(id, d);
          return d;
        };
        mine.forEach((n) => visit(n.id, new Set()));
        const maxD = Math.max(...mine.map((n) => depth.get(n.id) ?? 0));
        const rows: { id: string; title: string }[][] = [];
        for (let d = 0; d <= maxD; d++) {
          rows.push(mine.filter((n) => (depth.get(n.id) ?? 0) === d).map((n) => ({ id: n.id, title: n.title })));
        }
        const pos = new Map<string, [number, number]>();
        rows.forEach((row, r) => row.forEach((box, c) => pos.set(box.id, [r, c])));
        const laid: MapPlan["links"] = [];
        for (const e of links) {
          const a = pos.get(e.from_node);
          const b = pos.get(e.to_node);
          if (a !== undefined && b !== undefined) laid.push({ a, b });
        }
        setPlan({ rows, links: laid });
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [props.sessionId]);
  if (failed) return <p className="state">{props.t("lesson.map.error")}</p>;
  if (plan === null) return null;
  const BW = 210;
  const BH = 46;
  const GX = 28;
  const GY = 42;
  const cols = Math.max(...plan.rows.map((r) => r.length));
  const width = cols * BW + (cols - 1) * GX;
  const height = plan.rows.length * BH + (plan.rows.length - 1) * GY;
  const center = (r: number, c: number): [number, number] => {
    const row = plan.rows[r];
    if (row === undefined) return [0, 0];
    const rowW = row.length * BW + (row.length - 1) * GX;
    return [(width - rowW) / 2 + c * (BW + GX) + BW / 2, r * (BH + GY) + BH / 2];
  };
  return (
    <figure className="lesson-map">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: "100%", maxWidth: width }}
        role="img"
        aria-label={props.t("lesson.map.label")}
      >
        <defs>
          <marker id="lm-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M0,0 L8,4 L0,8 z" className="map-arrow" />
          </marker>
        </defs>
        {plan.links.map((l, i) => {
          const [ax, ay] = center(l.a[0], l.a[1]);
          const [bx, by] = center(l.b[0], l.b[1]);
          const y1 = ay + BH / 2;
          const y2 = by - BH / 2 - 5;
          const mid = (y1 + y2) / 2;
          return <path key={i} d={`M${ax},${y1} C${ax},${mid} ${bx},${mid} ${bx},${y2}`} className="map-link" markerEnd="url(#lm-arrow)" />;
        })}
        {plan.rows.map((row, r) =>
          row.map((box, c) => {
            const [x, y] = center(r, c);
            return (
              <g key={box.id}>
                <rect x={x - BW / 2} y={y - BH / 2} width={BW} height={BH} rx={9} className="map-box" />
                <text x={x} y={y + 4} textAnchor="middle" className="map-title">
                  {box.title.length > 28 ? `${box.title.slice(0, 27)}…` : box.title}
                </text>
              </g>
            );
          }),
        )}
      </svg>
    </figure>
  );
}

function CoverageLine(props: { coverage: CoverageView[]; t: (key: string, params?: Record<string, string>) => string }): React.ReactElement | null {
  const rows = props.coverage.filter((item) => item.fragments > 0);
  if (rows.length === 0) return null;
  return (
    <span className="lesson-coverage">
      {rows.map((item) => (
        <details key={item.materialSeq} className="coverage-item">
          <summary>
            {props.t("coverage.line", {
              covered: String(item.covered),
              total: String(item.fragments),
              name: item.name,
            })}
            {item.capped ? props.t("coverage.capped") : ""}
          </summary>
          {item.uncovered.length === 0 ? (
            <p className="state">{props.t("coverage.empty")}</p>
          ) : (
            <>
              <p className="coverage-caption">{props.t("coverage.uncovered")}</p>
              <ul className="coverage-list">
                {item.uncovered.slice(0, 20).map((fragment) => (
                  <li key={fragment.id}>
                    <span className="coverage-id">{fragment.id}</span>
                    <span>{fragment.heading !== "" ? `${fragment.heading}: ` : ""}{fragment.excerpt}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </details>
      ))}
    </span>
  );
}

export function Lesson(props: {
  sessionId: string;
  lang: Lang;
  /** session title: the map and the sheet must name the topic on screen */
  title: string | null;
  onBack: () => void;
}): React.ReactElement {
  const t = useCallback(
    (key: string, vars?: Record<string, string>): string => translate(props.lang, key, vars ?? {}),
    [props.lang],
  );
  const [screen, setScreen] = useState<Screen>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [askQuote, setAskQuote] = useState<string | null>(null);
  /* Ответ side-chat живёт в двух местах: в панели (живой разговор) и в ленте
     (запись, переживающая перезагрузку). Пока панель открыта, её собственный
     ответ в ленте — дубль, и лента скрывает ровно его. */
  const [askAnswered, setAskAnswered] = useState<number | null>(null);
  /* Пока проверка ждёт ответа, ответ принадлежит карточке, и композер не должен
     спорить с ней за место: он сворачивается в значок. Развернуть и свернуть можно
     руками: «auto» следует за проверкой, два других значения — выбор человека. */
  const [composerView, setComposerView] = useState<"auto" | "wide" | "folded">("auto");
  /* Панель вопроса сворачивается, чтобы прочитать обучающий текст: карта
     остаётся смонтированной, прячется только её тело, выбор и черновик живут. */
  const [dockFolded, setDockFolded] = useState(false);
  const draftRef = useRef<HTMLTextAreaElement | null>(null);
  const turnAbort = useRef<AbortController | null>(null);
  const [answerError, setAnswerError] = useState("");
  const [turnError, setTurnError] = useState("");
  const [sendError, setSendError] = useState("");
  const [attachError, setAttachError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState("");
  const [lastTurn, setLastTurn] = useState<TurnResult | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const mainRef = useRef<HTMLElement | null>(null);
  const tailRef = useRef(0);
  /** Where the reader stood before the feed changed under them: a distance from
   * the bottom to restore, 0 for «stay pinned to the end», null for «don't move». */
  const scrollPlan = useRef<number | null>(null);

  /** A reader at the end asked to see what comes next; a reader in the middle
   * never gets the page pulled out from under them. */
  const place = (): number | null => {
    const el = mainRef.current;
    if (el === null) return null;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 80 ? 0 : el.scrollHeight - el.scrollTop;
  };

  const refresh = useCallback(async () => {
    const [detail, feed, cover] = await Promise.all([
      api.session(props.sessionId),
      api.events(props.sessionId, { last: true }),
      api.coverage(props.sessionId).then((r) => r.materials).catch(() => []),
    ]);
    if (!alive.current) return;
    scrollPlan.current = place();
    tailRef.current = feed.tail;
    setScreen({
      kind: "ready",
      events: feed.events,
      lesson: detail.lesson,
      tail: feed.tail,
      head: feed.head,
      truncated: feed.truncated,
      coverage: cover,
    });
  }, [props.sessionId]);

  /** The lesson is live: a background job, another tab, or the same person in
   * another window all append to the same transcript. Following the tail is a
   * poll on a visible sheet — a lost tick is a missed beat, not an error. */
  const follow = useCallback(async () => {
    const feed = await api.events(props.sessionId, { afterSeq: tailRef.current });
    if (!alive.current || feed.events.length === 0) return;
    // Material arrives as an event too, so coverage is re-read on the same beat
    // it changed — never on a timer of its own.
    const cover = await api.coverage(props.sessionId).then((r) => r.materials).catch(() => null);
    scrollPlan.current = place();
    tailRef.current = feed.tail;
    setScreen((current) =>
      current.kind === "ready"
        ? {
            ...current,
            events: mergeBySeq(current.events, feed.events),
            tail: feed.tail,
            head: feed.head,
            ...(cover === null ? {} : { coverage: cover }),
          }
        : current,
    );
  }, [props.sessionId]);

  useEffect(() => {
    const tick = window.setInterval(() => {
      // A hidden sheet costs nothing, and a foreground turn refreshes itself.
      if (busy || document.visibilityState !== "visible") return;
      void follow().catch(() => {});
    }, 2000);
    return () => window.clearInterval(tick);
  }, [busy, follow]);

  useLayoutEffect(() => {
    const el = mainRef.current;
    const plan = scrollPlan.current;
    if (el === null || plan === null) return;
    scrollPlan.current = null;
    el.scrollTop = plan === 0 ? el.scrollHeight : el.scrollHeight - plan;
  }, [screen]);

  const [olderBusy, setOlderBusy] = useState(false);
  /** History is reachable, just not free: the older page is asked for, not assumed. */
  const older = (): void => {
    const first = screen.kind === "ready" ? screen.events[0] : undefined;
    if (first === undefined || olderBusy) return;
    setOlderBusy(true);
    const plan = place();
    void api
      .events(props.sessionId, { beforeSeq: first.seq })
      .then((feed) => {
        if (!alive.current) return;
        scrollPlan.current = plan;
        setScreen((current) => {
          if (current.kind !== "ready") return current;
          const events = mergeBySeq(feed.events, current.events);
          return { ...current, events, head: feed.head, truncated: (events[0]?.seq ?? feed.head) > feed.head };
        });
      })
      .catch(() => {})
      .finally(() => setOlderBusy(false));
  };

  const [researchNote, setResearchNote] = useState("");
  const onResearch = (): void => {
    setResearchNote("");
    void api
      .research(props.sessionId)
      .then(() => setResearchNote(t("research.queued")))
      .catch((error: unknown) => setResearchNote(error instanceof Error ? error.message : String(error)));
  };

  useEffect(() => {
    setScreen({ kind: "loading" });
    refresh().catch(() => alive.current && setScreen({ kind: "error" }));
  }, [refresh]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
      await refresh();
    } catch {
      // error state keeps its meaning even after a failed action
    } finally {
      turnAbort.current = null;
      setBusy(false);
    }
  };

  const onTurn = () =>
    void run(async () => {
      const controller = new AbortController();
      turnAbort.current = controller;
      try {
        setLastTurn(await api.turn(props.sessionId, controller.signal));
        setTurnError("");
      } catch (error) {
        // A failed turn is a line in the feed with a retry, not a silent dead button.
        setTurnError(failureText(error, t));
      }
    });

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      // One rule for the whole screen: Ctrl/Cmd+Enter sends when there is
      // something to send, and continues the lesson when the field is empty.
      if (keyAction(event) !== "send") return;
      event.preventDefault();
      if (draft.trim() !== "") onSay();
      else if (!busy) onTurn();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const onStop = () => {
    turnAbort.current?.abort();
    turnAbort.current = null;
  };

  const onSay = () => {
    const text = draft.trim();
    if (text === "") return;
    void run(async () => {
      // The draft is let go only when the message is accepted: a dead
      // connection must not swallow what the learner typed (F1).
      await api.say(props.sessionId, text).catch((error: unknown) => {
        setSendError(failureText(error, t));
        throw error;
      });
      setSendError("");
      setDraft("");
      setComposerView("auto");
      try {
        setLastTurn(await api.turn(props.sessionId));
        setTurnError("");
      } catch (error) {
        setTurnError(failureText(error, t));
      }
    });
  };

  const onFile = (file: File | undefined): void => {
    if (file === undefined) return;
    setAttachError("");
    if (file.name.toLowerCase().endsWith(".pdf") || file.type === "application/pdf") {
      if (file.size > 20_000_000) {
        setAttachError(t("material.pdf_toolong"));
        return;
      }
      void file
        .arrayBuffer()
        .then((bytes) => run(async () => {
          await api.attachPdf(props.sessionId, file.name, bytes);
        }))
        .catch((error: unknown) => setAttachError(String(error instanceof Error ? error.message : error)));
      return;
    }
    // The server re-checks the cap and answers 413; the client warns earlier.
    if (file.size > 200_000) {
      setAttachError(t("material.toolong"));
      return;
    }
    void file
      .text()
      .then((text) => {
        if (text.trim() === "") {
          setAttachError(t("material.empty"));
          return;
        }
        return run(async () => {
          await api.material(props.sessionId, file.name, text);
        });
      })
      .catch((error: unknown) => setAttachError(String(error instanceof Error ? error.message : error)));
  };

  const onAnswer = (checkId: string, answer: number | string, meta?: { reasoning?: string; confidence?: number }) =>
    void run(async () => {
      setAnswerError("");
      try {
        await api.answer(props.sessionId, checkId, answer, meta);
      } catch (error) {
        // The check may stay open (an evaluator that babbles): say why, keep the input.
        setAnswerError(error instanceof Error ? error.message : String(error));
        return;
      }
      setLastTurn(await api.turn(props.sessionId));
    });

  const feedItems = screen.kind === "ready" ? toFeed(screen.events) : [];
  const awaiting = openCheckId(feedItems) !== null;
  /* Композер сворачивается только руками: открытая проверка больше не
     сворачивает поле — теперь она в нём и живёт, и прятать его смысла нет. */
  const composerFolded = !busy && composerView === "folded";
  /* Открытая проверка пристёгнута к полю ввода: панель ответа не уезжает
     за край ленты, а вопрос читается там же, где ставится ответ. */
  const openCheck =
    screen.kind === "ready" && !busy
      ? (feedItems.find((item) => item.kind === "check" && item.checkId === openCheckId(feedItems)) ?? null)
      : null;
  const expandComposer = (): void => {
    setComposerView("wide");
    // набросок никуда не денется: поле то же, просто было скрыто
    requestAnimationFrame(() => draftRef.current?.focus());
  };
  // проверка открылась или закрылась — состояние снова «auto»: новая сворачивает
  useEffect(() => {
    setComposerView("auto");
  }, [awaiting]);
  // новый вопрос открывается развёрнутым: свернутость принадлежит прошлому
  useEffect(() => {
    setDockFolded(false);
  }, [openCheck?.seq]);

  return (
    <div className="lesson view-in">
      {/* Not a <header>: inside a dialog that tag becomes a second banner landmark,
          and a banner means «header of the whole page» — this bar is one lesson's. */}
      <div className="lesson-head">
        <button className="btn-ghost" onClick={props.onBack}>
          {t("lesson.back")}
        </button>
        {/* The topic answers "which lesson is open"; the aim stays a card in the
            feed, where it never got clipped to a fragment of itself. */}
        {props.title !== null && <span className="lesson-topic">{props.title}</span>}
        <span className="phase">{screen.kind === "ready" ? t(`phase.${screen.lesson.phase}`) : ""}</span>
        {screen.kind === "ready" && screen.lesson.kind === "practice" && <PracticeBar sessionId={props.sessionId} t={t} />}
        {/* Мозг урока живёт в шапке, а не под полем ввода: строка ввода —
            только строка, а модель, уровень думания и цена хода —
            атрибуты урока, а не чата. */}
        {screen.kind === "ready" && (
          <div className="lesson-brain">
            <div className="usage" aria-live="polite">
              {lastTurn !== null && (
                <span
                  className="usage-line"
                  title={`${t("lesson.usage")}: ${lastTurn.usage.input} → ${lastTurn.usage.output}; ${lastTurn.source} · ${lastTurn.stop}`}
                >
                  {countK(lastTurn.usage.input)} / {countK(lastTurn.usage.output)}
                  {lastTurn.cost === null ? (
                    <span title={t("lesson.cost.unknown")}> · $–</span>
                  ) : (
                    <span title={t("lesson.cost.source")}>
                      {" · "}$
                      {(lastTurn.cost.in + lastTurn.cost.out).toLocaleString(undefined, { maximumFractionDigits: 4 })}
                    </span>
                  )}
                </span>
              )}
            </div>
            <DictateButton
              t={t}
              onText={(heard) => setDraft((current) => (current === "" ? heard : `${current} ${heard}`))}
            />
            <ModelPicker
              sessionId={props.sessionId}
              lesson={screen.lesson}
              t={t}
              onDone={() => {
                void refresh().catch(() => {});
              }}
            />
          </div>
        )}
      </div>
      {/* One main region per document — the map (docs/shell.md: a sheet is a layer over
          the home surface, not a second page). The lesson is a named region inside it. */}
      <section className="lesson-main" aria-label={t("lesson.region")} ref={mainRef}>
        {screen.kind === "loading" && <p className="state">{t("lesson.loading")}</p>}
        {screen.kind === "error" && (
          <p className="state state-error">
            {t("lesson.error")} <button onClick={() => void refresh().catch(() => {})}>{t("sessions.retry")}</button>
          </p>
        )}
        {screen.kind === "ready" && screen.events.length === 0 && (
          <>
            <p className="state">{t("lesson.empty")}</p>
            <button disabled={busy} onClick={onTurn}>
              {t("lesson.start")}
            </button>
          </>
        )}
        {screen.kind === "ready" && screen.truncated && (
          <p className="state feed-partial">
            <span>{t("feed.partial")}</span>
            <button className="btn-ghost" disabled={olderBusy} onClick={older}>
              {t("feed.older")}
            </button>
          </p>
        )}
        {screen.kind === "ready" && <CoverageLine coverage={screen.coverage} t={t} />}
        {screen.kind === "ready" && screen.events.length > 0 && (
          <LessonMap sessionId={props.sessionId} t={t} />
        )}
        {researchNote !== "" && (
          <p className="node-note" role="status">
            {researchNote}
          </p>
        )}
        {screen.kind === "ready" && (
          <div
            className="feed-selectable"
            onMouseUp={(event) => {
              // клик внутри самой панели — не новый выбор: иначе каждое нажатие
              // в поле сбрасывало бы скрытый ответ, и он снова рос двойнёй
              if (event.target instanceof HTMLElement && event.target.closest(".sidechat-panel") !== null) return;
              const text = (window.getSelection()?.toString() ?? "").trim();
              // тот же фрагмент вторично выбран — панель та же, ответ в ленте
              // остаётся скрытым; сбрасываем только на новом фрагменте
              if (text.length > 2 && text !== askQuote) {
                setAskQuote(text);
                setAskAnswered(null);
              }
            }}
          >
            <Feed
              hiddenSidechat={askAnswered}
              feed={feedItems}
              onAnswer={busy ? null : onAnswer}
              onContinue={onTurn}
              onDemoError={(title, message) => {
                setDraft(t("demo.error.report", { title, message }));
                requestAnimationFrame(() => draftRef.current?.focus());
              }}
              busy={busy}
              t={t}
            />
          </div>
        )}
        {screen.kind === "ready" && turnError !== "" && (
          <p className="feed-error" role="status">
            <span>
              {t("feed.error")}: {turnError}
            </span>
            <button onClick={onTurn}>{t("sessions.retry")}</button>
          </p>
        )}
        {sendError !== "" && (
          <p className="feed-error" role="status">
            <span>{sendError}</span>
          </p>
        )}
        {attachError !== "" && (
          <p className="feed-error" role="status">
            <span>{attachError}</span>
          </p>
        )}
        {screen.kind === "ready" && answerError !== "" && (
          <p className="feed-error" role="status">
            <span>
              {t("feed.answer.error")}: {answerError}
            </span>
          </p>
        )}
        {screen.kind === "ready" && askQuote !== null && (
          <SideChat
            sessionId={props.sessionId}
            quote={askQuote}
            t={t}
            onAnswered={(seq) => setAskAnswered(seq)}
            onClose={() => {
              setAskQuote(null);
              setAskAnswered(null);
            }}
            onCarried={() => {
              setAskQuote(null);
              setAskAnswered(null);
              void refresh().catch(() => {});
            }}
          />
        )}
      </section>
      <footer
        className={`composer${composerFolded ? " composer-folded" : ""}${openCheck !== null ? " composer-answer" : ""}`}
      >
        {openCheck !== null &&
          openCheck.kind === "check" && (
            <div className={`answer-dock${dockFolded ? " answer-dock-folded" : ""}`}>
              <div className="answer-dock-head">
                <span className="answer-dock-kind">{t(`check.purpose.${openCheck.purpose}`)}</span>
                <span className="answer-dock-prompt">{(openCheck.prompt.split("\n")[0] ?? "").replace(/`+/g, "")}</span>
                <button
                  type="button"
                  className="answer-dock-toggle"
                  aria-expanded={!dockFolded}
                  aria-label={t(dockFolded ? "check.dock.expand" : "check.dock.collapse")}
                  title={t(dockFolded ? "check.dock.expand" : "check.dock.collapse")}
                  onClick={() => setDockFolded((v) => !v)}
                >
                  <Icon name={dockFolded ? "down" : "up"} />
                </button>
              </div>
              <CheckCard
                key={openCheck.seq}
                as="div"
                docked
                item={openCheck}
                pathTitle={planTitleOf(feedItems, openCheck)}
                verdict={null}
                state="open"
                last
                busy={busy}
                onContinue={onTurn}
                t={t}
                onSubmit={(answer, meta) => onAnswer(openCheck.checkId, answer, meta)}
              />
            </div>
          )}
        {/* Значок — единственный, кто остаётся на экране: поле под ним не
            размонтируется, поэтому начатый набросок переживает сворачивание. */}
        {composerFolded && (
          <button
            type="button"
            className="composer-fold"
            aria-expanded={false}
            aria-label={draft.trim() === "" ? t("lesson.fold.expand") : t("lesson.fold.expand.draft")}
            title={t("lesson.placeholder")}
            onClick={expandComposer}
          >
            {/* значок рисует действие: панель раскрывается вверх */}
            <Icon name="up" />
            {draft.trim() !== "" && <span className="composer-fold-dot" />}
          </button>
        )}
        <div className="composer-chips composer-tabs">
          {screen.kind === "ready" && screen.events.length > 0 && !busy && (
            <button className="btn-ghost" onClick={onTurn}>
              {t("lesson.turn")}
            </button>
          )}
          {screen.kind === "ready" && !busy && (
            <button className="btn-ghost" onClick={onResearch}>
              {t("lesson.research")}
            </button>
          )}
          {busy && (
            <button className="btn-primary btn-sm" onClick={onStop}>
              {t("lesson.stop")}
            </button>
          )}
          <input
            ref={fileRef}
            type="file"
            accept=".txt,.md,.pdf,text/plain,application/pdf"
            className="visually-hidden"
            aria-label={t("lesson.attach")}
            onChange={(event) => {
              onFile(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
          <button className="btn-ghost" disabled={busy} onClick={() => fileRef.current?.click()}>
            {t("lesson.attach")}
          </button>
          {screen.kind === "ready" && screen.events.some((event) => event.type === "material") && !busy && (
            <button
              className="btn-ghost"
              onClick={() => {
                void api.extract(props.sessionId).catch(() => undefined);
              }}
            >
              {t("lesson.extract")}
            </button>
          )}
          <ConflictForm sessionId={props.sessionId} t={t} onRaised={() => void refresh()} />
          <button
            type="button"
            className="btn-ghost composer-collapse"
            aria-expanded
            aria-label={t("lesson.fold.collapse")}
            title={t("lesson.fold.collapse")}
            onClick={() => setComposerView("folded")}
          >
            <Icon name="down" />
          </button>
        </div>
        {/* Письменная строка, а не пилюля: правило внизу ленты, сериф,
            отправка — глагол, а не кнопка. */}
        <div className="composer-line">
          <textarea
            ref={draftRef}
            aria-label={t(awaiting ? "lesson.placeholder.short" : "lesson.placeholder")}
            value={draft}
            placeholder={t(awaiting ? "lesson.placeholder.short" : "lesson.placeholder")}
            rows={1}
            onChange={(event) => {
              setDraft(event.target.value);
              // a field that grows with the sentence, up to four lines, then scrolls
              const box = event.currentTarget;
              box.style.height = "auto";
              box.style.height = `${Math.min(box.scrollHeight, 96)}px`;
            }}
            onKeyDown={(event) => {
              // the reference's contract: Enter answers, Shift+Enter breathes
              if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              onSay();
            }}
          />
          <button
            className="composer-send"
            disabled={busy || draft.trim() === ""}
            onClick={onSay}
            aria-label={t("lesson.send")}
            title={t("hint.send")}
            data-hint={t("hint.send")}
          >
            <Icon name="send" />
          </button>
        </div>
      </footer>
    </div>
  );
}

function Feed(props: {
  feed: FeedItem[];
  /** запись side-chat, которая сейчас открыта в своей панели: в ленте она дубль */
  hiddenSidechat: number | null;
  /** ошибка исполнения демо уходит учителю черновиком в композер */
  onDemoError: (title: string, message: string) => void;
  onAnswer: ((checkId: string, answer: number | string, meta?: { reasoning?: string; confidence?: number }) => void) | null;
  /** the graded card offers «→ continue» only where the lesson actually waits */
  onContinue: () => void;
  busy: boolean;
  t: (key: string, vars?: Record<string, string>) => string;
}): React.ReactElement {
  // Words the learner wrote as reasoning live under the card they were about.
  const claimed = new Set(
    props.feed.flatMap((item) => (item.kind === "verdict" && item.reasoningSeq !== null ? [item.reasoningSeq] : [])),
  );
  return (
    <ol className="feed">
      {props.feed.map((item, index) => {
        if (item.kind === "phase") {
          // Шов фазы в ленте, как в референсе: пунктирная линия и метка.
          // «start» — начало транскрипта, шов не нужен.
          if (item.phase === "start") return null;
          return (
            <li key={`ph${item.seq}`} className="phase-divider" aria-hidden="true">
              <span>{props.t(`phase.${item.phase}`)}</span>
            </li>
          );
        }
        if (item.kind === "demo") {
          return <DemoCard key={item.seq} item={item} t={props.t} onReportError={props.onDemoError} />;
        }
        if (item.kind === "say") {
          if (item.actor === "learner" && claimed.has(item.seq)) return null;
          return (
            <li key={item.seq} className={`say say-${item.actor}`}>
              <MathText text={item.text} />
            </li>
          );
        }
        if (item.kind === "aim") {
          return (
            <li key={item.seq} className="aim-card">
              <span>
                <b>{props.t("feed.aim")}</b>: {item.aim}
              </span>
              <span>
                {props.t("feed.ready")}: <MathText text={item.ready} />
              </span>
            </li>
          );
        }
        if (item.kind === "thinking") {
          return (
            // the feed is a real <ol>: every entry is an <li>, or a screen reader
            // counts the list wrong around it
            <li key={item.seq}>
              <details className="thinking">
                <summary>{props.t("feed.thinking")}</summary>
                <pre className="thinking-text">{item.text}</pre>
              </details>
            </li>
          );
        }
        if (item.kind === "cards_added") {
          return (
            <li key={`c${item.seq}`} className="node-note">
              {props.t("feed.cards")}: {item.created}
              {item.skipped > 0 ? ` · ${props.t("feed.cards.skipped")} ${item.skipped}` : ""}
            </li>
          );
        }
        if (item.kind === "unknown") {
          // Never a shout: an unmapped event is a quiet line, and it keeps its
          // type so the sheet can be read against the server log.
          return (
            <li key={`u${item.seq}`} className="system-note">
              {props.t("feed.unknown")}: <code>{item.type}</code>
            </li>
          );
        }
        if (item.kind === "job") {
          return (
            <li key={item.seq} className="system-note">
              {props.t("feed.job")}: {item.instruction}
            </li>
          );
        }
        if (item.kind === "trace") {
          // Сырые события инструментов не засоряют ленту: подряд идущие —
          // один свёрнутый блок. Данные остаются в ленте и раскрываются.
          if (index > 0 && props.feed[index - 1]?.kind === "trace") return null;
          let end = index;
          while (end + 1 < props.feed.length && props.feed[end + 1]?.kind === "trace") end += 1;
          const traces = props.feed.slice(index, end + 1) as Extract<FeedItem, { kind: "trace" }>[];
          return (
            <li key={`t${item.seq}`}>
              <details className="trace-group">
                <summary>
                  {props.t("feed.trace")}
                  {traces.length > 1 ? ` · ${traces.length}` : ""}
                </summary>
                <div className="trace-lines">
                  {traces.map((tr) => (
                    <p key={tr.seq} className="trace-line">
                      <code>{tr.tool}</code>
                      {tr.note !== "" && <span> · {tr.note}</span>}
                    </p>
                  ))}
                </div>
              </details>
            </li>
          );
        }
        if (item.kind === "contradiction") {
          return (
            <li key={item.seq} className={item.resolved ? "conflict-note conflict-settled" : "conflict-note"}>
              {/* The reason is the line: a conflict without its reason is a decoration
                 on the map, and the transcript is where the dispute actually lives. */}
              <strong>{props.t(item.resolved ? "feed.contradiction.resolved" : "feed.contradiction")}</strong>{" "}
              {item.between[0]} ↔ {item.between[1]}
              {item.why !== "" && <span className="conflict-why"> — {item.why}</span>}
            </li>
          );
        }
        if (item.kind === "material") {
          return (
            <li key={item.seq} className="material-note">
              <details>
                <summary>
                  {props.t("feed.material")}: {item.name} · {item.chars}
                </summary>
                <pre className="material-preview">{item.preview}</pre>
              </details>
            </li>
          );
        }
        if (item.kind === "node") {
          return (
            <li key={item.seq} className="node-note">
              {props.t("feed.node.born")}: {item.title}
            </li>
          );
        }
        if (item.kind === "plan") {
          // живой только последний план: прежние версии — черновики пути
          if (props.feed.some((later) => later.kind === "plan" && later.seq > item.seq)) {
            return <li key={item.seq} hidden />;
          }
          return <PlanBlock key={item.seq} plan={item} statuses={planStatuses(props.feed, item.seq)} states={planNodeStates(props.feed)} t={props.t} />;
        }
        if (item.kind === "chain") {
          return (
            <li key={item.seq} className="chain-note">
              <span className="chain-cap">{props.t("feed.chain")}</span>{" "}
              <span className="chain-form">{item.premises.join(" ∧ ")} ⟹ {item.conclusion}</span>
              {item.note !== "" && <span className="chain-why"> — {item.note}</span>}
            </li>
          );
        }
        if (item.kind === "extract") {
          return (
            <li key={item.seq} className="node-note">
              {props.t("feed.extract.done", { nodes: String(item.nodes), chains: String(item.chains) })}
            </li>
          );
        }
        if (item.kind === "check") {
          const settled = props.feed.find((other) => other.kind === "verdict" && other.checkId === item.checkId);
          // the next-step button belongs to the frontier of the lesson, not to
          // every graded card behind it
          const atEnd = props.feed.slice(index + 1).every((later) => later.kind !== "check");
          /* Открытая проверка живёт внизу, в поле ввода: панель ответа не
             должна уезжать за край экрана, а в ленте остаётся строка о том,
             куда смотреть, и чип шага. Оценённая карточка возвращается сюда
             целиком — её перечитывают, а не на неё отвечают. */
          if (props.onAnswer !== null && checkState(props.feed, item.checkId) === "open") {
            const title = planTitleOf(props.feed, item);
            return (
              <li key={item.seq} className="check check-docked">
                {title !== null && <span className="check-path">{props.t("check.path", { title })}</span>}
                <span className="check-kind">{props.t(`check.purpose.${item.purpose}`)}</span>
                <span className="check-docked-hint">{props.t("check.docked")}</span>
              </li>
            );
          }
          const frontier =
            item.purpose === "probe" &&
            !props.feed.slice(index + 1).some((later) => later.kind === "check" && later.purpose === "probe") ? (
              <FrontierBlock key={`frontier-${item.seq}`} rows={probeRows(props.feed)} t={props.t} />
            ) : null;
          return (
            <Fragment key={item.seq}>
            <CheckCard
              item={item}
              pathTitle={planTitleOf(props.feed, item)}
              verdict={settled?.kind === "verdict" ? settled : null}
              state={props.onAnswer === null ? "history" : checkState(props.feed, item.checkId)}
              last={atEnd}
              busy={props.busy}
              onContinue={props.onContinue}
              t={props.t}
              onSubmit={(answer, meta) => props.onAnswer?.(item.checkId, answer, meta)}
            />
            {frontier}
            </Fragment>
          );
        }
        if (item.kind === "sidechat") {
          if (item.seq === props.hiddenSidechat) return null;
          return (
            <li key={item.seq} className="sidechat-note">
              <span className="tag">{props.t("sidechat.title")}</span>
              <q className="sidechat-quote">
                <MathText text={item.quote} />
              </q>
              <p className="sidechat-question">{item.question}</p>
              <p className="sidechat-answer">
                <MathText text={item.answer} />
              </p>
            </li>
          );
        }
        if (item.kind === "verdict") {
          /* A verdict is not a line of its own: it is the outcome of an answer,
             and it is read where the choice was made — on the card. */
          return null;
        }
        /* Every kind above has its own shape; what is left is a refusal. Its name
           comes from the dictionary, the reason from the server — the lib must not
           invent screen text on the way. */
        return (
          <li key={item.seq} className={`system-note${item.reason.includes("fail") ? " is-fail" : ""}`}>
            {props.t(`feed.refused.${item.reason}`)}
            {item.why !== "" && <span className="refusal-why"> — {item.why}</span>}
          </li>
        );
      })}
    </ol>
  );
}

// ── путь урока ─────────────────────────────────────────────────────────────
// Прогресс нигде не хранится: visited/current выводятся из ленты — из того,
// узлы каких проверок учитель тегнул plan_node (методика C-19).

function planStatuses(feed: readonly FeedItem[], planSeq: number): Map<string, "current" | "visited"> {
  const tags: string[] = [];
  for (const item of feed) if (item.kind === "check" && item.seq > planSeq && item.planNode !== "") tags.push(item.planNode);
  const statuses = new Map<string, "current" | "visited">();
  for (const tag of tags.slice(0, -1)) statuses.set(tag, "visited");
  const lastTag = tags[tags.length - 1];
  if (lastTag !== undefined) statuses.set(lastTag, "current");
  return statuses;
}

function planTitleOf(feed: readonly FeedItem[], item: Extract<FeedItem, { kind: "check" }>): string | null {
  if (item.planNode === "") return null;
  const plan = [...feed].reverse().find((other) => other.kind === "plan" && other.seq < item.seq);
  if (plan === undefined || plan.kind !== "plan") return null;
  return plan.nodes.find((node) => node.id === item.planNode)?.title ?? item.planNode;
}

/** Слоистая диаграмма пути: слой за слоем, предпосылки над зависимыми. */
/** Где кончается понимание. Строится только по оценённым пробам: строка на
 * каждый вопрос, пометка «держишь / не держишь» и линия перед первым проломом.
 * Слово учителя границу не рисует — только вердикт сервера. */
function FrontierBlock(props: { rows: ProbeRow[]; t: (key: string, params?: Record<string, string>) => string }): React.ReactElement | null {
  const rows = props.rows;
  if (rows.length === 0) return null;
  const found = probeBoundary(rows);
  const at = found === -1 ? rows.length : found;
  return (
    <li className="frontier">
      <span className="frontier-title">{props.t("frontier.title")}</span>
      <span className="frontier-list" role="list">
        {rows.map((row, i) => (
          <Fragment key={row.checkId}>
            {i === at && at < rows.length && <span className="frontier-line" aria-hidden="true" />}
            <span className={`frontier-row${row.held ? " frontier-held" : " frontier-miss"}`} role="listitem">
              <span className="frontier-mark" aria-hidden="true">
                {row.held ? "✓" : "✗"}
              </span>
              <span className="frontier-prompt">
                <MathText text={row.prompt} />
              </span>
              <span className="frontier-state">{props.t(row.held ? "frontier.held" : "frontier.miss")}</span>
            </span>
          </Fragment>
        ))}
      </span>
    </li>
  );
}

/** Дерево пути: слои зависимостей и настоящие связи. Узлы — живой текст
 * (его читают экраном и лупой), связи — декоративный SVG под ними, поэтому
 * линия не несёт смысл, которого нет в подписи узла. Координаты берутся из
 * свёрстанного расположения: считаем после раскладки и пересчитываем на
 * каждое изменение ширины, иначе линия разъезжается с узлом. */
type PlanEdge = { key: string; d: string; broken: boolean };

function PlanBlock(props: {
  plan: Extract<FeedItem, { kind: "plan" }>;
  statuses: ReadonlyMap<string, "current" | "visited">;
  states: ReadonlyMap<string, PlanNodeState>;
  t: (key: string, vars?: Record<string, string>) => string;
}): React.ReactElement {
  const depth = new Map<string, number>();
  for (const node of props.plan.nodes) depth.set(node.id, 0);
  for (let pass = 0; pass <= props.plan.nodes.length; pass += 1) {
    let moved = false;
    for (const [from, to] of props.plan.edges) {
      const d = (depth.get(from) ?? 0) + 1;
      if (d > (depth.get(to) ?? 0)) {
        depth.set(to, d);
        moved = true;
      }
    }
    if (!moved) break;
  }
  const rows = new Map<number, typeof props.plan.nodes>();
  for (const node of props.plan.nodes) {
    const d = depth.get(node.id) ?? 0;
    rows.set(d, [...(rows.get(d) ?? []), node]);
  }

  const wrap = useRef<HTMLDivElement>(null);
  const boxes = useRef(new Map<string, HTMLSpanElement>());
  const [wiring, setWiring] = useState<{ w: number; h: number; edges: PlanEdge[] }>({ w: 0, h: 0, edges: [] });

  useLayoutEffect(() => {
    const host = wrap.current;
    if (host === null) return;
    const measure = (): void => {
      const frame = host.getBoundingClientRect();
      const anchor = (id: string): { top: number; bottom: number; cx: number } | null => {
        const el = boxes.current.get(id);
        if (el === undefined) return null;
        const r = el.getBoundingClientRect();
        return { top: r.top - frame.top, bottom: r.bottom - frame.top, cx: r.left - frame.left + r.width / 2 };
      };
      const edges: PlanEdge[] = [];
      for (const [from, to] of props.plan.edges) {
        const a = anchor(from);
        const b = anchor(to);
        if (a === null || b === null) continue;
        const fall = Math.max(Math.abs(b.top - a.bottom) * 0.5, 8);
        edges.push({
          key: `${from}->${to}`,
          d: `M ${a.cx.toFixed(1)} ${a.bottom.toFixed(1)} C ${a.cx.toFixed(1)} ${(a.bottom + fall).toFixed(1)}, ${b.cx.toFixed(1)} ${(b.top - fall).toFixed(1)}, ${b.cx.toFixed(1)} ${b.top.toFixed(1)}`,
          broken: props.states.get(from) === "miss",
        });
      }
      setWiring((prev) =>
        prev.w === frame.width && prev.h === frame.height && prev.edges.length === edges.length && prev.edges.every((e, i) => e.d === edges[i]?.d)
          ? prev
          : { w: frame.width, h: frame.height, edges },
      );
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(host);
    return () => watch.disconnect();
  }, [props.plan, props.states]);

  return (
    <li className="plan-block">
      <p className="plan-cap">{props.t("plan.cap", { v: String(props.plan.version) })}</p>
      <span className="plan-legend" role="list">
        {(["held", "miss", "untouched"] as const).map((state) => (
          <span key={state} className={`plan-legend-chip p-${state}`} role="listitem">
            {props.t(`plan.state.${state}`)}
          </span>
        ))}
      </span>
      <div className="plan-tree" ref={wrap}>
        <svg className="plan-edges" width={wiring.w} height={wiring.h} viewBox={`0 0 ${Math.max(wiring.w, 1)} ${Math.max(wiring.h, 1)}`} aria-hidden="true">
          {wiring.edges.map((edge) => (
            <path key={edge.key} d={edge.d} className={edge.broken ? "plan-edge plan-edge-broken" : "plan-edge"} fill="none" />
          ))}
        </svg>
        {[...rows.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([d, list]) => (
            <div key={d} className="plan-layer">
              <div className="plan-row">
                {list.map((node) => {
                  const state = props.states.get(node.id) ?? "untouched";
                  const current = props.statuses.get(node.id) === "current";
                  return (
                    <span
                      key={node.id}
                      className={`plan-node p-${state}${current ? " p-current" : ""}`}
                      title={node.summary}
                      ref={(el) => {
                        if (el === null) boxes.current.delete(node.id);
                        else boxes.current.set(node.id, el);
                      }}
                    >
                      <span className="plan-node-title">{node.title}</span>
                      <span className="plan-node-state">{props.t(`plan.state.${state}`)}</span>
                    </span>
                  );
                })}
              </div>
            </div>
          ))}
      </div>
    </li>
  );
}

/** Демо учителя: однофайловый HTML в песочном iframe, как в референсе.
 * Мост инжектится в документ: ResizeObserver подгоняет высоту кадра,
 * window.onerror всплывает в чип ошибки — её можно отправить учителю.
 * Качество без headless-проверки держит только этот цикл исправления. */
const DEMO_BRIDGE = `<script>
window.__lthBridge=1;
new ResizeObserver(function(){parent.postMessage({type:'demo-resize',height:document.body?document.body.scrollHeight:document.documentElement.scrollHeight},'*')}).observe(document.documentElement);
window.onerror=function(m){parent.postMessage({type:'demo-error',message:String(m)},'*')};
</script>`;

function DemoCard(props: {
  item: Extract<FeedItem, { kind: "demo" }>;
  onReportError: (title: string, message: string) => void;
  t: (key: string, vars?: Record<string, string>) => string;
}): React.ReactElement {
  const [height, setHeight] = useState(320);
  const [error, setError] = useState("");
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow) return;
      const data = event.data as { type?: string; height?: number; message?: string } | null;
      if (data?.type === "demo-resize" && typeof data.height === "number") setHeight(Math.min(1200, Math.max(120, data.height)));
      if (data?.type === "demo-error" && typeof data.message === "string") setError(data.message);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
  const srcDoc = props.item.html.includes("</body>") ? props.item.html.replace("</body>", `${DEMO_BRIDGE}</body>`) : props.item.html + DEMO_BRIDGE;
  return (
    <li key={props.item.seq} className="demo-card">
      <div className="demo-head">
        <span className="demo-title">{props.item.title}</span>
        <button type="button" className="demo-download" onClick={() => {
          const url = URL.createObjectURL(new Blob([props.item.html], { type: "text/html" }));
          const a = document.createElement("a");
          a.href = url; a.download = "demo.html"; a.click();
          URL.revokeObjectURL(url);
        }}>
          {props.t("demo.download")}
        </button>
      </div>
      <iframe ref={frameRef} title={props.item.title} sandbox="allow-scripts" scrolling="no" srcDoc={srcDoc} style={{ height }} />
      {error !== "" && (
        <div className="demo-error" role="alert">
          <span>{props.t("demo.error", { message: error })}</span>
          <button type="button" onClick={() => props.onReportError(props.item.title, error)}>
            {props.t("demo.error.send")}
          </button>
        </div>
      )}
    </li>
  );
}

/** The answer is more than the verdict: the learner says how sure they were
 * and how they reasoned — the raw material of wave 4 calibration. */
function CheckCard(props: {
  item: Extract<FeedItem, { kind: "check" }>;
  /** Название шага пути, про который этот вопрос (null — вопрос вне пути). */
  pathTitle: string | null;
  /** The verdict for this check, when it has already been graded: the card
   * reads the graded picture from the transcript, so a restart shows it too. */
  verdict: Extract<FeedItem, { kind: "verdict" }> | null;
  /** open — an answer form; graded — the outcome of an answer; history — a
   * question that never got one (it stays readable, but it takes no input). */
  state: "open" | "graded" | "history";
  /** this card is the frontier: «→ continue» rides only on the last graded one */
  last: boolean;
  busy: boolean;
  onContinue: () => void;
  t: (key: string, vars?: Record<string, string>) => string;
  onSubmit: (answer: number | string, meta?: { reasoning?: string; confidence?: number }) => void;
  /** чем карточка стоит: в ленте — <li>, в пристегнутой панели — <div> */
  as?: "li" | "div";
  docked?: boolean;
}): React.ReactElement {
  const [picked, setPicked] = useState<number | null>(null);
  const [text, setText] = useState("");
  /* 0 — «не отправлять»: про свою уверенность молчат, и в вердикт тогда
     не летит ничего; дальше шаг в 1%, до ста */
  const [percent, setPercent] = useState(0);
  const [reasoning, setReasoning] = useState("");
  const interactive = props.state === "open";
  const graded = props.state === "graded" ? props.verdict : null;
  /* Карточка стоит то в ленте (<li> списка), то в панели ответа (<div>), и
     разметка обязана соответствовать месту: <li> вне списка — поломка списка. */
  const Root = props.as ?? "li";
  const meta = () => ({
    // уверенность уезжает тем же процентом, что человек выставил: число на
    // экране и число в калибровке — одно и то же число
    ...(percent === 0 ? {} : { confidence: percent }),
    ...(reasoning.trim() !== "" ? { reasoning: reasoning.trim() } : {}),
  });
  const sendReady = (props.item.free ? text.trim() !== "" : picked !== null) && interactive;
  /* A graded card answers back: green is the key, red is what was picked, the
     rest fades. The learner must see the outcome without opening anything. */
  const mark = (index: number): { cls: string; glyph: string; note: string | null } => {
    if (graded === null) return { cls: "option", glyph: "", note: null };
    const chosen = typeof graded.answer === "number" ? graded.answer : null;
    if (chosen === index) {
      return chosen === graded.correct
        ? { cls: "option option-right", glyph: "✓", note: props.t("check.pick.right") }
        : { cls: "option option-wrong", glyph: "✗", note: props.t("check.pick.wrong") };
    }
    if (graded.correct === index) return { cls: "option option-right", glyph: "✓", note: props.t("check.key") };
    return { cls: "option option-pale", glyph: "", note: null };
  };
  const settled = graded !== null || props.state === "history";
  const row = (option: string, index: number): React.ReactElement => {
    const m = mark(index);
    const body = (
      <>
        <span className="option-letter" aria-hidden="true">
          {String.fromCharCode(65 + index)}
        </span>
        {m.glyph === "" ? null : (
          <span className="option-mark" aria-hidden="true">
            {m.glyph}
          </span>
        )}
        {m.note === null ? null : <span className="visually-hidden">{m.note}</span>}
        <MathText text={option} />
      </>
    );
    return settled ? (
      <p key={index} className={m.cls}>
        {body}
      </p>
    ) : (
      <button
        key={index}
        ref={(el) => {
          optionRefs.current[index] = el;
        }}
        className={picked === index ? "option option-on" : "option"}
        role="radio"
        aria-checked={picked === index}
        /* Один Tab на весь список: как в радио-группе, иначе четыре варианта
           четырьмя остановками вырывают фокус из ответа наружу. */
        tabIndex={picked === null ? (index === 0 ? 0 : -1) : picked === index ? 0 : -1}
        onClick={() => {
          setPicked(index);
          optionRefs.current[index]?.focus();
        }}
      >
        {body}
      </button>
    );
  };
  /* Стрелки выбирают вариант, а не только водят фокус: так уведенный выбор
     остаётся видимым и отправляется по кнопке, а не по нажатию стрелки.
     Home/End — первый и последний. Группу останавливаем здесь же: стрелки
     принадлежит ещё и шторке, и оба слушателя не должны тянуть один удар. */
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const moveOption = (step: number | "first" | "last"): void => {
    const total = props.item.options.length;
    if (total === 0) return;
    /* Считаем от того варианта, на котором стоит фокус, а не от выбранного:
       фокус уже на первом, и стрелка вниз обязана уехать на второй, а не
       «подтвердить» первый. Без выбора первым шагом становится тот, куда
       указала стрелка. */
    const focused = optionRefs.current.findIndex((el) => el !== null && el === document.activeElement);
    const from = focused >= 0 ? focused : (picked ?? -1);
    const next = step === "first" ? 0 : step === "last" ? total - 1 : (from + step + total) % total;
    setPicked(next);
    optionRefs.current[next]?.focus();
  };
  const onOptionsKey = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const key = event.key;
    if (key === "ArrowDown" || key === "ArrowRight") moveOption(1);
    else if (key === "ArrowUp" || key === "ArrowLeft") moveOption(-1);
    else if (key === "Home") moveOption("first");
    else if (key === "End") moveOption("last");
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const send = (): void => {
    const answer = props.item.free ? text.trim() : picked;
    if (answer === null || answer === "") return;
    const m = meta();
    props.onSubmit(answer, Object.keys(m).length > 0 ? m : undefined);
  };
  return (
    <Root
      className={`check${graded !== null ? ` check-${graded.verdict}` : ""}${props.state === "history" ? " check-history" : ""}${props.docked === true ? " check-docked-panel" : ""}`}
    >
      <div className="check-head">
        {/* the settled card changes its own name: «Проверка» was a door,
            «Завершено» is the outcome standing in the same place */}
        {props.pathTitle !== null && (
          <span className="check-path">{props.t("check.path", { title: props.pathTitle })}</span>
        )}
        <span className="check-kind">{graded !== null ? props.t("check.done") : props.t(`check.purpose.${props.item.purpose}`)}</span>
        {graded !== null && (
          <span className={`check-outcome outcome-${graded.verdict}`}>{props.t(`verdict.${graded.verdict}`)}</span>
        )}
      </div>
      <p className="check-prompt">
        <MathText text={props.item.prompt} />
      </p>
      {/* the learner's own words read as a quote under the question, the way the
          reference puts them: upright, ruled from the left, never as the teacher's */}
      {graded !== null &&
        props.item.free &&
        typeof graded.answer === "string" &&
        graded.answer !== "unknown" &&
        graded.answer !== "pass" && (
          <figure className="thinking-quote">
            <figcaption>{props.t("check.answer.label")}</figcaption>
            <MathText text={graded.answer} />
          </figure>
        )}
      {props.item.free ? (
        graded === null && props.state === "open" ? (
          <textarea
            className="free-answer"
            value={text}
            rows={4}
            placeholder={props.t("lesson.answer.free")}
            onChange={(event) => setText(event.target.value)}
          />
        ) : null
      ) : (
        <div
          className={settled ? "options options-settled" : "options"}
          role={settled ? "group" : "radiogroup"}
          aria-label={props.item.prompt}
          onKeyDown={settled ? undefined : onOptionsKey}
        >
          {props.item.options.map(row)}
        </div>
      )}
      {graded !== null ? (
        <>
          {graded.reasoning !== "" && (
            <details className="check-thinking">
              <summary>{props.t("check.thinking")}</summary>
              <MathText text={graded.reasoning} />
            </details>
          )}
          {graded.why !== "" && (
            <p className="check-why">
              <MathText text={graded.why} />
            </p>
          )}
          {/* the reference is written before the question and shown in full:
              a folded model solution is a hint someone has to remember to open */}
          {graded.reference !== "" && (
            <section className="check-solution">
              <p className="section-label">{props.t("verdict.reference")}</p>
              <div className="solution-body">
                <MathText text={graded.reference} />
              </div>
            </section>
          )}
          {graded.confidence > 0 && (
            <div className="confidence-read">
              <span
                className="confidence-bar"
                role="img"
                aria-label={`${props.t("lesson.confidence")} ${graded.confidence}%`}
              >
                <span className="confidence-fill" style={{ width: `${graded.confidence}%` }} />
              </span>
              <output>{graded.confidence}%</output>
            </div>
          )}
          {/* every number the card knows, in one plain table — the verdict
              must be checkable against what actually went in */}
          <section className="check-meta">
            <p className="section-label">{props.t("check.metadata")}</p>
            <dl className="meta-table">
              <div>
                <dt>{props.t("check.mode")}</dt>
                <dd>{props.item.free ? props.t("check.mode.free") : props.t("check.mode.choice")}</dd>
              </div>
              {typeof graded.answer === "number" && (
                <div>
                  <dt>{props.t("check.answered")}</dt>
                  <dd>{props.item.options[graded.answer] ?? String(graded.answer)}</dd>
                </div>
              )}
              {typeof graded.answer === "number" && graded.correct !== null && (
                <div>
                  <dt>{props.t("check.keyline")}</dt>
                  <dd>{props.item.options[graded.correct] ?? "—"}</dd>
                </div>
              )}
              <div>
                <dt>{props.t("check.outcome")}</dt>
                <dd className={`meta-verdict outcome-${graded.verdict}`}>{props.t(`verdict.${graded.verdict}`)}</dd>
              </div>
              {graded.confidence > 0 && (
                <div>
                  <dt>{props.t("lesson.confidence")}</dt>
                  <dd>{graded.confidence}%</dd>
                </div>
              )}
            </dl>
          </section>
          {props.last && (
            <button className="check-next" disabled={props.busy} onClick={props.onContinue}>
              <span aria-hidden="true">→</span> {props.t("check.continue")}
            </button>
          )}
        </>
      ) : props.state === "history" ? (
        <p className="check-stale">{props.t("check.stale")}</p>
      ) : (
        <div className="thinking-box">
          <span className="thinking-label">{props.t("check.thinking.box")}</span>
          <textarea
            className="thinking-input"
            rows={3}
            placeholder={props.t("check.thinking.hint")}
            value={reasoning}
            onChange={(event) => setReasoning(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.stopPropagation();
              if (event.shiftKey || event.nativeEvent.isComposing) return;
              event.preventDefault();
              if (sendReady) send();
            }}
          />
          <div className="thinking-row">
            <label className="confidence confidence-mini">
              <span>{props.t("lesson.confidence")}</span>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={percent}
                onChange={(event) => setPercent(Number(event.target.value))}
              />
              <output aria-live="polite">{percent === 0 ? props.t("lesson.confidence.none") : `${percent}%`}</output>
            </label>
            <span className="thinking-keys">{props.t("check.thinking.keys")}</span>
            <span className="thinking-actions">
              <button className="btn-ghost" onClick={() => props.onSubmit("unknown")}>
                {props.t("lesson.answer.unknown")}
              </button>
              <button className="btn-ghost" onClick={() => props.onSubmit("pass")}>
                {props.t("lesson.answer.pass")}
              </button>
              <button className="btn-primary" disabled={!sendReady} onClick={send}>
                {props.t("lesson.answer.send")}
              </button>
            </span>
          </div>
        </div>
      )}
    </Root>
  );
}

/** Side-chat panel: the fragment is fixed, the question is one line, the
 * answer may be carried into the lesson line — or dropped without a trace. */
function SideChat(props: {
  sessionId: string;
  quote: string;
  t: (key: string) => string;
  onClose: () => void;
  onCarried: () => void;
  /** куда смотрит лента, чтобы скрыть дубль этого ответа, пока панель открыта */
  onAnswered: (seq: number) => void;
}): React.ReactElement {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<{ seq: number; text: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  // The person just selected a fragment and asked about it: the panel opens in
  // view, with the caret in the question. Programmatic focus on an explicit
  // action — not autoFocus, which fires on every remount.
  useEffect(() => {
    panel.current?.scrollIntoView({ block: "nearest" });
    input.current?.focus();
  }, []);
  const ask = (): void => {
    if (question.trim() === "" || busy) return;
    setBusy(true);
    setError("");
    api
      .sidechat(props.sessionId, props.quote, question.trim())
      .then((r) => {
        setAnswer({ seq: r.seq, text: r.answer });
        props.onAnswered(r.seq);
      })
      .catch((error: unknown) => setError(failureText(error, props.t)))
      .finally(() => setBusy(false));
  };
  return (
    <aside className="sidechat-panel" aria-label={props.t("sidechat.title")} ref={panel}>
      <p className="sidechat-quote">
        <MathText text={props.quote} />
      </p>
      <input
        ref={input}
        value={question}
        placeholder={props.t("sidechat.question")}
        disabled={busy || answer !== null}
        onChange={(event) => setQuestion(event.target.value)}
        onKeyDown={(event) => event.key === "Enter" && ask()}
      />
      {error !== "" && <p className="state-error">{error}</p>}
      {answer !== null ? (
        <>
          <p className="sidechat-answer">
            <MathText text={answer.text} />
          </p>
          <div className="check-actions">
            <button
              disabled={busy}
              onClick={() => {
                setBusy(true);
                api
                  .carrySidechat(props.sessionId, answer.seq)
                  .then(props.onCarried)
                  .catch((error: unknown) => setError(failureText(error, props.t)))
                  .finally(() => setBusy(false));
              }}
            >
              {props.t("sidechat.carry")}
            </button>
            <button onClick={props.onClose}>{props.t("sidechat.close")}</button>
          </div>
        </>
      ) : (
        <div className="check-actions">
          <button disabled={busy || question.trim() === ""} onClick={ask}>
            {props.t("sidechat.ask")}
          </button>
          <button onClick={props.onClose}>{props.t("sidechat.close")}</button>
        </div>
      )}
    </aside>
  );
}

/** Per-lesson model and thinking level. The model list is the provider's;
 * if it cannot be read, the picker says so instead of pretending empty. */
/** The list of brains: every provider preset with the price its own config
 * names, searchable; with no presets saved, the endpoint's model list answers.
 * Picking a preset moves the lesson onto that endpoint — the price line then
 * comes from that preset too, never from a neighbour's numbers. */
export function ModelMenu(props: {
  model: string | null;
  preset: string | null;
  onPick: (model: string | null, preset: string | null) => void;
  t: (key: string) => string;
  disabled?: boolean;
}): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [failed, setFailed] = useState(false);
  const [presets, setPresets] = useState<PresetView[] | null>(null);
  const [names, setNames] = useState<string[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const load = (): void => {
    setFailed(false);
    void Promise.all([api.providers().catch(() => null), api.models().catch(() => null)]).then(([p, m]) => {
      if (p === null && m === null) {
        setFailed(true);
        return;
      }
      setPresets(p?.presets ?? []);
      setActiveId(p?.active ?? null);
      setNames(m?.models ?? []);
    });
  };
  // loaded on mount, not on first open: the chip shows the preset's name,
  // and that name is the answer to «which brain is this lesson on»
  useEffect(load, []);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent): void => {
      if (box.current !== null && !box.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  const chosen = presets?.find((preset) => preset.id === props.preset) ?? null;
  /* лицо чипа — всегда настоящий мозг: активный пресет из настроек, когда
     урок не выбирал свой; «как в настройках» читалось заглушкой в витрине */
  const label =
    chosen?.name ?? props.model ?? presets?.find((preset) => preset.id === activeId)?.name ?? props.t("lesson.model.default");
  const needle = query.trim().toLowerCase();
  const visible = (presets ?? []).filter(
    (preset) => needle === "" || preset.name.toLowerCase().includes(needle) || preset.model.toLowerCase().includes(needle),
  );
  const extraNames =
    visible.length === 0 || needle !== ""
      ? names.filter((name) => needle === "" || name.toLowerCase().includes(needle)).slice(0, 12)
      : [];
  return (
    <span className="model-menu" ref={box}>
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={props.disabled}
        title={label}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setOpen(false);
        }}
      >
        {label}
      </button>
      {open && (
        <div className="model-menu-panel">
          <input
            className="model-menu-search"
            autoFocus
            type="search"
            aria-label={props.t("model.search")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setOpen(false);
            }}
          />
          {failed ? (
            <button type="button" className="model-error" onClick={load}>
              {props.t("lesson.model.unavailable")}
            </button>
          ) : (
            <div role="listbox" aria-label={props.t("model.list")}>
              <button
                type="button"
                role="option"
                aria-selected={props.preset === null && props.model === null}
                onClick={() => {
                  props.onPick(null, null);
                  setOpen(false);
                }}
              >
                {props.t("lesson.model.default")}
              </button>
              {visible.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  role="option"
                  aria-selected={props.preset === preset.id}
                  onClick={() => {
                    props.onPick(preset.model, preset.id);
                    setOpen(false);
                  }}
                >
                  <span className="mm-name">
                    {preset.name}
                    {!preset.hasKey && <span className="mm-missing"> {!props.t("model.nokey")}</span>}
                  </span>
                  <code className="mm-model">{preset.model}</code>
                  <span className="mm-price" title={props.t("model.price.note")}>
                    {preset.priceIn > 0 || preset.priceOut > 0 ? `$${preset.priceIn}/${preset.priceOut}` : props.t("model.price.none")}
                  </span>
                </button>
              ))}
              {extraNames.length > 0 && <p className="mm-group">{props.t("model.names")}</p>}
              {extraNames.map((name) => (
                <button
                  key={name}
                  type="button"
                  role="option"
                  aria-selected={props.model === name && props.preset === null}
                  onClick={() => {
                    props.onPick(name, null);
                    setOpen(false);
                  }}
                >
                  <code className="mm-model">{name}</code>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </span>
  );
}

function ModelPicker(props: {
  sessionId: string;
  lesson: { model: string | null; thinking: "off" | "low" | "medium" | "high" | null; preset: string | null };
  t: (key: string) => string;
  onDone: () => void;
}): React.ReactElement {
  const [busy, setBusy] = useState(false);
  const save = (model: string | null, thinking: string | null, preset: string | null): void => {
    setBusy(true);
    void api
      .setModel(props.sessionId, model, thinking, preset)
      .then(props.onDone)
      .catch(() => {})
      .finally(() => setBusy(false));
  };
  return (
    <div className="model-picker">
      <label>
        {props.t("lesson.model")}{" "}
        <ModelMenu
          model={props.lesson.model}
          preset={props.lesson.preset}
          disabled={busy}
          t={props.t}
          onPick={(model, preset) => save(model, props.lesson.thinking, preset)}
        />
      </label>
      <label>
        {props.t("lesson.thinking")}{" "}
        <select
          value={props.lesson.thinking ?? ""}
          disabled={busy}
          onChange={(event) => save(props.lesson.model, event.target.value === "" ? null : event.target.value, props.lesson.preset)}
        >
          <option value="">{props.t("lesson.thinking.default")}</option>
          <option value="off">off</option>
          <option value="low">low</option>
          <option value="medium">medium</option>
          <option value="high">high</option>
        </select>
      </label>
    </div>
  );
}

/** The focus of a practice session: pinned graph nodes. The list is shown to
 * the teacher every turn, so a chip here is a promise about what the lesson
 * will be about, not a decoration. */
function PracticeBar(props: { sessionId: string; t: (key: string) => string }): React.ReactElement {
  const [nodes, setNodes] = useState<{ id: string; title: string }[] | null>(null);
  const [picking, setPicking] = useState(false);
  const [failed, setFailed] = useState(false);
  const load = useCallback((): void => {
    api
      .practiceNodes(props.sessionId)
      .then((r) => setNodes(r.nodes))
      .catch(() => setFailed(true));
  }, [props.sessionId]);
  useEffect(() => {
    setFailed(false);
    load();
  }, [load]);
  if (failed) return <span className="practice-empty">{props.t("practice.load.failed")}</span>;
  if (nodes === null) return <span className="practice-empty">{props.t("practice.load.waiting")}</span>;
  return (
    <span className="practice-bar">
      {nodes.map((node) => (
        <span key={node.id} className="practice-chip">
          {node.title}
          <button
            className="chip-x"
            aria-label={`${props.t("practice.remove")}: ${node.title}`}
            onClick={() => {
              void api
                .removePracticeNode(props.sessionId, node.id)
                .then((r) => setNodes(r.nodes))
                .catch(() => setFailed(true));
            }}
          >
            <Icon name="close" />
          </button>
        </span>
      ))}
      <button className="practice-pick" onClick={() => setPicking(true)}>
        {props.t("practice.pick")}
      </button>
      {picking && (
        <NodePicker
          t={props.t}
          onClose={() => setPicking(false)}
          onPick={(nodeId) => {
            void api
              .addPracticeNode(props.sessionId, nodeId)
              .then((r) => {
                setNodes(r.nodes);
                setPicking(false);
              })
              .catch(() => setFailed(true));
          }}
        />
      )}
    </span>
  );
}

/** Search the graph and point at one node. Empty and error states are on
 * screen — a picker that hides its failure steals the learner's click. */
function NodePicker(props: { t: (key: string) => string; onClose: () => void; onPick: (nodeId: string) => void }): React.ReactElement {
  const [query, setQuery] = useState("");
  const [state, setState] = useState<"idle" | "loading" | "empty" | "error" | "ready">("idle");
  const [results, setResults] = useState<{ id: string; kind: string; title: string }[]>([]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") props.onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props]);
  const search = (): void => {
    const q = query.trim();
    if (q === "") {
      setState("idle");
      return;
    }
    setState("loading");
    api
      .search(q)
      .then((r) => {
        if (r.results === undefined) {
          setState("error");
          return;
        }
        setResults(r.results);
        setState(r.results.length === 0 ? "empty" : "ready");
      })
      .catch(() => setState("error"));
  };
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={props.t("practice.pick")} onClick={props.onClose}>
      <div className="modal" onClick={(event) => event.stopPropagation()}>
        <h2>{props.t("practice.pick")}</h2>
        <div className="deck-create">
          <input
            value={query}
            placeholder={props.t("graph.search")}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") search();
            }}
          />
          <button onClick={search}>{props.t("practice.search.go")}</button>
        </div>
        {state === "loading" && <p className="state">{props.t("practice.search.waiting")}</p>}
        {state === "empty" && <p className="state">{props.t("graph.search.none")}</p>}
        {state === "error" && <p className="state state-error">{props.t("practice.search.error")}</p>}
        {state === "ready" && (
          <ul className="node-pick-list">
            {results.map((item) => (
              <li key={item.id}>
                <button onClick={() => props.onPick(item.id)}>
                  <span className="plugin-name">{item.title}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** Microphone to text, through whatever OpenAI-compatible recognizer the
 * person configured (a local whisper.cpp serves exactly this). The button
 * only exists when a recognizer is configured — a dead mic button is a lie.
 * Denied permission and failed recognition both stay on screen. */
export function DictateButton(props: { t: (key: string) => string; onText: (text: string) => void }): React.ReactElement | null {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [state, setState] = useState<"idle" | "recording" | "recognizing">("idle");
  const [note, setNote] = useState("");
  const recorderRef = useRef<{ rec: MediaRecorder; chunks: Blob[] } | null>(null);
  useEffect(() => {
    api
      .dictation()
      .then((r) => setConfigured(r.dictation !== null))
      .catch(() => setConfigured(false));
  }, []);
  if (configured !== true) return null;
  const stop = (): void => {
    const active = recorderRef.current;
    if (active === null) return;
    active.rec.stop();
    setState("recognizing");
  };
  const start = (): void => {
    setNote("");
    const media = navigator.mediaDevices;
    if (media === undefined) {
      setNote(props.t("dictate.denied"));
      return;
    }
    void media
      .getUserMedia({ audio: true })
      .then((stream) => {
        const rec = new MediaRecorder(stream);
        const chunks: Blob[] = [];
        rec.ondataavailable = (event) => chunks.push(event.data);
        rec.onstop = () => {
          for (const track of stream.getTracks()) track.stop();
          const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
          recorderRef.current = null;
          void blob
            .arrayBuffer()
            .then((bytes) => api.dictate(bytes, blob.type))
            .then((r) => {
              props.onText(r.text);
              setState("idle");
            })
            .catch((error: unknown) => {
              setState("idle");
              setNote(error instanceof Error ? error.message : String(error));
            });
        };
        recorderRef.current = { rec, chunks };
        rec.start();
        setState("recording");
      })
      .catch(() => setNote(props.t("dictate.denied")));
  };
  return (
    <span className="dictate">
      <button
        className={state === "recording" ? "btn-primary" : "btn-ghost"}
        aria-pressed={state === "recording"}
        disabled={state === "recognizing"}
        onClick={state === "recording" ? stop : start}
      >
        {state === "recognizing" ? props.t("dictate.recognizing") : state === "recording" ? props.t("dictate.stop") : props.t("dictate.start")}
      </button>
      {note !== "" && (
        <span className="plugin-meta" aria-live="polite">
          {note}
        </span>
      )}
    </span>
  );
}

/** the strip counts tokens the way the reference counts them: 38.6k, 1.1M */
function countK(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}
