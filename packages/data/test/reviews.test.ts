import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createCard, migrate, openDb, reviewNode, reviewStats, upsertNode } from "../src/index.ts";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

test("the panel counts memory states and lays the week's due dates out", () => {
  const db = openDb(":memory:");
  migrate(db, MIGRATIONS, ":memory:");
  let nowMs = Date.parse("2026-06-01T12:00:00Z");
  const clock = () => new Date(nowMs);

  const fresh = reviewStats(db, clock);
  assert.deepEqual(fresh.states, { new: 0, learning: 0, review: 0, relearning: 0 });
  assert.equal(fresh.dueToday, 0);
  assert.equal(fresh.forecast.length, 8);

  const a = upsertNode(db, { title: "Энтропия" }, clock);
  const b = upsertNode(db, { title: "Температура" }, clock);
  createCard(db, { nodeId: a.id, cue: "что", points: ["мера"] }, clock);
  createCard(db, { nodeId: b.id, cue: "что", points: ["мера"] }, clock);

  reviewNode(db, a.id, "correct", undefined, clock); // a enters review, due in a few days
  reviewNode(db, b.id, "incorrect", undefined, clock); // b stays learning, due within minutes

  const seen = reviewStats(db, clock);
  assert.equal(seen.states.learning, 2, "первый вердикт ведёт по шагам обучения, не сразу в review");
  assert.equal(seen.states.review, 0);
  assert.equal(seen.dueToday, 2, "сегодняшние сроки — сегодняшняя штанга");
  assert.equal(seen.forecast[0]?.count, 2);

  nowMs += 3 * 86_400_000; // three days pass
  const later = reviewStats(db, clock);
  assert.equal(later.dueToday, 2, "долг копится на сегодня");
  assert.equal(later.forecast.reduce((acc, d) => acc + d.count, 0), 2);
});
