import test from "node:test";
import assert from "node:assert/strict";
import { filterSessions } from "../src/lib/sessions.ts";
import type { SessionRow } from "../src/api.ts";

const row = (id: string, title: string, waiting: 0 | 1): SessionRow => ({
  id,
  title,
  created_at: "2026-01-01T00:00:00Z",
  phase: "teaching",
  waiting,
});

test("search is a substring on title, waiting lessons float to the top", () => {
  const rows = [row("a", "Энтропия", 0), row("b", "Степень", 1), row("c", "энтропия меры", 0)];
  assert.deepEqual(
    filterSessions(rows, "", "all").map((r) => r.id),
    ["b", "a", "c"],
  );
  assert.deepEqual(
    filterSessions(rows, "ЭНТРО", "all").map((r) => r.id),
    ["a", "c"],
  );
  assert.deepEqual(
    filterSessions(rows, "", "waiting").map((r) => r.id),
    ["b"],
  );
});

test("the reviews ledger never shows as a lesson in the sidebar", () => {
  const rows = [
    { id: "a", title: "повторения", phase: null, waiting: 0 },
    { id: "b", title: "энтропия", phase: null, waiting: 0 },
  ] as never;
  assert.deepEqual(
    filterSessions(rows, "", "all").map((s) => s.id),
    ["b"],
  );
});
