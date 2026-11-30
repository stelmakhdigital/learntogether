import test from "node:test";
import assert from "node:assert/strict";
import {
  AGAIN,
  DECAY,
  DESIRED_RETRIEVABILITY,
  EASY,
  FACTOR,
  GOOD,
  HARD,
  MAX_INTERVAL_DAYS,
  MIN_INTERVAL_DAYS,
  UNREVIEWED,
  initialDifficulty,
  intervalFor,
  isDue,
  lapseStability,
  nextDifficulty,
  ratingForVerdict,
  recallStability,
  retrievability,
  schedule,
  type ReviewState,
} from "../src/index.ts";

/** Feeds one rating sequence back into the scheduler, same-day gaps aside. */
function play(ratings: readonly (1 | 2 | 3 | 4)[], gap = (s: ReviewState) => Math.max(1, s.stability)): { intervals: number[]; final: ReviewState; states: ReviewState[] } {
  let state: ReviewState = UNREVIEWED;
  const intervals: number[] = [];
  const states: ReviewState[] = [];
  for (const rating of ratings) {
    const out = schedule(state, rating, gap(state));
    intervals.push(out.intervalDays);
    state = { stability: out.stability, difficulty: out.difficulty, reps: out.reps, lapses: out.lapses };
    states.push(state);
  }
  return { intervals, final: state, states };
}

test("the forgetting curve is pinned to its own definition: r = 0.9 exactly at t = S", () => {
  // DECAY/FACTOR are not tuned numbers: FACTOR is what makes r(S)=0.9 true.
  assert.equal(FACTOR, 0.9 ** (1 / DECAY) - 1);
  for (const stability of [0.5, 1, 5.8, 100, 3000]) {
    assert.ok(Math.abs(retrievability(stability, stability) - 0.9) < 1e-12, `r(S) для S=${stability}`);
  }
});

test("retrievability: 1 at the moment of review, then monotonically down, never outside [0,1]", () => {
  assert.equal(retrievability(10, 0), 1);
  assert.equal(retrievability(10, -1), 1);
  const marks = [1, 3, 10, 30, 400, 40_000].map((t) => retrievability(10, t));
  assert.deepEqual(
    [...marks].sort((a, b) => b - a),
    marks,
    "кривая обязана убывать со временем",
  );
  for (const value of marks) assert.ok(value > 0 && value <= 1);
  assert.ok(retrievability(10, 40_000) < 0.05, "забытая карточка почти не вспоминается");
  assert.equal(retrievability(0, 5), 0, "неотвеченный узел не имеет устойчивости");
});

test("interval round-trips the stability at the wanted retention and stays inside its rails", () => {
  for (const stability of [1, 2.4, 7.5, 321]) {
    // interval(S) is the day at which r hits 0.9 — the round trip is the definition.
    assert.ok(Math.abs(intervalFor(stability) - stability) <= 1, `S=${stability}`);
    assert.ok(Math.abs(retrievability(stability, intervalFor(stability)) - DESIRED_RETRIEVABILITY) < 0.05);
  }
  assert.equal(intervalFor(0), MIN_INTERVAL_DAYS);
  assert.equal(intervalFor(1e9), MAX_INTERVAL_DAYS, "предел интервала закреплён, а не мечтан");
  // Lower wanted retention means «wait longer before asking again».
  assert.ok(intervalFor(30, 0.7) > intervalFor(30, 0.95));
  assert.throws(() => intervalFor(10, 0), RangeError);
  assert.throws(() => intervalFor(Number.NaN), RangeError);
});

test("a run of good answers only ever moves the interval forward", () => {
  const { intervals } = play([GOOD, GOOD, GOOD, GOOD, GOOD, GOOD, GOOD, GOOD, GOOD, GOOD]);
  for (let i = 1; i < intervals.length; i += 1) {
    assert.ok(intervals[i]! > intervals[i - 1]!, `шаг ${i}: ${intervals[i - 1]} → ${intervals[i]}`);
  }
  assert.ok(intervals[0]! >= 2 && intervals[0]! <= 5, "первый good — несколько дней");
  assert.ok(intervals[3]! > 30, "четвёртый good — уже месяц и больше");
  assert.ok(intervals.includes(MAX_INTERVAL_DAYS), "цепочка упирается в предел, а не растёт в бесконечность");
  assert.equal(intervals[intervals.length - 1], MAX_INTERVAL_DAYS);
});

test("again collapses the interval, the good after it rebuilds it from the floor", () => {
  const before = play([GOOD, GOOD, GOOD]);
  const after = schedule(before.final, AGAIN, before.final.stability);
  assert.ok(after.intervalDays < before.intervals[2]! / 2, `after again: ${after.intervalDays} vs ${before.intervals[2]}`);
  assert.equal(after.lapses, 1);
  const back = schedule(after, GOOD, after.intervalDays);
  assert.ok(back.intervalDays > after.intervalDays, "good после again снова растит интервал");
});

test("first reviews are pinned: the same rating always lands the same first interval", () => {
  const first = [AGAIN, HARD, GOOD, EASY].map((rating) => schedule(UNREVIEWED, rating, 0).intervalDays);
  assert.deepEqual(first, [1, 1, 2, 6]);
  const difficulty = [AGAIN, HARD, GOOD, EASY].map((rating) => initialDifficulty(rating));
  assert.deepEqual(difficulty, [8, 7, 6, 5], "again делает узел труднее, easy — легче");
});

test("a whole synthetic run is reproducible: every interval of every step is pinned", () => {
  const { intervals, final } = play([GOOD, GOOD, GOOD, AGAIN, GOOD, HARD, EASY, AGAIN, GOOD]);
  assert.deepEqual(intervals, [2, 8, 21, 1, 4, 7, 29, 2, 4]);
  assert.deepEqual(final, { stability: 4.265_354_690_049_482, difficulty: 6.768_229_166_666_666, reps: 9, lapses: 2 });
});

test("at the same state, hard grows less than good, good less than easy", () => {
  const state: ReviewState = { stability: 20, difficulty: 6, reps: 4, lapses: 0 };
  const r = retrievability(state.stability, state.stability);
  const hard = recallStability(state, HARD, r);
  const good = recallStability(state, GOOD, r);
  const easy = recallStability(state, EASY, r);
  assert.ok(hard < good && good < easy, `${hard} < ${good} < ${easy}`);
  assert.ok(hard > state.stability && good > state.stability, "любое вспоминание растит устойчивость");
});

test("a harder node grows slower than an easy one at the same stability", () => {
  const easy: ReviewState = { stability: 20, difficulty: 3, reps: 4, lapses: 0 };
  const hard: ReviewState = { stability: 20, difficulty: 9, reps: 4, lapses: 0 };
  assert.ok(recallStability(hard, GOOD, 0.9) < recallStability(easy, GOOD, 0.9));
});

test("a lapse keeps what was learned: partial collapse, never zero, never above itself", () => {
  const state: ReviewState = { stability: 100, difficulty: 6, reps: 10, lapses: 0 };
  const lapsed = lapseStability(state, 0.9);
  assert.ok(lapsed > 0 && lapsed < state.stability, `${lapsed}`);
  // Bigger stability lapses to a bigger value: the older knowledge is not erased equal.
  assert.ok(lapseStability({ ...state, stability: 400 }, 0.9) > lapsed);
  // Проваленная карточка, которую ещё можно было вспомнить (r высокий),
  // восстанавливается медленнее, чем совсем забытая: FSRS читает сбой как
  // поломку живой памяти, а не как отсутствие следа.
  assert.ok(lapseStability(state, 0.1) > lapsed);
});

test("difficulty moves with the rating, is damped at the top and pulled back to the middle", () => {
  const top: ReviewState = { stability: 10, difficulty: 10, reps: 5, lapses: 3 };
  assert.equal(nextDifficulty(top, AGAIN), 10, "потолок трудности");
  assert.ok(nextDifficulty(top, EASY) < 10, "easy снижает даже самый трудный узел");
  assert.ok(nextDifficulty(top, EASY) > initialDifficulty(EASY), "одно easy не обнуляет историю");
  const fresh: ReviewState = { stability: 10, difficulty: 1, reps: 5, lapses: 0 };
  assert.ok(nextDifficulty(fresh, AGAIN) > 1);
});

test("a same-day review does not grow long-term stability (short-term stability is not modelled yet)", () => {
  const first = schedule(UNREVIEWED, GOOD, 0);
  const sameDay = schedule(
    { stability: first.stability, difficulty: first.difficulty, reps: first.reps, lapses: 0 },
    GOOD,
    0,
  );
  assert.equal(sameDay.stability, first.stability);
  assert.equal(sameDay.reps, 2);
  assert.equal(sameDay.retrievability, 1);
});

test("a card forgotten for years still schedules: the curve does not blow up", () => {
  const out = schedule({ stability: 10, difficulty: 5, reps: 3, lapses: 0 }, GOOD, 3650);
  assert.ok(Number.isFinite(out.stability) && out.stability > 10);
  assert.ok(out.intervalDays <= MAX_INTERVAL_DAYS);
  assert.ok(out.retrievability < 0.2);
});

test("garbage in is refused, not quietly scheduled", () => {
  const state: ReviewState = { stability: 10, difficulty: 5, reps: 1, lapses: 0 };
  assert.throws(() => schedule(state, 5 as 1, 1), RangeError);
  assert.throws(() => schedule(state, 0 as 1, 1), RangeError);
  assert.throws(() => schedule(state, GOOD, -1), RangeError);
  assert.throws(() => schedule({ ...state, stability: Number.NaN }, GOOD, 1), RangeError);
  assert.throws(() => schedule({ ...state, reps: -1 }, GOOD, 1), RangeError);
  assert.throws(() => schedule(state, GOOD, Number.POSITIVE_INFINITY), RangeError);
});

test("isDue says yes only once the predicted recall has fallen under the floor", () => {
  assert.equal(isDue(10, 0), false);
  assert.equal(isDue(10, 5), false);
  assert.equal(isDue(10, 10), true, "на S порог 0.9 ровно достигнут");
  assert.equal(isDue(10, 30), true);
  assert.equal(isDue(10, 5, 0.5), false, "более низкий порог не зовёт раньше");
});

test("a verdict rates the memory: status decides, confidence says what it cost", () => {
  assert.equal(ratingForVerdict({ status: "passed", unknown: false, confidence: 70 }), GOOD);
  assert.equal(ratingForVerdict({ status: "passed", unknown: false, confidence: 50 }), GOOD);
  assert.equal(ratingForVerdict({ status: "not_yet", unknown: false, confidence: 100 }), AGAIN,
    "уверенность не спасает неверный ответ");
  assert.equal(ratingForVerdict({ status: "not_yet", unknown: true, confidence: 0 }), AGAIN);
  assert.equal(ratingForVerdict({ status: "passed", unknown: true, confidence: 100 }), AGAIN,
    "«не знаю» — это провал, даже если в строке лежит прошедший вердикт");
});

test("the rating turns at the outer stops of the confidence scale, edges included", () => {
  // Stops of the answer card: 0 · 30 · 50 · 70 · 90 · 100 — the thresholds are
  // stops, so no reachable confidence is left undecided.
  assert.equal(ratingForVerdict({ status: "passed", unknown: false, confidence: 90 }), EASY, "90 — верхний стоп");
  assert.equal(ratingForVerdict({ status: "passed", unknown: false, confidence: 89 }), GOOD, "чуть ниже — уже не easy");
  assert.equal(ratingForVerdict({ status: "passed", unknown: false, confidence: 100 }), EASY);
  assert.equal(ratingForVerdict({ status: "passed", unknown: false, confidence: 30 }), HARD, "30 — нижний стоп");
  assert.equal(ratingForVerdict({ status: "passed", unknown: false, confidence: 31 }), GOOD);
  assert.equal(ratingForVerdict({ status: "passed", unknown: false, confidence: 0 }), HARD,
    "уверенность в ноль — вспомнил через силу");
});

test("a confidence outside the scale is refused, not rated", () => {
  for (const bad of [-1, 101, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => ratingForVerdict({ status: "passed", unknown: false, confidence: bad }), RangeError);
  }
});
