import { useCallback, useEffect, useState } from "react";
import { confidenceLevel } from "./lib/feed.ts";
import { api, type ReviewCard } from "./api.ts";
import { failureKind, failureText, type FailureState } from "./lib/failure.ts";
import { pickCue } from "./lib/cards.ts";
import { StateScreen } from "./State.tsx";

/** Repetition practice: one due card at a time, the answer is graded by the
 * same evaluator as lesson checks, and the verdict moves the node's schedule.
 * Points stay hidden until the answer is graded — showing them is cheating. */
export function Reviews(props: {
  t: (key: string) => string;
  onCount: (n: number) => void;
  deckId?: string;
  deckTitle?: string;
}): React.ReactElement {
  const [cards, setCards] = useState<ReviewCard[] | null>(null);
  const [broken, setBroken] = useState<FailureState | null>(null);
  const [answer, setAnswer] = useState("");
  const [percent, setPercent] = useState(0);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ verdict: string; why: string } | null>(null);
  const [failed, setFailed] = useState("");

  const load = useCallback((): void => {
    setBroken(null);
    api
      .reviewQueue(props.deckId)
      .then((r) => {
        setCards(r.cards);
        props.onCount(r.cards.length);
      })
      .catch((error: unknown) => setBroken(failureKind(error)));
  }, [props]);

  useEffect(() => {
    load();
  }, [load]);

  if (broken !== null) return <StateScreen state={broken} t={props.t} onRetry={load} />;
  if (cards === null) return <StateScreen state="loading" t={props.t} />;
  const card = cards[0];
  if (card === undefined) {
    return (
      <div className="reviews empty-plate">
        <p className="empty-title">{props.t("reviews.empty.title")}</p>
        <p className="empty-line">{props.t("reviews.empty.line")}</p>
        <div className="empty-actions">
          <button className="btn-ghost" onClick={() => { location.hash = "lessons"; }}>
            {props.t("reviews.empty.lessons")}
          </button>
          <button className="btn-ghost" onClick={load}>
            {props.t("reviews.refresh")}
          </button>
          <button className="btn-primary" onClick={() => { location.hash = "decks"; }}>
            {props.t("reviews.empty.decks")}
          </button>
        </div>
      </div>
    );
  }

  const send = (): void => {
    if (answer.trim() === "" || busy) return;
    setBusy(true);
    setFailed("");
    api
      .reviewAnswer(card.id, answer.trim(), confidenceLevel(percent) > 0 ? { confidence: confidenceLevel(percent) } : undefined)
      .then((v) => setResult({ verdict: v.verdict, why: "" }))
      .catch((error: unknown) => setFailed(failureText(error, props.t)))
      .finally(() => setBusy(false));
  };

  const next = (): void => {
    setResult(null);
    setAnswer("");
    setPercent(0);
    load();
  };

  return (
    <div className="reviews">
      <p className="reviews-summary">
        {props.deckTitle !== undefined && <>{props.deckTitle} — </>}
        {props.t("reviews.left")} {cards.length}
      </p>
      <div className="review-card">
        <p className="review-node">{props.t(`reviews.reason.${card.reason}`)} — {card.node_title}</p>
        <p className="review-cue">{pickCue(card.cue, card.variants, card.reps)}</p>
        {result === null ? (
          <>
            <textarea
              aria-label={props.t("reviews.answer")}
              value={answer}
              rows={5}
              disabled={busy}
              placeholder={props.t("reviews.answer")}
              onKeyDown={(event) => {
                // в карточке одна работа — Enter отправляет, Shift+Enter переносит
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  if (!busy && answer.trim() !== "") send();
                }
              }}
              onChange={(event) => setAnswer(event.target.value)}
            />
            <div className="confidence" role="group" aria-label={props.t("lesson.confidence")}>
              <label className="confidence-slider">
                <span>{props.t("lesson.confidence")}</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={percent}
                  disabled={busy}
                  onChange={(event) => setPercent(Number(event.target.value))}
                />
                <output aria-live="polite">{percent === 0 ? props.t("lesson.confidence.none") : `${percent}%`}</output>
              </label>
            </div>
            <div className="check-actions">
              <button className="btn-primary" disabled={busy || answer.trim() === ""} onClick={send}>
                {props.t("lesson.answer.send")}
              </button>
            </div>
            {failed !== "" && <p className="state state-error">{failed}</p>}
          </>
        ) : (
          <>
            <p className={`verdict verdict-${result.verdict}`}>
              <span className="verdict-chip">{props.t(`verdict.${result.verdict}`)}</span>
            </p>
            <div className="check-actions">
              <button className="btn-primary" onClick={next}>
                {props.t("reviews.next")}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
