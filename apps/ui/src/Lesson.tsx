import { forwardRef, memo, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  failureText,
  getEvents,
  getJournal,
  runTurn,
  sayToTeacher,
  type ApiConfig,
  type Journal,
  type LessonEvent,
  type Session,
} from "./api.ts";
import {
  CATCH_UP_MS,
  FEED_MAX,
  FEED_PREVIEW_MAX,
  clip,
  foldsSpeech,
  idParts,
  noteLabel,
  openCheckId,
  payloadOf,
  payloadText,
  pollDue,
  showCounter,
  stripEmphasis,
  verdictQuote,
  visibleEvents,
} from "./feed.ts";
import { buildChecks, type CheckCard } from "./card.ts";
import { CheckCardView } from "./Check.tsx";
import { Prose } from "./Prose.tsx";
import { previewText } from "./markdown.ts";
import { Rail } from "./Rail.tsx";
import type { Key, Language } from "./i18n.ts";
import { when } from "./time.ts";
import { begin, failed, kindOf, loaded, type Load } from "./state.ts";

export type Translate = (key: Key, params?: Record<string, string | number>) => string;

function said(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The lesson screen (docs/ui.md): the transcript of the lesson, the turn line
 * the server vouches for, and the learner's free word through POST /say. The
 * check card is a stub here on purpose — its own task will make it live.
 */
export function LessonScreen({
  session,
  config,
  t,
  language,
  onBack,
}: {
  session: Session;
  config: ApiConfig;
  t: Translate;
  language: Language;
  onBack: () => void;
}) {
  const [journal, setJournal] = useState<Load<Journal>>({ status: "idle" });
  const [events, setEvents] = useState<Load<LessonEvent>>({ status: "idle" });
  const [pages, setPages] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const composerRef = useRef<ComposerHandle>(null);
  const [sending, setSending] = useState(false);
  const [sayError, setSayError] = useState<string | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [liveText, setLiveText] = useState("");
  const [turnError, setTurnError] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  // React state updates land with the next render, so two clicks in one tick
  // both read the old state. A ref flips synchronously: the second click sees
  // the first one's turn already in flight and does nothing.
  const turnGuardRef = useRef(false);
  // The last transcript tail this screen applied. The catch-up poll compares
  // it and stays quiet when nothing was added — a no-change answer must not
  // re-render the whole feed under a learner who is reading.
  const lastSeqRef = useRef<number | null>(null);

  // Scroll anchor. The feed grows upward (show-more) and its head slips off
  // on a refetch — without an anchor the learner's visible record jumps.
  // Before a change we remember the first and the last record standing in the
  // viewport with their distance from its top; the layout effect (before the
  // paint) shifts the window back by whatever the new layout moved them.
  const anchorRef = useRef<{ first: Element | null; firstTop: number; last: Element | null; lastTop: number } | null>(null);

  function holdFeedAnchor(): void {
    let first: Element | null = null;
    let firstTop = 0;
    let last: Element | null = null;
    let lastTop = 0;
    for (const row of document.querySelectorAll(".feed > li")) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom <= 0) continue;
      if (rect.top >= window.innerHeight) break;
      if (first === null) {
        first = row;
        firstTop = rect.top;
      }
      last = row;
      lastTop = rect.top;
    }
    anchorRef.current = first === null ? null : { first, firstTop, last, lastTop };
  }

  useEffect(() => {
    if (config.token === null) {
      setJournal(failed(t("server.notoken")));
      setEvents(failed(t("server.notoken")));
      return;
    }
    let alive = true;
    setJournal((previous) => begin(previous));
    setEvents((previous) => begin(previous));
    getJournal(config, session.id)
      .then((data) => alive && setJournal(loaded([data])))
      .catch((error: unknown) => {
        if (alive) setJournal((previous) => failed(failureText(error, t) ?? said(error), previous));
      });
    getEvents(config, session.id, FEED_MAX)
      .then((rows) => {
        if (!alive) return;
        holdFeedAnchor();
        lastSeqRef.current = tailSeq(rows);
        setEvents(loaded(rows));
      })
      .catch((error: unknown) => {
        if (alive) setEvents((previous) => failed(failureText(error, t) ?? said(error), previous));
      });
    return () => {
      alive = false;
    };
  }, [config, session.id, attempt, t]);

  // The lesson moves even when this screen does nothing: the same database
  // answers another window, a script, a turn started elsewhere. The feed is
  // the transcript, so a quiet catch-up poll re-reads it while the screen
  // watches. A poll is silent on failure — a background glance must not shout
  // an alert over words the learner is reading; a real action still reports.
  // shortcut: catch-up polls every CATCH_UP_MS; replace it with an event stream
  // of the whole journal (SSE already carries the teacher's turn).
  useEffect(() => {
    if (config.token === null) return;
    let alive = true;
    const timer = setInterval(() => {
      if (!pollDue({ speaking, sending, hidden: document.hidden })) return;
      // The screen holds the transcript up to lastSeq, so the poll asks only
      // for what came after it — the whole 500-row window every four seconds
      // was traffic and parsing for lines already on screen.
      const known = lastSeqRef.current;
      Promise.all([getEvents(config, session.id, FEED_MAX, known ?? 0), getJournal(config, session.id)])
        .then(([fresh, journalData]) => {
          if (!alive) return;
          setJournal(loaded([journalData]));
          if (fresh.length === 0) return;
          lastSeqRef.current = tailSeq(fresh);
          holdFeedAnchor();
          setEvents((previous) =>
            // Ready with a known tail: the fresh rows are exactly what came
            // after it, so they are appended. Anything else: the request ran
            // with after_seq=0 and the answer is the whole window — through
            // the poll a broken feed recovers, as it did before.
            previous.status === "ready" && known !== null && known > 0
              ? loaded([...previous.items, ...fresh])
              : loaded(fresh),
          );
        })
        .catch(() => undefined);
    }, CATCH_UP_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [config, session.id, speaking, sending]);

  // A turn streams over SSE: deltas grow the live line, a stop closes the
  // connection (the server records the turn as stopped), a refusal stands at the
  // button with its retry. The feed already on screen never clears.
  // One entry point, one guard: say + stream are a single
  // action, and the ref says «in flight» before the first await.
  async function startTurn(input: { say?: string } = {}): Promise<void> {
    if (turnGuardRef.current) return;
    turnGuardRef.current = true;
    try {
      if (input.say !== undefined) {
        setSending(true);
        setSayError(null);
        try {
          await sayToTeacher(config, session.id, input.say);
          composerRef.current?.clear();
          setAttempt((n) => n + 1);
        } catch (error: unknown) {
          // The field keeps its text: a refused sentence must not vanish (ui.md).
          setSayError(failureText(error, t) ?? said(error));
          return;
        } finally {
          setSending(false);
        }
      }

      const controller = new AbortController();
      controllerRef.current = controller;
      setSpeaking(true);
      setLiveText("");
      setTurnError(null);
      try {
        await runTurn(
          config,
          session.id,
          (event) => {
            if (event.kind === "delta") setLiveText((previous) => previous + event.text);
          },
          controller.signal,
        );
      } catch (error: unknown) {
        // A stop by the learner is not a failure; only a real refusal is shown.
        if (!controller.signal.aborted) setTurnError(failureText(error, t) ?? said(error));
      } finally {
        const stoppedByLearner = controller.signal.aborted;
        setSpeaking(false);
        setLiveText("");
        controllerRef.current = null;
        setAttempt((n) => n + 1);
        // A stop races its own record: the server writes the stop event as the
        // socket dies, so the feed asks once more a moment later. The events —
        // not the closed stream — decide what the lesson kept.
        if (stoppedByLearner) setTimeout(() => setAttempt((n) => n + 1), 500);
      }
    } finally {
      turnGuardRef.current = false;
    }
  }

  function stopTurn(): void {
    controllerRef.current?.abort();
  }

  const facts = journal.status === "ready" ? (journal.items[0]?.facts ?? []) : [];
  const sayLimit = journal.status === "ready" ? (journal.items[0]?.say_limit ?? null) : null;
  // Rows and their derivations recompute when the feed state changes, not when
  // the screen re-renders for any other reason (a poll, a click, a clock).
  const { rows, openCheck, view, cards, absorbedEventIds } = useMemo(() => {
    const rows = rowsOf(events);
    const { cards, absorbedEventIds } = buildChecks(rows);
    return {
      rows,
      openCheck: openCheckId(rows) !== null,
      view: visibleEvents(rows, pages),
      cards,
      absorbedEventIds,
    };
  }, [events, pages]);
  // The last word was the server's limit note: the teacher stopped mid-turn and
  // the next /turn continues from the transcript as it stands (docs/tool-contracts).
  // A refused turn already owns the composer with its retry button — two
  // buttons of one meaning would ask the learner to choose a synonym.
  // Refusal clears while a retry runs (ui.md): an old error must not
  // masquerade as the outcome — it reappears if the retry fails again.
  const retryTurn = (): void => {
    setTurnError(null);
    setAttempt((n) => n + 1);
  };

  const limitStopped =
    events.status === "ready" && !speaking && turnError === null && rows.at(-1)?.type === "limit_hit";

  // Put the held record back where it stood. Runs before the paint, so the
  // learner never sees the jump it corrects. React keeps the <li> node alive
  // while its event id stays in the window; when the head of the window slid
  // off, the last held record still carries the truth about what moved.
  useLayoutEffect(() => {
    const held = anchorRef.current;
    anchorRef.current = null;
    if (held === null) return;
    const live = held.first !== null && held.first.isConnected ? held.first : held.last;
    const was = live === held.first ? held.firstTop : held.lastTop;
    if (live === null || !live.isConnected) return;
    const delta = live.getBoundingClientRect().top - was;
    if (delta !== 0) window.scrollBy(0, delta);
  });

  return (
    <div className="lesson">
      <div className="lesson-head">
        <div className="section-head">
          <button type="button" className="ghost" onClick={onBack}>
            {t("lesson.back")}
          </button>
          <h2>{session.title}</h2>
        </div>
        <TurnLine
          state={journal}
          facts={facts}
          t={t}
          // One announcement per screen: when the feed column already stands
          // at the failed action with its retry, the turn line keeps silent —
          // the same refusal twice, with two identical retries, asks the
          // learner to read a duplicate.
          feedAnnounces={events.status === "error"}
          onRetry={retryTurn}
        />
      </div>

      <div className="lesson-grid">
        <section className="feed-col" aria-label={t("feed.title")}>
          <Feed
            state={events}
            view={view}
            language={language}
            t={t}
            cards={cards}
            absorbed={absorbedEventIds}
            config={config}
            sessionId={session.id}
            busy={speaking}
            onAnswered={() => setAttempt((n) => n + 1)}
            onMore={() => {
              holdFeedAnchor();
              setPages((p) => p + 1);
            }}
            onRetry={retryTurn}
          />
          {speaking && (
            <>
              <p role="status" className="speaking">
                <span className="pulse" aria-hidden={true} />
                <span className="speaking-label">{t("turn.speaking")}</span>
              </p>
              {/* The growing words are progress for the eye, not a live region:
                  the screen reader is told the teacher is speaking, then reads
                  the finished line from the feed — not every delta. */}
              {liveText !== "" && (
                <p className="live-text" aria-hidden={true}>
                  {liveText}
                </p>
              )}
            </>
          )}
          {limitStopped && (
            <p className="limit-continue" role="status">
              <span>{t("turn.limit.hint")}</span>{" "}
              <button
                type="button"
                className="ghost"
                onClick={() => {
                  // FAIL-1: the paragraph unmounts the moment the turn starts;
                  // place the focus where it survives — on the composer button.
                  document.getElementById("say-submit")?.focus();
                  void startTurn();
                }}
              >
                {t("turn.limit.continue")}
              </button>
            </p>
          )}
          <Composer
            ref={composerRef}
            sending={sending}
            speaking={speaking}
            error={sayError}
            turnError={turnError}
            limit={sayLimit}
            openCheck={openCheck}
            t={t}
            onSubmit={(text) => void startTurn({ say: text })}
            onStop={stopTurn}
            onRetryTurn={() => void startTurn()}
          />
        </section>

        {journal.status === "ready" && (
          <aside className="side" aria-label={t("lesson.side")}>
            <Rail rail={journal.items[0]!.state.rail} t={t} />
          </aside>
        )}
      </div>
    </div>
  );
}

/** The rows we can show even when the newest refresh failed (the stale view). */
function rowsOf(state: Load<LessonEvent>): LessonEvent[] {
  if (state.status === "ready") return state.items;
  if (state.status === "idle") return [];
  return state.stale ?? [];
}

/** The newest transcript number a page carries; the feed grows only upward. */
function tailSeq(rows: readonly { seq: number }[]): number {
  return rows.length === 0 ? -1 : (rows.at(-1)?.seq ?? -1);
}

function TurnLine({
  state,
  facts,
  t,
  feedAnnounces,
  onRetry,
}: {
  state: Load<Journal>;
  facts: string[];
  t: Translate;
  feedAnnounces: boolean;
  onRetry: () => void;
}) {
  const kind = kindOf(state);
  const summary = state.status === "ready" ? (state.items[0]?.state ?? null) : null;
  return (
    <section className="turnline" aria-label={t("lesson.turnline")}>
      {state.status === "loading" && state.stale === null && <p role="status">{t("lesson.turnline.loading")}</p>}
      {!feedAnnounces && (kind === "error" || kind === "stale") && (
        <p role="alert" className={kind === "stale" ? "warning" : "error"}>
          {state.status === "error" ? state.message : t("lesson.turnline.error")}{" "}
          <button type="button" className="ghost" onClick={onRetry}>
            {t("common.retry")}
          </button>
        </p>
      )}
      {summary !== null && (
        // Numbers in the text, sources in the titles: the count is readable and
        // the quoted fact line proves the digit is not from the air.
        <p className="turnline-summary">
          <span>{t("turnline.plan.label")} </span>
          <span className="fact-value" title={t("turnline.source", { line: summary.plan.source })}>
            {summary.plan.value}
          </span>
          <span> {t("turnline.plan.unit")} · </span>
          <span>{t("turnline.held.label")} </span>
          <span className="fact-value" title={t("turnline.source", { line: summary.held.source })}>
            {summary.held.value}
          </span>
          <span> · </span>
          <span className="fact-value" title={t("turnline.source", { line: summary.expectation.source })}>
            {waitWords(summary.expectation, t)}
          </span>
        </p>
      )}
      {facts.length > 0 && (
        // The whole block the model reads, folded away: checkable, not shouted,
        // with ids shortened — the full one stays in the title of its span.
        <details className="turnline-facts">
          <summary>{t("turnline.details")}</summary>
          {facts.map((line, index) => (
            <p key={index} className="fact-line">
              {idParts(line).map((part, i) =>
                typeof part === "string" ? <span key={i}>{part}</span> : (
                  <span key={i} title={part.full}>
                    {part.short}
                  </span>
                ),
              )}
            </p>
          ))}
        </details>
      )}
    </section>
  );
}

function waitWords(expectation: Journal["state"]["expectation"], t: Translate): string {
  if (expectation.code === "open_check") return t("turnline.wait.check");
  if (expectation.code === "open_step") return t("turnline.wait.step");
  // A phase the UI does not know yet shows its own name — never an invented word.
  return t(`turnline.wait.${expectation.phase}` as Key);
}

function Feed({
  state,
  view,
  language,
  t,
  cards,
  absorbed,
  config,
  sessionId,
  onAnswered,
  onMore,
  onRetry,
  busy,
}: {
  state: Load<LessonEvent>;
  view: { hidden: number; items: LessonEvent[] };
  language: Language;
  t: Translate;
  cards: CheckCard[];
  absorbed: Set<string>;
  config: ApiConfig;
  sessionId: string;
  busy: boolean;
  onAnswered: () => void;
  onMore: () => void;
  onRetry: () => void;
}) {
  if (state.status === "idle" || (state.status === "loading" && state.stale === null)) {
    return <p role="status">{t("feed.loading")}</p>;
  }
  const hasRows = view.items.length > 0;
  if (state.status === "error" && !hasRows) {
    return (
      <p role="alert" className="error">
        {state.message}{" "}
        <button type="button" className="ghost" onClick={onRetry}>
          {t("common.retry")}
        </button>
      </p>
    );
  }
  const staleWanted = hasRows && (state.status === "error" || state.status === "loading");
  return (
    <>
      {staleWanted && (
        <p role="alert" className="warning">
          {state.status === "error" ? state.message : t("feed.stale")}{" "}
          <button type="button" className="ghost" onClick={onRetry}>
            {t("common.retry")}
          </button>
        </p>
      )}
      {view.items.length === 0 ? (
        <p className="empty">{t("feed.empty")}</p>
      ) : (
        <>
          {view.hidden > 0 && (
            <p>
              <button type="button" className="ghost" onClick={onMore}>
                {t("feed.more", { count: view.hidden })}
              </button>
            </p>
          )}
          <ol className="feed">
            {view.items.map((event) => {
              if (event.type === "check_opened") {
                const card = cards.find((one) => one.id === String(payloadOf(event).check_id ?? ""));
                if (card === undefined) return null;
                return (
                  <li key={event.id} className="entry">
                    <CheckCardView card={card} config={config} sessionId={sessionId} t={t} busy={busy} onAnswered={onAnswered} />
                    {stampOf(event, language)}
                  </li>
                );
              }
              if (absorbed.has(event.id)) return null;
              return <FeedItem key={event.id} event={event} language={language} t={t} />;
            })}
          </ol>
        </>
      )}
    </>
  );
}

function stampOf(event: LessonEvent, language: Language) {
  return <time dateTime={event.created_at}>{when(event.created_at, language)}</time>;
}

const FeedItem = memo(function FeedItem({ event, language, t }: { event: LessonEvent; language: Language; t: Translate }) {
  const payload = payloadOf(event);
  const stamp = stampOf(event, language);

  if (event.type === "teacher_text") {
    const text = payloadText(event);
    return (
      <li className="entry teacher">
        <figure>
          <figcaption className="who">{t("feed.teacher")}</figcaption>
          {foldsSpeech(text.length) ? (
            // The preview is words only: markup never shows folded, not even
            // what the parser left unpaired (repro acceptance/stage2-probe).
            <details className="speech">
              <summary>{clip(stripEmphasis(previewText(text)), FEED_PREVIEW_MAX)}</summary>
              <Prose text={text} t={t} />
            </details>
          ) : (
            <div className="speech">
              <Prose text={text} t={t} />
            </div>
          )}
        </figure>
        {stamp}
      </li>
    );
  }

  if (event.type === "say" || event.type === "self_explanation" || event.type === "answer") {
    const text =
      event.type === "answer"
        ? payload.unknown === true
          ? t("feed.answer.unknown")
          : typeof payload.text === "string" && payload.text !== ""
            ? payload.text
            : typeof payload.option === "string" && payload.option !== ""
              ? payload.option
              : payload.chosen === null || payload.chosen === undefined
                ? ""
                : t("feed.answer.choice", { n: Number(payload.chosen) + 1 })
        : payloadText(event);
    const confidence = event.type === "answer" ? payload.confidence : undefined;
    return (
      <li className="entry learner">
        <span className="who">{t("feed.learner")}</span>
        <p className={event.type === "answer" ? "answer" : "free"}>
          {text}
          {typeof confidence === "number" && (
            <span className="muted"> · {t("feed.answer.confidence", { value: confidence })}</span>
          )}
        </p>
        {stamp}
      </li>
    );
  }

  if (event.type === "verdict") {
    // Words are decided by the screen's dictionary, the server decides the fact.
    const quote = verdictQuote(payload);
    const passed = quote.passed;
    return (
      <li className="entry server">
        <span className="who">{t("feed.server")}</span>
        <p className={passed ? "verdict passed" : "verdict notyet"}>
          {passed ? t("feed.verdict.passed") : t("feed.verdict.notyet")}
          {quote.kind === "key" && <span className="muted"> · {t(quote.key)}</span>}
          {quote.kind === "raw" && (
            <span
              className="muted"
              title={quote.code === null ? quote.full : `${quote.full} · ${t("card.reason.title", { code: quote.code })}`}
            >
              {" · "}
              {quote.text}
            </span>
          )}
        </p>
        {stamp}
      </li>
    );
  }

  const detail = [payload.text, payload.title, payload.aim].find((value) => typeof value === "string" && value !== "");
  return (
    <li className="entry server note">
      <span className="who">{t("feed.server")}</span>
      <p className="muted">
        {noteLabel(event, t)}
        {detail !== undefined && `: ${detail}`}
      </p>
      {stamp}
    </li>
  );
});

/** Imperative: the parent clears the field only after the server took the words. */
export type ComposerHandle = { clear: () => void };

const Composer = forwardRef<ComposerHandle, {
  sending: boolean;
  speaking: boolean;
  error: string | null;
  turnError: string | null;
  limit: number | null;
  openCheck: boolean;
  t: Translate;
  onSubmit: (text: string) => void;
  onStop: () => void;
  onRetryTurn: () => void;
}>(function Composer(
  {
    sending,
    speaking,
    error,
    turnError,
    limit,
    openCheck,
    t,
    onSubmit,
    onStop,
    onRetryTurn,
  },
  ref,
) {
  // The draft lives in the composer: a keystroke repaints this form, not the
  // feed behind it. The parent only says «the server took it» — clear().
  const [value, setValue] = useState("");
  useImperativeHandle(ref, () => ({ clear: () => setValue("") }), []);
  return (
    <form
      className="composer"
      onSubmit={(event) => {
        event.preventDefault();
        const text = value.trim();
        if (text === "") return;
        onSubmit(text);
      }}
      aria-busy={sending || speaking || undefined}
    >
      <label htmlFor="say-field">{t("composer.label")}</label>
      {openCheck && <p className="warning">{t("composer.notanswer")}</p>}
      <textarea
        id="say-field"
        value={value}
        rows={2}
        placeholder={t("composer.placeholder")}
        disabled={speaking || sending}
        onChange={(event) => setValue(event.target.value)}
      />
      <div className="composer-row">
        {limit !== null && showCounter(value.length, limit) && (
          <span className="muted">
            {value.length}/{limit}
          </span>
        )}
        {/* One button, never disabled: the same element changes its work and
            caption, so the focus the learner already placed survives the
            say→stop→say cycle. An empty draft is refused inside the handler
            (a disabled button would drop focus to the body mid-turn). */}
        <button
          id="say-submit"
          type={speaking ? "button" : "submit"}
          className={speaking ? "ghost" : undefined}
          onClick={speaking ? onStop : undefined}
        >
          {speaking ? t("turn.stop") : t("composer.say")}
        </button>
      </div>
      {error !== null && <p role="alert">{error}</p>}
      {turnError !== null && (
        <p role="alert" className="error">
          {turnError}{" "}
          <button type="button" className="ghost" onClick={onRetryTurn}>
            {t("turn.retry")}
          </button>
        </p>
      )}
    </form>
  );
});
