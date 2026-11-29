import { test } from "node:test";
import assert from "node:assert/strict";
import type { LessonEvent } from "../src/api.ts";
import {
  verdictReason,
  CONFIDENCE_STOPS,
  DEFAULT_CONFIDENCE,
  answeredWords,
  answerRequest,
  buildChecks,
  cardPhase,
  isJudgeCode,
  type CheckCard,
} from "../src/card.ts";

let counter = 0;
function event(type: string, payload: Record<string, unknown>): LessonEvent {
  counter += 1;
  return {
    id: `ev_${counter}`,
    seq: counter,
    created_at: "2026-07-29T09:00:00.000Z",
    actor: "teacher",
    type,
    payload,
  };
}

function cardFrom(events: LessonEvent[]): CheckCard {
  return buildChecks(events).cards[0]!;
}

test("the confidence ladder is exactly the design's stops", () => {
  assert.deepEqual([...CONFIDENCE_STOPS], [0, 30, 50, 70, 90, 100]);
  assert.equal(DEFAULT_CONFIDENCE, 70);
});

test("the answer carries shown coordinates; confidence is the chosen stop", () => {
  const sent = answerRequest({ kind: "choice", chosen: 2, text: "", reasoning: "  я так думал  ", confidence: 30, unknown: false });
  assert.deepEqual(sent, { confidence: 30, chosen: 2, reasoning: "я так думал" });
});

test("«не знаю» is honest: unknown with zero confidence, nothing else", () => {
  const sent = answerRequest({ kind: "choice", chosen: 1, text: "", reasoning: "", confidence: 90, unknown: true });
  assert.deepEqual(sent, { unknown: true, confidence: 0 });
});

test("a free answer travels as text, not as an index", () => {
  const sent = answerRequest({ kind: "explain", chosen: null, text: "because entropy", reasoning: "", confidence: 50, unknown: false });
  assert.deepEqual(sent, { confidence: 50, text: "because entropy" });
});

test("the card is built from the transcript and absorbs its rows", () => {
  const opened = event("check_opened", { check_id: "chk_1", kind: "choice", stem: "Что такое энтропия?", options: ["мера", "порядок"] });
  const answered = event("answer", { check_id: "chk_1", unknown: false, confidence: 70, option: "мера", chosen: 0 });
  const verdict = event("verdict", { check_id: "chk_1", status: "passed", reason: "match" });
  const { cards, absorbedEventIds } = buildChecks([opened, answered, verdict]);

  assert.equal(cards.length, 1);
  assert.equal(cards[0]!.open, false);
  assert.equal(cards[0]!.answer?.option, "мера");
  assert.equal(cards[0]!.verdict?.status, "passed");
  assert.deepEqual([...absorbedEventIds].sort(), [answered.id, opened.id, verdict.id].sort(), "its rows live in the card now");
});

test("an answered check without a verdict is open for the grader to retry", () => {
  const card = cardFrom([
    event("check_opened", { check_id: "chk_1", kind: "explain", stem: "Объясни", options: [] }),
    event("answer", { check_id: "chk_1", unknown: false, confidence: 50, text: "вот так" }),
  ]);
  assert.equal(card.open, true);
  assert.equal(cardPhase(card, false, null), "awaitingJudge");
});

test("the phase follows the verdict, and a fresh result wins until the feed catches up", () => {
  const opened = event("check_opened", { check_id: "chk_1", kind: "choice", stem: "?", options: ["a", "b"] });
  const card = cardFrom([opened]);
  assert.equal(cardPhase(card, false, null), "form");
  assert.equal(cardPhase(card, true, null), "pending");
  assert.equal(cardPhase({ ...card, verdict: { status: "not_yet", reason: "не совпало" } }, false, null), "notYet");
  assert.equal(cardPhase(card, false, { status: "passed", reason: "match" }), "passed");
});

test("two checks keep their own answers and outcomes", () => {
  const cards = buildChecks([
    event("check_opened", { check_id: "chk_1", kind: "choice", stem: "первый", options: ["a"] }),
    event("check_opened", { check_id: "chk_2", kind: "choice", stem: "второй", options: ["b"] }),
    event("verdict", { check_id: "chk_2", status: "passed", reason: "match" }),
  ]).cards;
  assert.equal(cards[0]!.open, true);
  assert.equal(cards[1]!.open, false);
});

test("the answered words are the learner's own", () => {
  const choice = answeredWords(
    { unknown: false, confidence: 70, option: "мера", chosen: 0, text: null },
    { unknown: "card.answer.unknown", option: "card.answer.unknown", choice: "feed.answer.choice" },
  );
  assert.equal(choice.words, "мера");
  const unknown = answeredWords(
    { unknown: true, confidence: 0, option: null, chosen: null, text: null },
    { unknown: "card.answer.unknown", option: "card.answer.unknown", choice: "feed.answer.choice" },
  );
  assert.equal(unknown.key, "card.answer.unknown");
});

test("grader refusals are told apart from the learner's own mistakes", () => {
  assert.equal(isJudgeCode("judge_unavailable"), true);
  assert.equal(isJudgeCode("judge_shape"), true);
  assert.equal(isJudgeCode("judge_failed"), true);
  assert.equal(isJudgeCode("answer_too_long"), false);
  assert.equal(isJudgeCode(null), false);
});

test("the verdict line is chosen from the code; an unknown code shows as it came", () => {
  assert.deepEqual(verdictReason({ status: "passed", reason: "matched", reason_code: "matched" }), { kind: "none" });
  assert.deepEqual(
    verdictReason({ status: "passed", reason: "reference_covered", reason_code: "reference_covered" }),
    { kind: "none" },
  );
  assert.deepEqual(
    verdictReason({ status: "not_yet", reason: "mismatched:3", reason_code: "mismatched" }),
    { kind: "key", key: "card.reason.mismatched" },
  );
  assert.deepEqual(
    verdictReason({ status: "not_yet", reason: "learner_unknown", reason_code: "unknown_admitted" }),
    { kind: "key", key: "card.reason.unknown" },
  );
  assert.deepEqual(
    verdictReason({ status: "not_yet", reason: "no_answer", reason_code: "no_answer" }),
    { kind: "key", key: "card.reason.no_answer" },
  );
  assert.deepEqual(
    verdictReason({ status: "not_yet", reason: "reference_item", reason_code: "reference_item" }),
    { kind: "key", key: "card.reason.reference-item" },
    "эхо эталона вырезано — экран говорит нейтральное своими словами",
  );
  assert.deepEqual(
    verdictReason({ status: "not_yet", reason: "нет опоры", reason_code: "judge_note", reason_data: { text: "нет опоры" } }),
    { kind: "raw", text: "нет опоры" },
  );
  assert.deepEqual(
    verdictReason({ status: "not_yet", reason: "код_из_будущего", reason_code: "код_из_будущего" }),
    { kind: "raw", text: "код_из_будущего" },
    "незнакомый код — дословно, без выдумывания перевода",
  );
  assert.deepEqual(
    verdictReason({ status: "not_yet", reason: "mismatched:1" }),
    { kind: "raw", text: "mismatched:1" },
    "событие без кода (старая запись) — как пришло",
  );
});
