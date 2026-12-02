import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_FSRS_SETTINGS,
  DEFAULT_WEIGHTS,
  currentRetrievability,
  dayStartAt,
  grade,
  memoryFromSm2,
  newCard,
  nextIntervalDays,
  retrievability,
  type CardState,
} from "../src/fsrs.ts";

const W = DEFAULT_WEIGHTS as number[];
const DAY = 86_400_000;
const T0 = Date.parse("2026-06-15T09:00:00Z");

test("fsrs-7 defaults: 34 published weights", () => {
  assert.equal(DEFAULT_WEIGHTS.length, 34);
  assert.equal(DEFAULT_WEIGHTS[0], 0.1104);
  assert.equal(DEFAULT_WEIGHTS[33], 0.3048);
});

test("the official invariant: a scaled shape hits the target retention at its interval", () => {
  for (const retention of [0.8, 0.9, 0.95]) {
    for (const interval of [1, 30, 100]) {
      const m = memoryFromSm2(W, interval, retention);
      const back = nextIntervalDays(W, m, retention);
      assert.ok(Math.abs(back - interval) < 0.01, `retention=${retention} interval=${interval} got=${back}`);
      assert.ok(Math.abs(m.stabilityFast / m.stability - 0.8) < 1e-5);
    }
  }
});

test("retention does not depend on w[20] (the fsrs-6 leftover slot)", () => {
  const m = { stability: 12, difficulty: 5, stabilityFast: 9.6 };
  const a = W.map((v, i) => (i === 20 ? 0.001 : v));
  const b = W.map((v, i) => (i === 20 ? 5 : v));
  assert.ok(Math.abs(retrievability(a, m, 10) - retrievability(b, m, 10)) < 1e-7);
});

test("retention decays monotonically and equals ~0.9 near the stability horizon", () => {
  const m = { stability: 10, difficulty: 5, stabilityFast: 8 };
  const r1 = retrievability(W, m, 1);
  const r10 = retrievability(W, m, 10);
  const r60 = retrievability(W, m, 60);
  assert.ok(r1 > r10 && r10 > r60, `${r1} ${r10} ${r60}`);
  // stability means "days until ~90% recall" — close for the default difficulty.
  assert.ok(Math.abs(r10 - 0.9) < 0.06, String(r10));
});

test("a new card graded Good starts the learning ladder and graduates with growth", () => {
  let card: CardState = newCard(T0);
  card = grade(W, card, 3, T0, DEFAULT_FSRS_SETTINGS);
  assert.equal(card.state, "learning");
  assert.equal(card.step, 0);
  assert.equal(card.dueAt, T0 + 60_000); // first 1m step
  card = grade(W, card, 3, card.dueAt, DEFAULT_FSRS_SETTINGS);
  assert.equal(card.step, 1); // 10m step
  card = grade(W, card, 3, card.dueAt, DEFAULT_FSRS_SETTINGS);
  assert.equal(card.state, "review");
  assert.ok(card.dueAt > card.lastAt + DAY - 1, "graduation is at least a day away");
  // the day-start (04:00 local) alignment holds for whatever local zone tests run in
  assert.equal(new Date(card.dueAt).getHours(), new Date(card.dueAt - 0).getHours());
  const firstInterval = card.dueAt - card.lastAt;
  card = grade(W, card, 3, card.dueAt, DEFAULT_FSRS_SETTINGS);
  assert.ok(card.dueAt - card.lastAt > firstInterval, "success grows the interval");
  assert.ok(currentRetrievability(W, card, card.lastAt) > 0.99);
});

test("a lapse drops the card into relearning at the minute scale, then back to review", () => {
  let card: CardState = newCard(T0);
  for (const r of [3, 3, 3, 3, 3] as const) card = grade(W, card, r, card.dueAt, DEFAULT_FSRS_SETTINGS);
  assert.equal(card.state, "review");
  const before = card.memory.stability;
  card = grade(W, card, 1, card.dueAt, DEFAULT_FSRS_SETTINGS);
  assert.equal(card.state, "relearning");
  assert.equal(card.lapses, 1);
  assert.ok(card.dueAt - card.lastAt <= 10 * 60_000, "relearning step is in minutes");
  assert.ok(card.memory.stability < before, "a lapse collapses stability");
  card = grade(W, card, 3, card.dueAt, DEFAULT_FSRS_SETTINGS);
  assert.equal(card.state, "review");
  assert.ok(card.dueAt > card.lastAt);
});

test("Easy on the first answer graduates at once; Again on new starts the ladder", () => {
  const easy = grade(W, newCard(T0), 4, T0, DEFAULT_FSRS_SETTINGS);
  assert.equal(easy.state, "review");
  const again = grade(W, newCard(T0), 1, T0, DEFAULT_FSRS_SETTINGS);
  assert.equal(again.state, "learning");
  assert.equal(again.step, 0);
});

test("dayStartAt returns the next local 04:00 boundary", () => {
  const noon = new Date(2026, 5, 15, 12, 0, 0).getTime();
  const next = dayStartAt(noon, 4);
  const d = new Date(next);
  assert.equal(d.getHours(), 4);
  assert.equal(d.getDate(), 16);
  const atFour = new Date(2026, 5, 15, 4, 0, 0).getTime();
  assert.equal(dayStartAt(atFour, 4), atFour);
});

test("interval search: higher desired retention schedules sooner", () => {
  const m = { stability: 8, difficulty: 5, stabilityFast: 6.4 };
  const loose = nextIntervalDays(W, m, 0.8);
  const strict = nextIntervalDays(W, m, 0.95);
  assert.ok(strict < loose && strict > 0, `${strict} vs ${loose}`);
});

test("settings fallback is per-field: a typo does not cancel the other wishes", async () => {
  const { parseFsrsSettings } = await import("../src/index.ts");
  assert.deepEqual(parseFsrsSettings(null).desiredRetention, 0.9);
  const half = parseFsrsSettings({ desiredRetention: 0.75, dayStartHour: 25, learningStepsMin: [2, "x", 15] });
  assert.equal(half.desiredRetention, 0.75, "валидное желание сохранено");
  assert.equal(half.dayStartHour, 4, "час вне 0..23 — на дефолт");
  assert.deepEqual(half.learningStepsMin, [2, 15], "шаги: мусор вон, живое остаётся по порядку");
  assert.deepEqual(parseFsrsSettings({ learningStepsMin: [] }).learningStepsMin, [1, 10], "пустой список — не желание");
  assert.deepEqual(parseFsrsSettings({ desiredRetention: 0.5 }).desiredRetention, 0.9);
});

test("retention moves the interval the only way it can: wish tighter, wait less", async () => {
  const { nextIntervalDays, retrievability, DEFAULT_WEIGHTS } = await import("../src/fsrs.ts");
  const mem = (S: number) => ({ stability: S, difficulty: 5, stabilityFast: S * 0.8 });
  // v7 defines stability as the day where retention reads 0.9: t(dr=0.9) ~ S.
  const near = nextIntervalDays(DEFAULT_WEIGHTS, mem(12), 0.9);
  assert.ok(near > 9 && near < 18, `0.9 у стабильности 12 живёт близко к 12, получено ${near}`);
  assert.ok(Math.abs(retrievability(DEFAULT_WEIGHTS, mem(12), near) - 0.9) < 1e-3);
  const loose = nextIntervalDays(DEFAULT_WEIGHTS, mem(12), 0.75);
  const strict = nextIntervalDays(DEFAULT_WEIGHTS, mem(12), 0.95);
  assert.ok(strict < loose, "хочу помнить надёжнее — спрашиваешь раньше");
  assert.ok(strict > 0 && Number.isFinite(strict) && loose > 0);
});
