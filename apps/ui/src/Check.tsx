import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  answerToCheck,
  failureText,
  isFailure,
  type ApiConfig,
} from "./api.ts";
import {
  CONFIDENCE_STOPS,
  DEFAULT_CONFIDENCE,
  answeredWords,
  answerRequest,
  cardPhase,
  isJudgeCode,
  verdictReason,
  type CheckCard,
  type CheckVerdict,
} from "./card.ts";
import type { Key } from "./i18n.ts";

type Translate = (key: Key, params?: Record<string, string | number>) => string;

function errorOf(error: unknown, t: Translate): { message: string; code: string | null } {
  return {
    message: failureText(error, t) ?? (error instanceof Error ? error.message : String(error)),
    code: isFailure(error) ? error.code : null,
  };
}

/**
 * A controlled radiogroup: the arrows only move focus, Enter or Space picks,
 * Escape clears the choice and returns focus to the group (ui.md keyboard).
 * Native radios would choose on arrows, so the group manages itself.
 */
export function RadioGroup({
  label,
  values,
  selected,
  onSelect,
  disabled,
  tone,
  scale,
  echo,
  renderItem,
}: {
  label: string;
  values: readonly (string | number)[];
  selected: number | null;
  onSelect: (index: number | null) => void;
  disabled: boolean;
  /** Visual tone of the selected item; «wrong» answers read warning, not accent. */
  tone: "accent" | "warning";
  /** Confidence is a scale: one outline, six equal segments, one line (design wave 2). */
  scale?: boolean;
  /**
   * Static echo of an answered card: the same look, no radio semantics and no
   * tab stops. The screen must carry exactly one radiogroup per open check —
   * dead groups in the feed hijack the keyboard and reader contract (stage2).
   */
  echo?: boolean;
  renderItem?: (value: string | number) => React.ReactNode;
}) {
  const groupRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [cursor, setCursor] = useState(0);

  function focusIndex(index: number): void {
    const total = values.length;
    if (total === 0) return;
    const next = ((index % total) + total) % total;
    setCursor(next);
    itemRefs.current[next]?.focus();
  }

  function indexOf(target: EventTarget | null): number {
    return itemRefs.current.findIndex((one) => one !== null && one === target);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (disabled) return;
    const from = indexOf(event.target);
    const at = from >= 0 ? from : cursor;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowRight":
        event.preventDefault();
        focusIndex(at + 1);
        break;
      case "ArrowUp":
      case "ArrowLeft":
        event.preventDefault();
        focusIndex(at - 1);
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        onSelect(at);
        break;
      case "Escape":
        // Nothing is sent: the choice is lifted and the group keeps the focus.
        event.preventDefault();
        onSelect(null);
        groupRef.current?.focus();
        break;
    }
  }

  return (
    <div
      ref={groupRef}
      role={echo ? undefined : "radiogroup"}
      aria-label={echo ? undefined : label}
      aria-disabled={!echo && disabled ? true : undefined}
      className={scale ? "radio-group scale" : "radio-group"}
      tabIndex={-1}
      onKeyDown={echo ? undefined : onKeyDown}
    >
      {values.map((value, index) => {
        const isSelected = selected === index;
        return (
          <div
            key={String(value)}
            ref={(node) => {
              itemRefs.current[index] = node;
            }}
            role={echo ? undefined : "radio"}
            aria-checked={echo ? undefined : isSelected}
            aria-disabled={!echo && disabled ? true : undefined}
            tabIndex={echo || disabled ? -1 : index === (selected === null ? cursor : selected) ? 0 : -1}
            className={[
              "radio-item",
              isSelected ? `selected ${tone}` : "",
              typeof value === "number" ? "stop" : "",
            ].join(" ")}
            onClick={() => {
              if (!echo && !disabled) {
                setCursor(index);
                onSelect(index);
              }
            }}
          >
            {renderItem ? renderItem(value) : String(value)}
          </div>
        );
      })}
    </div>
  );
}

/**
 * The live check card (docs/ui.md, design.md): the question, the answer in the
 * question's own shape, stepped confidence, the reasoning field and the honest
 * «I do not know». The verdict lands where the buttons were; the card stays in
 * the feed and never disappears after an answer.
 */
export function CheckCardView({
  card,
  config,
  sessionId,
  t,
  busy = false,
  onAnswered,
}: {
  card: CheckCard;
  config: ApiConfig;
  sessionId: string;
  t: Translate;
  /** The teacher has the floor: the card waits, visible but mute (ui.md). */
  busy?: boolean;
  onAnswered: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [fresh, setFresh] = useState<CheckVerdict | null>(null);
  const [failure, setFailure] = useState<{ message: string; code: string | null } | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [text, setText] = useState("");
  const [reasoning, setReasoning] = useState("");
  const [confidence, setConfidence] = useState<number>(DEFAULT_CONFIDENCE);

  // Once the transcript carries the verdict, it — not our memory — tells the story.
  useEffect(() => {
    if (card.verdict !== null) {
      setFresh(null);
      setFailure(null);
    }
  }, [card.verdict]);

  const phase = cardPhase(card, pending, fresh);
  const readOnly = phase === "passed" || phase === "notYet";
  const awaitingJudge = phase === "awaitingJudge" || (failure !== null && isJudgeCode(failure.code) && card.answer !== null);
  const answerable = phase === "form";
  // An answered card reports the confidence that was recorded, not the local default.
  const shownConfidence = card.answer !== null ? card.answer.confidence : confidence;
  const confidenceIndex = CONFIDENCE_STOPS.findIndex((stop) => stop === shownConfidence);

  async function send(unknown: boolean): Promise<void> {
    if (pending) return;
    // Item 40's pattern: the answer buttons unmount while pending — the focus
    // goes to the «say» field, not to <body>, and survives the phase change.
    document.getElementById("say-field")?.focus();
    setPending(true);
    setFailure(null);
    try {
      const answer = await answerToCheck(
        config,
        sessionId,
        unknown ? { unknown: true, confidence: 0 } : answerRequest({ kind: card.kind, chosen, text, reasoning, confidence, unknown }),
      );
      setFresh(answer.verdict ?? null);
      onAnswered();
    } catch (error: unknown) {
      setFailure(errorOf(error, t));
      // A grader refusal already recorded the answer: let the transcript speak.
      if (isFailure(error) && isJudgeCode(error.code)) onAnswered();
    } finally {
      setPending(false);
    }
  }

  const caption = (
    <p className="card-caption">
      {card.kind === "choice" ? t("card.caption.choice") : t("card.caption.explain")} ·{" "}
      {card.open && card.verdict === null ? t("card.open") : t("card.closed")}
    </p>
  );

  // role=status: the verdict is announced once, here — and it replaces the
  // The «grading…» status shares this slot, so nothing is read twice.
  const verdictBlock = card.verdict !== null || fresh !== null ? (
    <p role="status" className={((card.verdict ?? fresh) as CheckVerdict).status === "passed" ? "card-verdict passed" : "card-verdict notyet"}>
      {((card.verdict ?? fresh) as CheckVerdict).status === "passed" ? t("card.passed") : t("card.notyet")}
      {(() => {
        // The server sends codes; the words here are the screen's own. A code
        // this dictionary has never seen shows raw — with the code kept in the
        // title for reports, never invented into a translation.
        const verdict = (card.verdict ?? fresh) as CheckVerdict;
        const reason = verdictReason(verdict);
        if (reason.kind === "none") return null;
        const words = reason.kind === "key" ? t(reason.key) : reason.text;
        return (
          <span className="verdict-reason" title={t("card.reason.title", { code: verdict.reason })}>
            {` · ${words}`}
          </span>
        );
      })()}
    </p>
  ) : null;

  const answeredLine = card.answer !== null ? (
    <p className="card-answered">
      {t("card.your-answer", {
        answer: (() => {
          const words = answeredWords(card.answer, { unknown: "card.answer.unknown", option: "card.answer.unknown", choice: "feed.answer.choice" });
          return words.words ?? (words.key === undefined ? "" : t(words.key, words.params));
        })(),
        confidence: card.answer.confidence,
      })}
    </p>
  ) : null;

  const gradeAgain = awaitingJudge ? (
    <div className="card-judge">
      <p role="alert" className="card-warning">
        {failure?.message ?? t("card.judge.wait")}
      </p>
      <button type="button" disabled={pending || busy} onClick={() => void sendAnsweredAgain()}>
        {t("card.grade-again")}
      </button>
    </div>
  ) : null;

  async function sendAnsweredAgain(): Promise<void> {
    // B2: the server re-grades the words it recorded; nothing is re-answered.
    setPending(true);
    setFailure(null);
    try {
      const answer = await answerToCheck(config, sessionId, { confidence: shownConfidence });
      setFresh(answer.verdict ?? null);
      onAnswered();
    } catch (error: unknown) {
      setFailure(errorOf(error, t));
    } finally {
      setPending(false);
    }
  }

  const canAnswer = card.kind === "choice" ? chosen !== null : text.trim() !== "";
  const formError = failure !== null && !isJudgeCode(failure.code) && phase === "form" ? failure : null;
  const systemDown = failure !== null && failure.code === null && phase === "form";

  const tone = phase === "notYet" ? "warning" : "accent";
  const shownChoice = readOnly ? card.answer?.chosen ?? null : chosen;

  return (
    <article className="check-card" aria-busy={pending || undefined} aria-labelledby={`stem-${card.id}`}>
      {caption}
      <p className="stem" id={`stem-${card.id}`}>
        {card.stem}
      </p>

      {card.kind === "choice" ? (
        <RadioGroup
          label={card.stem}
          values={card.options}
          selected={shownChoice}
          echo={readOnly}
          onSelect={(index) => {
            if (!readOnly && !awaitingJudge) {
              setChosen(index);
              setFailure(null);
            }
          }}
          disabled={readOnly || pending || awaitingJudge || busy}
          tone={tone}
        />
      ) : (
        <textarea
          className="free-answer"
          value={readOnly ? card.answer?.text ?? "" : awaitingJudge ? card.answer?.text ?? text : text}
          onChange={(event) => setText(event.target.value)}
          disabled={readOnly || pending || awaitingJudge || busy}
          aria-labelledby={`stem-${card.id}`}
          rows={3}
        />
      )}

      <p className="field-label">{t("card.confidence")}</p>
      <RadioGroup
        label={t("card.confidence")}
        values={CONFIDENCE_STOPS}
        scale
        echo={readOnly}
        selected={confidenceIndex}
        onSelect={(index) => {
          if (index !== null) setConfidence(CONFIDENCE_STOPS[index] ?? DEFAULT_CONFIDENCE);
        }}
        disabled={readOnly || pending || awaitingJudge || busy}
        tone="accent"
      />

      <details className="reasoning">
        <summary>{t("card.reasoning")}</summary>
        <textarea
          aria-label={t("card.reasoning")}
          value={reasoning}
          onChange={(event) => setReasoning(event.target.value)}
          disabled={readOnly || pending || awaitingJudge || busy}
          rows={2}
        />
      </details>

      {readOnly ? (
        <>
          {answeredLine}
          {verdictBlock}
        </>
      ) : (
        <>
          {phase === "pending" && (
            <p role="status" className="card-pending">
              {t("card.pending")}
            </p>
          )}
          {gradeAgain}
          {formError !== null && (
            <p role="alert" className={systemDown ? "card-error" : "card-form-error"}>
              {formError.message}
            </p>
          )}
          <div className="card-actions">
            <button type="button" className="primary" disabled={!answerable || !canAnswer || pending || busy} onClick={() => void send(false)}>
              {t("card.answer")}
            </button>
            <button type="button" className="ghost" disabled={!answerable || pending || busy} onClick={() => void send(true)}>
              {t("card.dontknow")}
            </button>
          </div>
          <p className="card-hint">{t("card.hint")}</p>
        </>
      )}
    </article>
  );
}
