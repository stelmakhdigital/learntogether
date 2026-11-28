import { newId, systemClock, type Clock } from "@lth/domain";
import type { Db } from "../db.ts";

export type EventActor = "teacher" | "learner" | "server";

export type EventRow = {
  id: string;
  session_id: string;
  seq: number;
  type: string;
  actor: EventActor;
  payload: unknown;
  created_at: string;
};

/**
 * Appends to the lesson transcript. There is deliberately no update or delete
 * here, and the database refuses both (M-12): what the learner answered stays
 * as it was answered, and a verdict cannot be rewritten behind their back.
 */
export function appendEvent(
  db: Db,
  input: { sessionId: string; type: string; actor: EventActor; payload?: unknown; now?: Clock },
): EventRow {
  const payload = input.payload ?? {};
  const createdAt = (input.now ?? systemClock)().toISOString();
  const id = newId("evt");

  return db.transaction((): EventRow => {
    const last = db
      .prepare("select coalesce(max(seq), 0) as seq from event where session_id = ?")
      .get(input.sessionId) as { seq: number };
    db.prepare(
      "insert into event (id, session_id, seq, type, actor, payload, created_at) values (?, ?, ?, ?, ?, ?, ?)",
    ).run(id, input.sessionId, last.seq + 1, input.type, input.actor, JSON.stringify(payload), createdAt);
    return {
      id,
      session_id: input.sessionId,
      seq: last.seq + 1,
      type: input.type,
      actor: input.actor,
      payload,
      created_at: createdAt,
    };
  })();
}

/** Events of one lesson in order. A broken payload is an error, not a null. */
export function listEvents(
  db: Db,
  sessionId: string,
  options: { limit?: number; afterSeq?: number } = {},
): EventRow[] {
  const rows = db
    .prepare(
      "select id, session_id, seq, type, actor, payload, created_at from event where session_id = ? and seq > ? order by seq limit ?",
    )
    .all(sessionId, options.afterSeq ?? 0, options.limit ?? 200) as Record<string, string | number>[];

  return rows.map((row) => {
    const id = String(row.id);
    try {
      return {
        id,
        session_id: String(row.session_id),
        seq: Number(row.seq),
        type: String(row.type),
        actor: String(row.actor) as EventActor,
        payload: JSON.parse(String(row.payload)) as unknown,
        created_at: String(row.created_at),
      };
    } catch (cause) {
      throw new Error(`событие ${id} хранит не JSON`, { cause });
    }
  });
}

export function lastEventSeq(db: Db, sessionId: string): number {
  return (db.prepare("select coalesce(max(seq), 0) as seq from event where session_id = ?").get(sessionId) as { seq: number })
    .seq;
}
