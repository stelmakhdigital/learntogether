// What the repetition panel says: how the memory states are spread and where
// the due dates fall. Numbers only — the screen decides how to draw them.
import { systemClock, type Clock } from "@lth/domain";
import type { Db } from "../migrate.ts";


/** The spaced-repetition panel's numbers: how many nodes sit in each memory
 * state, and how many cards fall due over the coming week. Buckets are named
 * by the learner's calendar day relative to the injected clock, so the panel
 * says «today» the way the day-start rule means it. */
export function reviewStats(db: Db, now: Clock = systemClock): {
  states: { new: number; learning: number; review: number; relearning: number };
  dueToday: number;
  forecast: { day: number; count: number }[];
} {
  const states = { new: 0, learning: 0, review: 0, relearning: 0 };
  const rows = db.prepare("select fsrs_state as state, count(*) as n from node group by fsrs_state").all() as {
    state: keyof typeof states;
    n: number;
  }[];
  for (const row of rows) states[row.state] = row.n;

  const today = now().toISOString().slice(0, 10);
  const horizon = new Date(Date.parse(`${today}T00:00:00Z`) + 8 * 86_400_000).toISOString();
  const due = db
    .prepare(
      `select substr(n.due_at, 1, 10) as day, count(*) as n
       from card c join node n on n.id = c.node_id
       where n.due_at is not null and n.due_at <= ?
       group by day order by day`,
    )
    .all(horizon) as { day: string; n: number }[];
  let dueToday = 0;
  const forecast: { day: number; count: number }[] = [];
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  for (const row of due) {
    let dayIndex = Math.round((Date.parse(`${row.day}T00:00:00Z`) - todayMs) / 86_400_000);
    if (dayIndex < 0) dayIndex = 0; // overdue lands on today's bar: the debt is today's
    if (dayIndex > 7) continue;
    if (dayIndex === 0) dueToday += row.n;
    while (forecast.length < dayIndex) forecast.push({ day: forecast.length, count: 0 });
    forecast[dayIndex] = { day: dayIndex, count: (forecast[dayIndex]?.count ?? 0) + row.n };
  }
  while (forecast.length < 8) forecast.push({ day: forecast.length, count: 0 });
  return { states, dueToday, forecast };
}
