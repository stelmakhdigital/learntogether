import { newId, systemClock, type Clock } from "@lth/domain";
import type { Db } from "../db.ts";
import { RefusedError } from "../errors.ts";
import { appendEvent } from "./events.ts";

export const RELATIONS = ["holds", "partial", "absent", "confused"] as const;

/** How many observations one probe may record. Pinned by a test. */
export const MAX_PROBE_OBSERVATIONS = 100;
export type Relation = (typeof RELATIONS)[number];

export type Observation = {
  id: string;
  session_id: string;
  sign: string;
  relation: Relation;
  note: string | null;
  created_at: string;
};

export type ObservationInput = { sign: string; relation: Relation; note?: string };

/**
 * What the teacher observed about how much of the topic the learner holds.
 * Observations are added, never rewritten: a later look is a new fact, and the
 * lesson keeps the trail of changing understanding instead of a current mood.
 */
export function recordObservations(
  db: Db,
  input: { sessionId: string; observations: readonly ObservationInput[]; now?: Clock },
): Observation[] {
  if (input.observations.length === 0) throw new RefusedError("probe_empty", "замер без наблюдения ничего не измеряет");
  if (input.observations.length > MAX_PROBE_OBSERVATIONS) {
    throw new RefusedError("probe_too_many", `за один замер — не больше ${MAX_PROBE_OBSERVATIONS} наблюдений, разби на несколько`);
  }

  const rows = input.observations.map((row) => {
    const sign = row.sign.trim();
    if (sign === "") throw new RefusedError("observation_sign_missing", "у наблюдения должен быть признак");
    if (!(RELATIONS as readonly string[]).includes(row.relation)) {
      throw new RefusedError("observation_relation_unknown", `отношения «${row.relation}» нет в списке ${RELATIONS.join(", ")}`);
    }
    const note = row.note?.trim();
    return { sign, relation: row.relation, ...(note && note !== "" ? { note } : {}) };
  });

  const id = newId("obs");
  const now = (input.now ?? systemClock)().toISOString();

  return db.transaction(() => {
    const insert = db.prepare("insert into observation (id, session_id, sign, relation, note, created_at) values (?, ?, ?, ?, ?, ?)");
    const written: Observation[] = [];
    for (const row of rows) {
      const observation: Observation = { id: `${id}_${written.length}`, session_id: input.sessionId, ...row, note: row.note ?? null, created_at: now };
      insert.run(observation.id, observation.session_id, observation.sign, observation.relation, observation.note, now);
      written.push(observation);
    }
    appendEvent(db, {
      sessionId: input.sessionId,
      type: "probe",
      actor: "teacher",
      payload: { observations: written.map((row) => ({ sign: row.sign, relation: row.relation })) },
      ...(input.now ? { now: input.now } : {}),
    });
    return written;
  })();
}

export function observations(db: Db, sessionId: string): Observation[] {
  return db.prepare("select * from observation where session_id = ? order by rowid").all(sessionId) as Observation[];
}

/** Relations counted in the base — the fact block shows counts, not rows. */
export function observationCounts(db: Db, sessionId: string): { relation: Relation; count: number }[] {
  return db
    .prepare("select relation, count(*) as count from observation where session_id = ? group by relation")
    .all(sessionId) as { relation: Relation; count: number }[];
}
