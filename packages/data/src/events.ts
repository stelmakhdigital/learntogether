import { newId, systemClock, type Clock } from "@lth/domain";
import type { Db } from "./migrate.ts";

export type EventRow = {
  id: string;
  session_id: string;
  seq: number;
  type: string;
  actor: "teacher" | "learner" | "server";
  payload: unknown;
  created_at: string;
};

/**
 * The transcript is the lesson's memory: rows are appended, never rewritten.
 * `seq` is dense per session — readers may rely on `seq > known` meaning
 * «exactly the rows after what the reader holds».
 */
export function appendEvent(
  db: Db,
  input: { sessionId: string; type: string; actor: EventRow["actor"]; payload: unknown; now?: Clock },
): EventRow {
  const now = (input.now ?? systemClock)().toISOString();
  return db.transaction(() => {
    const last = db.prepare("select coalesce(max(seq), 0) as seq from event where session_id = ?").get(input.sessionId) as {
      seq: number;
    };
    const row: EventRow = {
      id: newId("evt"),
      session_id: input.sessionId,
      seq: last.seq + 1,
      type: input.type,
      actor: input.actor,
      payload: input.payload,
      created_at: now,
    };
    db.prepare(
      "insert into event (id, session_id, seq, type, actor, payload, created_at) values (?, ?, ?, ?, ?, ?, ?)",
    ).run(row.id, row.session_id, row.seq, row.type, row.actor, JSON.stringify(row.payload), row.created_at);
    return row;
  })();
}

/** One page of a lesson feed, and the hard ceiling a page may never cross. */
export const FEED_PAGE = 200;
export const FEED_MAX = 500;

/**
 * Read the transcript. Three readings, and the difference between them is the
 * whole point: `afterSeq` follows the tail (a live reader catching up), `last`
 * opens a lesson at its **end** (the oldest events are the least useful ones),
 * `beforeSeq` pages backwards through history. Every reading comes back
 * ascending, because the feed is a timeline, not a stack.
 */
export function listEvents(
  db: Db,
  sessionId: string,
  opts: { limit?: number; afterSeq?: number; last?: boolean; beforeSeq?: number } = {},
): EventRow[] {
  const limit = Math.max(1, Math.min(opts.limit ?? FEED_PAGE, FEED_MAX));
  const rows = (
    opts.last === true
      ? db.prepare(
          "select * from (select * from event where session_id = ? and seq < ? order by seq desc limit ?) order by seq",
        ).all(sessionId, opts.beforeSeq ?? Number.MAX_SAFE_INTEGER, limit)
      : db.prepare("select * from event where session_id = ? and seq > ? order by seq limit ?").all(
          sessionId,
          opts.afterSeq ?? 0,
          limit,
        )
  ) as (Omit<EventRow, "payload"> & { payload: string })[];
  return rows.map((row) => ({ ...row, payload: JSON.parse(row.payload) as unknown }));
}

/** Oldest seq in the transcript: a reader holding it knows whether it was
 * given the whole lesson or only its tail. */
export function headSeq(db: Db, sessionId: string): number {
  return (db.prepare("select coalesce(min(seq), 0) as seq from event where session_id = ?").get(sessionId) as {
    seq: number;
  }).seq;
}

export function tailSeq(db: Db, sessionId: string): number {
  return (db.prepare("select coalesce(max(seq), 0) as seq from event where session_id = ?").get(sessionId) as {
    seq: number;
  }).seq;
}
