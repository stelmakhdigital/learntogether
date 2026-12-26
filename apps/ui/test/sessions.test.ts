import test from "node:test";
import assert from "node:assert/strict";
import { filterSessions, formatWhen } from "../src/lib/sessions.ts";
import type { SessionRow } from "../src/api.ts";

const row = (id: string, title: string, waiting: 0 | 1, kind: "teach" | "practice" = "teach"): SessionRow => ({
  id,
  title,
  updated_at: "2026-12-01T00:00:00Z",
  created_at: "2026-01-01T00:00:00Z",
  phase: "teaching",
  kind,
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

test("the practice filter keeps practice sessions only", () => {
  const rows = [row("a", "Энтропия", 0), row("b", "Пилотирование", 0, "practice"), row("c", "Степень", 1, "practice")];
  assert.deepEqual(
    filterSessions(rows, "", "practice").map((r) => r.id),
    ["c", "b"],
  );
  assert.deepEqual(
    filterSessions(rows, "ЭНТРО", "practice").map((r) => r.id),
    [],
    "урок не пройдёт фильтр практики, каким бы близким ни было имя",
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

test("last-activity label: minutes, then hours, then days", () => {
  const now = Date.parse("2026-12-10T12:00:00Z");
  // единицы называет словарь; тест держит свою подделку, чтобы не тянуть i18n
  const t = (key: string, vars?: Record<string, string>) =>
    `${key}${vars?.["n"] ?? ""}`;
  const at = (iso: string) => formatWhen(iso, now, t);
  assert.equal(at("2026-12-10T11:55:00Z"), "when.m5");
  assert.equal(at("2026-12-10T09:00:00Z"), "when.h3");
  assert.equal(at("2026-12-06T12:00:00Z"), "when.d4");
  assert.equal(at("2026-12-10T12:30:00Z"), "when.m0");
});
