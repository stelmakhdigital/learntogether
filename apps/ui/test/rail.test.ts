import test from "node:test";
import assert from "node:assert/strict";
import { trimPlan, type PlanNodeRow } from "../src/rail.ts";

const row = (n: number): PlanNodeRow => ({ id: `pln_${n}`, title: `узел ${n}`, why: "зачем", status: "queue" });

test("a plan up to the ceiling lives whole; past it the rail says how many more", () => {
  assert.deepEqual(trimPlan(Array.from({ length: 12 }, (_, i) => row(i))).rows.length, 12);
  assert.equal(trimPlan(Array.from({ length: 12 }, (_, i) => row(i))).more, 0);
  const over = trimPlan(Array.from({ length: 14 }, (_, i) => row(i)));
  assert.equal(over.rows.length, 10);
  assert.equal(over.more, 4, "14 узлов: показано 10, сказано «… ещё 4»");
});
