import { useCallback, useEffect, useState } from "react";
import { api, type ReviewCard, type ReviewQueueMeta, type ReviewWindow } from "./api.ts";
import { Icon } from "./Icon.tsx";
import { failureKind, failureText, type FailureState } from "./lib/failure.ts";
import { pickCue } from "./lib/cards.ts";
import { ConfidenceSteps } from "./Confidence.tsx";
import { StateScreen } from "./State.tsx";

/** Repetition practice: one due card at a time, the answer is graded by the
 * same evaluator as lesson checks, and the verdict moves the node's schedule.
 * Points stay hidden until the answer is graded — showing them is cheating. */
const WINDOWS: ReviewWindow[] = ["today", "week", "all"];

export function Reviews(props: {
  t: (key: string, vars?: Record<string, string>) => string;
  onCount: (n: number) => void;
  /** the empty queue sends a person back to the lesson, not to a dead end */
  onGoLesson: () => void;
  deckId?: string;
  deckTitle?: string;
}): React.ReactElement {
  const [cards, setCards] = useState<ReviewCard[] | null>(null);
  const [meta, setMeta] = useState<ReviewQueueMeta | null>(null);
  const [window, setWindow] = useState<ReviewWindow>("today");
  const [broken, setBroken] = useState<FailureState | null>(null);
  const [answer, setAnswer] = useState("");
  const [percent, setPercent] = useState(0);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ verdict: string; why: string } | null>(null);
  const [failed, setFailed] = useState("");

  const load = useCallback((): void => {
    setBroken(null);
    api
      .reviewQueue(props.deckId, window)
      .then((r) => {
        setCards(r.cards);
        // сервер старше полосы может не знать meta — молчим, а не падаем
        setMeta(r.meta ?? null);
        props.onCount(r.cards.length);
      })
      .catch((error: unknown) => setBroken(failureKind(error)));
  }, [props.deckId, props, window]);

  useEffect(() => {
    load();
  }, [load]);

  /* служебная полоса под шапкой листа: что открыто, что закрыто сегодня,
     сколько карточек в ящике — и фильтр окна справа (шаблон .dock-meta) */
  const band = (
    <div className="sheet-meta">
      <span className="meta-note">
        {props.deckTitle !== undefined && <>{props.deckTitle} — </>}
        {meta === null
          ? props.t("state.loading")
          : props.t("reviews.meta", {
              due: String(meta.due),
              closed: String(meta.closedToday),
              total: String(meta.total),
            })}
      </span>
      <span className="grow" />
      <div className="seg" role="group" aria-label={props.t("reviews.range")}>
        {WINDOWS.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={window === option}
            onClick={() => setWindow(option)}
          >
            {props.t(`reviews.range.${option}`)}
          </button>
        ))}
      </div>
    </div>
  );

  if (broken !== null) {
    return (
      <div className="reviews">
        {band}
        <StateScreen state={broken} t={props.t} onRetry={load} />
      </div>
    );
  }
  if (cards === null) {
    return (
      <div className="reviews">
        {band}
        <StateScreen state="loading" t={props.t} />
      </div>
    );
  }
  const card = cards[0];
  if (card === undefined) {
    return (
      <div className="reviews">
        {band}
        <div className="empty-plate">
          <p className="empty-title">{props.t("reviews.empty.title")}</p>
          <p className="empty-line">{props.t("reviews.empty.line")}</p>
          <div className="empty-actions">
            <button className="btn-primary" onClick={props.onGoLesson}>
              <Icon name="play" />
              {props.t("reviews.empty.lesson")}
            </button>
            <button className="btn-ghost" onClick={load}>
              {props.t("reviews.refresh")}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const send = (): void => {
    if (answer.trim() === "" || busy) return;
    setBusy(true);
    setFailed("");
    api
      .reviewAnswer(card.id, answer.trim(), percent === 0 ? undefined : { confidence: percent })
      // why — единственное, что объясняет «Неверно»; раньше оно пропадало в
      // теле ответа и ученик видел только красный ярлык (M-04)
      .then((v) => {
        setResult({ verdict: v.verdict, why: v.why ?? "" });
        // очередь стала короче ровно на эту карточку: цифра в рейле обновляется
        // сразу, а не через следующий опрос
        props.onCount(Math.max(0, cards.length - 1));
      })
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
      {band}
      <div className="review-card">
        {(() => {
          /* У карточки, рождённой из вопроса, заголовок узла и есть вопрос:
             печатать его дважды — обман (M-05). Подпись остаётся одна. */
          const cue = pickCue(card.cue, card.variants, card.reps);
          const repeats = card.node_title.trim() === cue.trim();
          return (
            <>
              <p className="review-node">
                {repeats
                  ? props.t(`reviews.reason.${card.reason}`)
                  : `${props.t(`reviews.reason.${card.reason}`)} — ${card.node_title}`}
              </p>
              <p className="review-cue">{cue}</p>
            </>
          );
        })()}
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
            <ConfidenceSteps percent={percent} disabled={busy} onChange={setPercent} t={props.t} />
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
              {result.why !== "" && <span className="verdict-why">{result.why}</span>}
            </p>
            {/* пункты карточки раскрываются только после ответа: до вердикта
                это подсказка, после — то, чего не хватило */}
            {result.verdict !== "correct" && card.points.length > 0 && (
              <section className="review-points">
                <p className="section-label">{props.t("reviews.points")}</p>
                <ul>
                  {card.points.map((point, index) => (
                    <li key={index}>{point}</li>
                  ))}
                </ul>
              </section>
            )}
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
