import test from "node:test";
import assert from "node:assert/strict";
import {
  BASE_DAYS,
  GROWTH,
  nextDueAt,
  retrievability,
  reviewIntervalDays,
  stabilityDays,
  TARGET_RETRIEVABILITY,
} from "../src/scheduler.ts";

test("stability follows the documented weights, level by level", () => {
  const reference = [0.5, 1.1, 2.42, 5.324, 11.7128, 25.76816];
  for (const [rating, expected] of reference.entries()) {
    assert.ok(Math.abs(stabilityDays(rating) - expected) < 1e-9, `рейтинг ${rating}`);
  }
});

test("the due date sits exactly where the curve drops to the target", () => {
  for (const rating of [0, 1, 2, 3, 4, 5] as const) {
    const s = stabilityDays(rating);
    const t = reviewIntervalDays(rating);
    assert.ok(Math.abs(retrievability(t, s) - TARGET_RETRIEVABILITY) < 1e-12, `R(due)=0.9 при r=${rating}`);
  }
});

test("more practice always means a longer hold", () => {
  for (let r = 1; r <= 5; r += 1) {
    assert.ok(reviewIntervalDays(r) > reviewIntervalDays(r - 1));
  }
});

test("the due date advances by the interval, nowhere else", () => {
  const now = "2026-01-01T12:00:00.000Z";
  assert.equal(nextDueAt(0, now), "2026-01-02T00:00:00.000Z");
  assert.equal(nextDueAt(1, now), "2026-01-02T14:24:00.000Z");
});

test("a rating outside 0..5 is refused, not extrapolated", () => {
  assert.throws(() => stabilityDays(6), /0..5/);
  assert.throws(() => stabilityDays(-1), /0..5/);
  assert.throws(() => stabilityDays(1.5), /0..5/);
  assert.equal(BASE_DAYS * Math.pow(GROWTH, 0), BASE_DAYS);
});
