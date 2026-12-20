import test from "node:test";
import assert from "node:assert/strict";
import { brierScore, summarizeCalibration, type Observation } from "../src/calibration.ts";

const o = (confidence: number, correct: boolean): Observation => ({ confidence, correct });

test("honest and right scores zero, confident and wrong scores one", () => {
  // уверенность — процент: 100% это p=1, 60% это p=0.6
  assert.equal(brierScore([o(100, true)]), 0);
  assert.equal(brierScore([o(100, false)]), 1);
  assert.ok(Math.abs((brierScore([o(60, false)]) ?? 0) - 0.36) < 1e-12);
  // «не думал» = монета: ровно 0.25 ошибки в обе стороны
  assert.equal(brierScore([o(50, true)]), 0.25);
  assert.equal(brierScore([o(50, false)]), 0.25);
});

test("no observations is no data, not a perfect score", () => {
  assert.equal(brierScore([]), null);
  assert.equal(summarizeCalibration([]), null);
});

test("the summary names mean confidence, accuracy and the score", () => {
  const s = summarizeCalibration([o(80, true), o(80, false)]);
  assert.ok(s !== null);
  assert.equal(s.n, 2);
  assert.equal(s.meanConfidence, 80, "средняя уверенность называется в тех же процентах");
  assert.equal(s.accuracy, 0.5);
  // p=0.8: (0.8-1)^2 + (0.8-0)^2 = 0.04+0.64 = 0.68 / 2
  assert.ok(Math.abs(s.brier - 0.34) < 1e-12);
});
