// The review queue: which nodes come back to the learner, and in what order.
// The scheduler itself is pure (`@lth/domain` → repeat.ts); this file turns
// stored memory state into due dates and a queue, and writes answers back.
//
// Dates are stored as `%Y-%m-%dT%H:%M:%SZ` — second precision, always. SQLite
// compares `due_at <= ?` as TEXT, so a row written with milliseconds and a
// `now` written without them would order wrong on the 20th character. One
// formatter (`isoSecond`) writes and reads both sides of that comparison.
import {
  MAX_INTERVAL_DAYS,
  ratingForVerdict,
  retrievability,
  schedule,
  type Rating,
  type ReviewState,
} from "@lth/domain";
import type { Db } from "../db.ts";
import { RefusedError } from "../errors.ts";
import { appendEvent } from "./events.ts";

export const DAY_MS = 86_400_000;

/** Why the queue offered this node. The screen names the reason; we do not hide it. */
export const QUEUE_REASONS = ["due", "questioned", "neighbour", "early"] as const;
export type QueueReason = (typeof QUEUE_REASONS)[number];

/** How many nodes one queue read may name at most. */
export const QUEUE_LIMIT = 50;

/**
 * «Чуть раньше срока»: a card becomes offerable once `EARLY_FRACTION` of its
 * own interval has passed. A fraction, not a number of days — two days before
 * a ten-year card is nothing, two days before a two-day card is half its life.
 * A threshold on predicted recall would be worse here: the curve is flat near
 * 1, so 0.95 is already reached at half the interval (measured).
 */
export const EARLY_FRACTION = 0.9;

/** Memory state as stored, plus what the queue needs to speak. */
export type ClaimMemory = ReviewState & {
  id: string;
  text: string;
  session_id: string;
  status: string;
  reviewed_at: string;
  /**
   * Null on a row that came in beside the write paths (the birth trigger is an
   * insert trigger, and a direct update can clear it). The queue cannot name a
   * reason for such a row, so it skips it and counts it in `skipped`; a string
   * that does not read is the same case with a louder cause.
   */
  due_at: string | null;
};

export type QueueItem = Omit<ClaimMemory, "due_at"> & {
  /** Always a readable date: a row without one is skipped, not shown (§`skipped`). */
  due_at: string;
  /**
   * Predicted chance of recalling it right now, or null while the node has no
   * memory state yet — «не измерено» is a fact the screen is allowed to show,
   * 0 % would be a lie about a node the learner has never been asked about.
   */
  retrievability: number | null;
  /** Whole days past its due date (0 when it is not overdue). */
  overdue_days: number;
  reason: QueueReason;
};

/** One read of the queue: what to offer, and what was dropped and why counted. */
export type QueueRead = {
  reviews: QueueItem[];
  /**
   * Rows the queue had in hand and could not name a reason for: no date, or a
   * date that does not read. Any of the four reasons would have had to speak
   * about a schedule we cannot read, so the row is skipped — and skipping in
   * silence would hide how much of the graph the queue cannot reach, so the
   * count goes out with the answer.
   */
  skipped: number;
};

export type ReviewRecord = {
  claim_id: string;
  rating: Rating;
  interval_days: number;
  due_at: string;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  /** What the scheduler thought the recall was at the moment of the answer. */
  retrievability: number;
};

/** The one date format the storage speaks. */
export function isoSecond(at: Date): string {
  return at.toISOString().slice(0, 19) + "Z";
}

function moment(value: string): number {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) throw new RefusedError("bad_timestamp", `момент времени не читается: ${value}`);
  return ms;
}

function addDays(value: string, days: number): string {
  const capped = Math.min(days, MAX_INTERVAL_DAYS);
  return isoSecond(new Date(moment(value) + capped * DAY_MS));
}

/** Days between two stored moments, fractional (the forgetting curve is continuous). */
function elapsedDays(from: string, to: string): number {
  return Math.max(0, (moment(to) - moment(from)) / DAY_MS);
}

const COLUMNS = `id, text, session_id, status, stability, difficulty, reps, lapses, reviewed_at, due_at`;

/** What the node remembers, or null when there is no such node. */
export function claimMemory(db: Db, claimId: string): ClaimMemory | null {
  const row = db.prepare(`select ${COLUMNS} from claim where id = ?`).get(claimId) as ClaimMemory | undefined;
  return row ?? null;
}

/**
 * Records one answer about one node and reschedules it. The rating is the
 * caller's judgement (a server-side verdict, never the learner's own guess);
 * the interval, the next date and the memory state come from the pure core.
 */
export function recordReview(
  db: Db,
  input: { claimId: string; rating: Rating; now: Date },
): ReviewRecord {
  return db.transaction(() => {
    const memory = claimMemory(db, input.claimId);
    if (!memory) throw new RefusedError("claim_missing", `узла ${input.claimId} в графе нет`);
    const at = isoSecond(input.now);
    const outcome = schedule(
      { stability: memory.stability, difficulty: memory.difficulty, reps: memory.reps, lapses: memory.lapses },
      input.rating,
      elapsedDays(memory.reviewed_at, at),
    );
    const dueAt = addDays(at, outcome.intervalDays);
    db.prepare(
      `update claim
          set stability = ?, difficulty = ?, reps = ?, lapses = ?, reviewed_at = ?, due_at = ?
        where id = ?`,
    ).run(outcome.stability, outcome.difficulty, outcome.reps, outcome.lapses, at, dueAt, input.claimId);

    appendEvent(db, {
      sessionId: memory.session_id,
      type: "review",
      actor: "server",
      payload: {
        claim_id: memory.id,
        // The node's own words, as the `claim` event carries them: the feed
        // line is written from this payload alone and cannot read the graph.
        text: memory.text,
        rating: input.rating,
        // What the screen says under the line («повтор через N дн.»).
        interval_days: outcome.intervalDays,
        due_at: dueAt,
        stability: Number(outcome.stability.toFixed(3)),
        difficulty: Number(outcome.difficulty.toFixed(3)),
      },
      now: () => input.now,
    });

    return {
      claim_id: memory.id,
      rating: input.rating,
      interval_days: outcome.intervalDays,
      due_at: dueAt,
      stability: outcome.stability,
      difficulty: outcome.difficulty,
      reps: outcome.reps,
      lapses: outcome.lapses,
      retrievability: outcome.retrievability,
    };
  })();
}

function selectMemory(db: Db, sql: string, params: readonly unknown[]): ClaimMemory[] {
  return db.prepare(`select ${COLUMNS} from claim where ${sql}`).all(...params) as ClaimMemory[];
}

/** Both directions of the support chain, excluding the seed itself. */
function decorate(memory: ClaimMemory & { due_at: string }, nowIso: string, reason: QueueReason): QueueItem {
  const r = memory.stability > 0 ? retrievability(memory.stability, elapsedDays(memory.reviewed_at, nowIso)) : null;
  const overdue = Math.max(0, Math.floor(elapsedDays(memory.due_at, nowIso)));
  return { ...memory, retrievability: r, overdue_days: overdue, reason };
}

function reads(value: string | null): boolean {
  return value !== null && !Number.isNaN(Date.parse(value));
}

/**
 * Why neither the queue nor a reschedule can honestly touch this row — or null
 * when they can. Every queue reason speaks about a schedule (it is overdue / it
 * waits under a doubt until its date / it holds a due chain / its interval is
 * nearly spent), and all of them put the date on screen; the scheduler reads
 * the same two moments (the interval is added to the contact moment). A row
 * whose dates do not read — or that has none — is therefore skipped and named,
 * never shown with an invented date, never a reason for a whole read (or a
 * whole verdict) to fail. This is the one date rule; the reason code is what
 * `review_skipped` carries, so a screen can say which date was unreadable.
 */
export function memorySkipReason(memory: ClaimMemory): string | null {
  if (!reads(memory.due_at)) return "unreadable_due_at";
  // The last contact is not only what retrievability is predicted from: the
  // next date is added to it, so an unreadable one stops a reschedule too.
  if (!reads(memory.reviewed_at)) return "unreadable_reviewed_at";
  return null;
}

/** Can any reason honestly be said about this row? See `memorySkipReason`. */
export function offerable(memory: ClaimMemory): memory is ClaimMemory & { due_at: string } {
  return memorySkipReason(memory) === null;
}

/**
 * The memory consequence of a verdict about a named node. The verdict is a
 * fact and the due date is its consequence: the consequence never cancels the
 * fact, and it never goes silently unwritten — when the memory dates cannot be
 * read (`memorySkipReason`), the skip itself is journalled as `review_skipped`
 * and `stability`/`due_at` keep the last values they honestly had. The caller
 * stays in its transaction either way: a bad stored timestamp is data, not a
 * reason to roll a lesson back.
 */
export function rescheduleOnVerdict(
  db: Db,
  input: {
    claimId: string;
    status: "passed" | "not_yet";
    unknown: boolean;
    confidence: number;
    /** The moment to measure from — the learner's answer, not the reader's now. */
    at: string;
  },
): void {
  const memory = claimMemory(db, input.claimId);
  if (!memory) return; // The claim_id references claim(id): with FKs on this cannot happen.
  const skip = memorySkipReason(memory);
  if (skip !== null) {
    appendEvent(db, {
      sessionId: memory.session_id,
      type: "review_skipped",
      actor: "server",
      payload: { claim_id: memory.id, text: memory.text, reason: skip },
      now: () => new Date(input.at),
    });
    return;
  }
  recordReview(db, {
    claimId: memory.id,
    rating: ratingForVerdict({ status: input.status, unknown: input.unknown, confidence: input.confidence }),
    now: new Date(input.at),
  });
}

/**
 * The queue, best candidate first, at most `limit` nodes.
 *
 * Order is the order of promises: the schedule first (a card is due when its
 * date has passed, oldest date first), then nodes standing under an open
 * contradiction (a doubted node must be re-tested whatever its date says),
 * then one ring along the support chain of what was already picked (a chain
 * is remembered as a chain), then cards whose predicted recall has quietly
 * spent `EARLY_FRACTION` of its interval — «чуть раньше срока», filled only when
 * the queue still has room.
 *
 * A node answered a minute ago cannot appear: its due date moved forward when
 * the answer was recorded.
 *
 * Steps 2–4 (and the leftovers of step 1) skip rows whose dates cannot be read
 * or are absent; those rows are counted in `skipped` rather than shown or
 * swallowed.
 */
export function reviewQueue(db: Db, at: Date, limit: number = 10): QueueRead {
  const cap = Math.max(1, Math.min(Math.trunc(limit), QUEUE_LIMIT));
  const nowIso = isoSecond(at);
  const picked = new Map<string, QueueItem>();
  const dropped = new Set<string>();

  const take = (rows: ClaimMemory[], reason: QueueReason): void => {
    for (const row of rows) {
      if (picked.size >= cap) return;
      if (picked.has(row.id)) continue;
      if (!offerable(row)) {
        dropped.add(row.id);
        continue;
      }
      picked.set(row.id, decorate(row, nowIso, reason));
    }
  };

  // 1. Overdue, oldest date first; an unplaced date (imported row) is never due.
  take(selectMemory(db, `due_at is not null and due_at <= ? order by due_at, id limit ?`, [nowIso, cap]), "due");

  // 2. Nodes under an open contradiction, oldest touch first.
  take(
    selectMemory(db, `status = 'question' order by reviewed_at, id limit ?`, [cap]),
    "questioned",
  );

  // 3. One ring of the support chain around what the queue already chose.
  if (picked.size < cap && picked.size > 0) {
    const seeds = [...picked.keys()];
    const mark = seeds.map(() => "?").join(", ");
    // One edge read for the whole ring — the per-seed round-trip made the
    // queue cost one query per card on every reading.
    const edges = db
      .prepare(
        `select claim_id, depends_on_claim_id from claim_support
         where claim_id in (${mark}) or depends_on_claim_id in (${mark})`,
      )
      .all(...seeds, ...seeds) as { claim_id: string; depends_on_claim_id: string }[];
    const seen = new Set(seeds);
    const ring: string[] = [];
    for (const row of edges) {
      for (const id of [row.claim_id, row.depends_on_claim_id]) {
        if (!seen.has(id)) {
          seen.add(id);
          ring.push(id);
        }
      }
    }
    // Ring order is by id: deterministic regardless of which seed produced it.
    if (ring.length > 0) {
      const placeholders = ring.map(() => "?").join(", ");
      take(selectMemory(db, `id in (${placeholders}) order by id`, ring), "neighbour");
    }
  }

  // 4. Slightly early: the interval is nearly spent, the date has not come.
  if (picked.size < cap) {
    // The julianday test alone scans every dated row. An interval never exceeds
    // MAX_INTERVAL_DAYS, so an early card is never farther than
    // (1 - EARLY_FRACTION) * MAX_INTERVAL_DAYS from its date — that range rides
    // the due_at index, the exact test stays and decides inside it.
    const scanUntil = isoSecond(new Date(at.getTime() + (1 - EARLY_FRACTION) * MAX_INTERVAL_DAYS * 86_400_000));
    const rows = selectMemory(
      db,
      `due_at > ? and due_at <= ? and reviewed_at is not null and stability > 0
         and julianday(due_at) <= julianday(?) + ? * (julianday(due_at) - julianday(reviewed_at))
       order by due_at, id limit ?`,
      [nowIso, scanUntil, nowIso, 1 - EARLY_FRACTION, cap * 4],
    );
    take(rows, "early");
  }

  // Reasons keep their group; inside a group, the queue reads oldest-first.
  const rank = new Map(QUEUE_REASONS.map((reason, index) => [reason, index]));
  const reviews = [...picked.values()].sort(
    (a, b) =>
      (rank.get(a.reason) ?? 0) - (rank.get(b.reason) ?? 0) ||
      a.due_at.localeCompare(b.due_at) ||
      a.id.localeCompare(b.id),
  );
  return { reviews, skipped: dropped.size };
}
