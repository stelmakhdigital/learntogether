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

export function listEvents(
  db: Db,
  sessionId: string,
  opts: { limit?: number; afterSeq?: number } = {},
): EventRow[] {
  const limit = Math.max(1, Math.min(opts.limit ?? 100, 500));
  const afterSeq = opts.afterSeq ?? 0;
  const rows = db
    .prepare("select * from event where session_id = ? and seq > ? order by seq limit ?")
    .all(sessionId, afterSeq, limit) as (Omit<EventRow, "payload"> & { payload: string })[];
  return rows.map((row) => ({ ...row, payload: JSON.parse(row.payload) as unknown }));
}

export function tailSeq(db: Db, sessionId: string): number {
  return (db.prepare("select coalesce(max(seq), 0) as seq from event where session_id = ?").get(sessionId) as {
    seq: number;
  }).seq;
}
