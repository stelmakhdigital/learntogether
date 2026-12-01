import { useCallback, useEffect, useRef, useState } from "react";
import { api, type EventRow, type LessonRow, type TurnResult } from "./api.ts";
import { openCheckId, toFeed, type FeedItem } from "./lib/feed.ts";
import { translate, type Lang } from "./i18n.ts";

type Screen =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; events: EventRow[]; lesson: LessonRow; tail: number };

export function Lesson(props: { sessionId: string; lang: Lang; onBack: () => void }): React.ReactElement {
  const t = useCallback((key: string) => translate(props.lang, key), [props.lang]);
  const [screen, setScreen] = useState<Screen>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const turnAbort = useRef<AbortController | null>(null);
  const [answerError, setAnswerError] = useState("");
  const [draft, setDraft] = useState("");
  const [lastTurn, setLastTurn] = useState<TurnResult | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    const [detail, feed] = await Promise.all([api.session(props.sessionId), api.events(props.sessionId)]);
    if (alive.current) setScreen({ kind: "ready", events: feed.events, lesson: detail.lesson, tail: feed.tail });
  }, [props.sessionId]);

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
      setLastTurn(await api.turn(props.sessionId, controller.signal));
    });

  const onStop = () => {
    turnAbort.current?.abort();
    turnAbort.current = null;
  };

  const onSay = () => {
    const text = draft.trim();
    if (text === "") return;
    setDraft("");
    void run(async () => {
      await api.say(props.sessionId, text);
      setLastTurn(await api.turn(props.sessionId));
    });
  };

  const onAnswer = (checkId: string, answer: number | string) =>
    void run(async () => {
      setAnswerError("");
      try {
        await api.answer(props.sessionId, checkId, answer);
      } catch (error) {
        // The check may stay open (an evaluator that babbles): say why, keep the input.
        setAnswerError(error instanceof Error ? error.message : String(error));
        return;
      }
      setLastTurn(await api.turn(props.sessionId));
    });

  return (
    <div className="lesson">
      <header className="topbar">
        <div className="picker">
          <button onClick={props.onBack}>{t("lesson.back")}</button>
          <span className={`phase phase-${screen.kind === "ready" ? screen.lesson.phase : "start"}`}>
            {screen.kind === "ready" ? screen.lesson.phase : ""}
          </span>
          {screen.kind === "ready" && screen.lesson.aim !== null && <span className="aim">{screen.lesson.aim}</span>}
        </div>
      </header>
      <main>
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
        {screen.kind === "ready" && <Feed feed={toFeed(screen.events)} onAnswer={busy ? null : onAnswer} t={t} />}
      </main>
      <footer className="composer">
        {screen.kind === "ready" && screen.events.length > 0 && !busy && (
          <button onClick={onTurn}>{t("lesson.turn")}</button>
        )}
        {busy && (
          <button className="stop" onClick={onStop}>
            {t("lesson.stop")}
          </button>
        )}
        <input
          value={draft}
          placeholder={t("lesson.placeholder")}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && onSay()}
        />
        <button disabled={busy || draft.trim() === ""} onClick={onSay}>
          {t("lesson.send")}
        </button>
        <div className="usage" aria-live="polite">
          {answerError !== "" && <span className="state-error">{answerError}</span>}
          {lastTurn !== null
            ? `${t("lesson.usage")}: ${lastTurn.usage.input}/${lastTurn.usage.output} · ${lastTurn.stop} · ${lastTurn.source}`
            : ""}
        </div>
      </footer>
    </div>
  );
}

function Feed(props: {
  feed: FeedItem[];
  onAnswer: ((checkId: string, answer: number | string) => void) | null;
  t: (key: string) => string;
}): React.ReactElement {
  const open = openCheckId(props.feed);
  return (
    <ol className="feed">
      {props.feed.map((item) => {
        if (item.kind === "say") {
          return (
            <li key={item.seq} className={`say say-${item.actor}`}>
              {item.text}
            </li>
          );
        }
        if (item.kind === "check") {
          const isOpen = item.checkId === open;
          return (
            <li key={item.seq} className="check">
              <p className="check-prompt">{item.prompt}</p>
              {item.free ? (
                <FreeAnswer
                  disabled={!isOpen || props.onAnswer === null}
                  t={props.t}
                  onSubmit={(text) => props.onAnswer?.(item.checkId, text)}
                />
              ) : (
                <>
                  {item.options.map((option, index) => (
                    <button
                      key={index}
                      disabled={!isOpen || props.onAnswer === null}
                      onClick={() => props.onAnswer?.(item.checkId, index)}
                    >
                      {option}
                    </button>
                  ))}
                </>
              )}
              <div className="check-escape">
                <button disabled={!isOpen || props.onAnswer === null} onClick={() => props.onAnswer?.(item.checkId, "unknown")}>
                  {props.t("lesson.answer.unknown")}
                </button>
                <button disabled={!isOpen || props.onAnswer === null} onClick={() => props.onAnswer?.(item.checkId, "pass")}>
                  {props.t("lesson.answer.pass")}
                </button>
              </div>
            </li>
          );
        }
        if (item.kind === "verdict") {
          return (
            <li key={item.seq} className={`verdict verdict-${item.verdict}`}>
              {props.t(`verdict.${item.verdict}`)}
              {item.why !== "" && <span className="verdict-why">{item.why}</span>}
            </li>
          );
        }
        return (
          <li key={item.seq} className="system-note">
            {item.text}
          </li>
        );
      })}
    </ol>
  );
}

function FreeAnswer(props: {
  disabled: boolean;
  t: (key: string) => string;
  onSubmit: (text: string) => void;
}): React.ReactElement {
  const [text, setText] = useState("");
  return (
    <div className="free-answer">
      <textarea
        value={text}
        rows={3}
        disabled={props.disabled}
        placeholder={props.t("lesson.answer.free")}
        onChange={(event) => setText(event.target.value)}
      />
      <button disabled={props.disabled || text.trim() === ""} onClick={() => props.onSubmit(text.trim())}>
        {props.t("lesson.answer.send")}
      </button>
    </div>
  );
}
