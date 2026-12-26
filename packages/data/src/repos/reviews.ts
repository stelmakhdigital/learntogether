// What the repetition panel says: how the memory states are spread and where
// the due dates fall. Numbers only — the screen decides how to draw them.
import { systemClock, type Clock } from "@lth/domain";
import { windowHorizon, type ReviewWindow } from "./card.ts";
import type { Db } from "../migrate.ts";

/** The three numbers the repetition band says before the first card: what is
 * open now, what was closed today, and how many cards the box holds at all.
 * A deck narrows all three to that deck, or the band would quote the world
 * above a filtered list. */
export function reviewQueueMeta(
  db: Db,
  now: Clock = systemClock,
  deckId?: string,
): { due: number; closedToday: number; total: number } {
  const at = now();
  const scope = deckId === undefined ? "" : " and c.deck_id = ?";
  const args = deckId === undefined ? [] : [deckId];
  const one = (sql: string, bound: unknown[]): number =>
    (db.prepare(sql).get(...bound) as { n: number }).n;
  return {
    due: one(
      `select count(*) as n from card c join node n on n.id = c.node_id
       where ((n.due_at is not null and n.due_at <= ?) or n.fsrs_state = 'new')${scope}`,
      [at.toISOString(), ...args],
    ),
    closedToday: one(
      `select count(*) as n from card c
       where c.last_result = 'correct' and substr(c.last_at, 1, 10) = ?${scope}`,
      [at.toISOString().slice(0, 10), ...args],
    ),
    total: one(`select count(*) as n from card c where 1 = 1${scope}`, args),
  };
}

/** How many cards the chosen window lets a person study, before the screen
 * asks for the first page. */
export function reviewWindowCount(db: Db, now: Clock = systemClock, window: ReviewWindow, deckId?: string): number {
  const scope = deckId === undefined ? "" : " and c.deck_id = ?";
  const args = deckId === undefined ? [] : [deckId];
  return (
    db
      .prepare(
        `select count(*) as n from card c join node n on n.id = c.node_id
         where (n.due_at is not null and n.due_at <= ?)${
           window === "today" ? " or n.fsrs_state = 'new'" : ""
         }${scope}`,
      )
      .get(windowHorizon(now(), window), ...args) as { n: number }
  ).n;
}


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
