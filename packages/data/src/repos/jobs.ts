import { newId, systemClock, type Clock } from "@lth/domain";
import type { Db } from "../migrate.ts";

export type JobStatus = "queued" | "running" | "done" | "failed";

export type JobRow = {
  id: string;
  kind: string;
  session_id: string;
  instruction: string;
  status: JobStatus;
  detail: string;
  payload: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
};

export function enqueueJob(
  db: Db,
  input: { kind: string; sessionId: string; instruction: string; payload?: string },
  now: Clock = systemClock,
): JobRow {
  if (input.instruction.trim() === "") throw new Error("работа без указания не заводится");
  const id = newId("jb");
  db.prepare(
    "insert into job (id, kind, session_id, instruction, payload, created_at) values (?, ?, ?, ?, ?, ?)",
  ).run(id, input.kind, input.sessionId, input.instruction, input.payload ?? "", now().toISOString());
  return getJob(db, id) as JobRow;
}

/** Claim the oldest queued job — one writer moves it out of the queue before
 * anyone works on it, so two servers on one file cannot double-run. */
export function claimQueuedJob(db: Db, now: Clock = systemClock): JobRow | null {
  const row = db
    .prepare("select id from job where status = 'queued' order by created_at limit 1")
    .get() as { id: string } | undefined;
  if (row === undefined) return null;
  db.prepare("update job set status = 'running', started_at = ? where id = ? and status = 'queued'").run(
    now().toISOString(),
    row.id,
  );
  const claimed = getJob(db, row.id);
  return claimed !== undefined && claimed.status === "running" ? claimed : null;
}

export function finishJob(db: Db, id: string, status: "done" | "failed", detail: string, now: Clock = systemClock): void {
  db.prepare("update job set status = ?, detail = ?, finished_at = ? where id = ?").run(
    status,
    detail.slice(0, 500),
    now().toISOString(),
    id,
  );
}

export function getJob(db: Db, id: string): JobRow | undefined {
  return db.prepare("select * from job where id = ?").get(id) as JobRow | undefined;
}

/** Rows carry their lesson's title: the agents panel names whose work it is,
 * and the screen must not fetch every session to label a line. */
export function listJobs(db: Db, limit = 20): (JobRow & { session_title: string | null })[] {
  return db
    .prepare(
      `select job.*, session.title as session_title
       from job left join session on session.id = job.session_id
       order by job.created_at desc limit ?`,
    )
    .all(Math.max(1, Math.min(limit, 100))) as (JobRow & { session_title: string | null })[];
}

/** After a crash, a job left 'running' is a promise the app broke: name it,
 * do not resume it — an interrupted model call may have written half a turn. */
export function abandonRunningJobs(db: Db, now: Clock = systemClock): number {
  const result = db
    .prepare("update job set status = 'failed', detail = 'сервер перезапустился посреди работы', finished_at = ? where status = 'running'")
    .run(now().toISOString());
  return result.changes;
}
