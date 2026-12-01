import { checkClaimDependencies, checkContradiction, newId, systemClock, type Clock } from "@lth/domain";
import type { Db } from "../db.ts";
import { RefusedError } from "../errors.ts";
import { lastAnswerOf } from "./checks.ts";
import { appendEvent } from "./events.ts";
import { rescheduleOnVerdict } from "./reviews.ts";
import { stepVerdict } from "./steps.ts";

export type Claim = {
  id: string;
  session_id: string;
  origin_step_id: string | null;
  text: string;
  is_root: 0 | 1;
  /** Lesson rank (dense, by created_at then id) — stable for the node's life. */
  group: number | null;
  /** «ok» until a contradiction_open doubts the node; fresh accepted support clears it. */
  status: string;
  created_at: string;
};

export type ClaimView = Claim & { depends_on: string[]; contradicted: boolean };

export type Contradiction = {
  id: string;
  session_id: string;
  claim_id: string;
  against_claim_id: string;
  evidence: string;
  outcome: "kept" | "replaced" | null;
  opened_at: string;
  resolved_at: string | null;
};

/** M-08: a claim is born from an accepted step and leans on claims that exist. */
export function recordClaim(
  db: Db,
  input: {
    sessionId: string;
    text: string;
    dependsOn?: readonly string[];
    isRoot?: boolean;
    originStepId: string;
    now?: Clock;
  },
): ClaimView {
  const text = input.text.trim();
  if (text === "") throw new RefusedError("claim_text_missing", "у узла знания должен быть текст");

  const dependencies = [...(input.dependsOn ?? [])];
  const isRoot = input.isRoot ?? false;
  const check = checkClaimDependencies({ dependencies, isRoot });
  if (!check.ok) throw new RefusedError(check.code, isRoot ? "у корневого узла опоры не указывают" : "укажите, на что опирается узел: depends_on");
  const id = newId("clm");

  return db.transaction(() => {
    const step = db
      .prepare("select id, status from step where id = ? and session_id = ?")
      .get(input.originStepId, input.sessionId) as { id: string; status: string } | undefined;
    if (!step) throw new RefusedError("step_missing", `шага ${input.originStepId} в этом уроке нет`);
    if (step.status !== "accepted") throw new RefusedError("claim_needs_accepted_step", `шаг ${step.id} ещё не принят`);
    if (db.prepare("select id from claim where origin_step_id = ?").get(step.id)) {
      throw new RefusedError("claim_duplicate_step", `шаг ${step.id} уже породил узел знания`);
    }

    // Опора ищется по всему графу, а не по одному уроку: узлы прошлых уроков
    // настоящие, и обрывать связь с ними значило бы начинать знание заново.
    for (const dependency of dependencies) {
      if (!db.prepare("select id from claim where id = ?").get(dependency)) {
        throw new RefusedError("dependency_not_accepted", `узла ${dependency} в графе нет: сначала запишите его`);
      }
    }

    const now = (input.now ?? systemClock)().toISOString();
    // The node's group is its lesson — a stable dense rank of the session
    // (created_at, tie-break rowid = insertion order; id is a uuid and its
    // tie-break would decide ranks by luck — the graphli documented in
    // PROJECT_MEMORY). Ranks of existing lessons never change:
    // the map colors the six freshest; the data just states the order.
    const rank = db
      .prepare(
        `select count(*) + 1 as rank
           from session s2
          where s2.created_at < (select created_at from session where id = ?)
             or (s2.created_at = (select created_at from session where id = ?)
                  and s2.rowid < (select rowid from session where id = ?))`,
      )
      .get(input.sessionId, input.sessionId, input.sessionId) as { rank: number };
    db.prepare(`insert into claim (id, session_id, origin_step_id, text, is_root, "group", created_at) values (?, ?, ?, ?, ?, ?, ?)`).run(
      id,
      input.sessionId,
      step.id,
      text,
      isRoot ? 1 : 0,
      rank.rank,
      now,
    );
    const link = db.prepare("insert into claim_support (claim_id, depends_on_claim_id) values (?, ?)");
    for (const dependency of new Set(dependencies)) {
      link.run(id, dependency);
      // One support answers one doubt: the freshest open contradiction on
      // this node, voiced in this same lesson. Other lessons' doubts belong
      // to their own answers. The mark wears off only when nothing is open.
      const doubt = db
        .prepare(
          `select id from contradiction
             where against_claim_id = ? and resolved_at is null and session_id = ?
             order by opened_at desc, id desc limit 1`,
        )
        .get(dependency, input.sessionId) as { id: string } | undefined;
      if (doubt) resolveContradiction(db, { id: doubt.id, outcome: "kept", ...(input.now ? { now: input.now } : {}) });
    }

    appendEvent(db, {
      sessionId: input.sessionId,
      type: "claim",
      actor: "server",
      payload: { claim_id: id, text, is_root: isRoot, depends_on: dependencies, origin_step_id: step.id },
      ...(input.now ? { now: input.now } : {}),
    });

    // First contact: the birth of the node IS the learner's first recall of it.
    // The lesson cannot produce the check any other way round (the check of a
    // step closes with a verdict before the step can be accepted, and only an
    // accepted step gives birth — `claim_one_per_step`), so the rescheduling
    // hooks on the verdict could never fire for this node. Here the facts of
    // the step are read and rated: the verdict (`stepVerdict`) plus the answer
    // it was graded on (`lastAnswerOf`, M-12), measured AT the answer's moment
    // — not at this write, or a node recorded a turn later would earn a free
    // day of freshness. The rating cannot be AGAIN at birth: a step is only
    // accepted on `passed` (`checkStepAccept`), and «не знаю» closes its check
    // with `not_yet`, so nothing ever gets accepted on it. A step accepted
    // outside that path (a row inserted beside the flow, no verdict to read)
    // has no facts to rate, and the birth trigger's date stays as insurance.
    const verdict = stepVerdict(db, step.id);
    if (verdict) {
      const answer = lastAnswerOf(db, verdict.checkId);
      rescheduleOnVerdict(db, {
        claimId: id,
        status: verdict.status,
        unknown: answer?.unknown ?? true,
        confidence: answer?.confidence ?? 0,
        at: verdict.createdAt,
      });
    }
    return getClaim(db, id)!;
  })();
}

export function getClaim(db: Db, id: string): ClaimView | null {
  const claim = db.prepare("select * from claim where id = ?").get(id) as Claim | undefined;
  if (!claim) return null;
  return decorate(db, [claim])[0]!;
}

/**
 * Nodes that count as held. A node with an open contradiction is excluded:
 * until the clash is resolved the learner does not hold both of them, and
 * quietly preferring the newer one is how a graph starts lying.
 * The exclusion lives in one SQL fragment so counting cannot drift from reading.
 */
const HELD_CLAIMS_FILTER = `claim.id not in (select claim_id from contradiction where resolved_at is null)
    and claim.id not in (select against_claim_id from contradiction where resolved_at is null)`;

export function heldClaims(db: Db, sessionId?: string): ClaimView[] {
  const claims = (
    sessionId === undefined
      ? db.prepare(`select claim.* from claim where ${HELD_CLAIMS_FILTER} order by rowid`).all()
      : db.prepare(`select claim.* from claim where ${HELD_CLAIMS_FILTER} and claim.session_id = ? order by rowid`).all(sessionId)
  ) as Claim[];
  return decorate(db, claims);
}

/** How many nodes are held — the fact line needs the number, not the rows. */
export function countHeldClaims(db: Db, sessionId?: string): number {
  const row = (
    sessionId === undefined
      ? db.prepare(`select count(*) as n from claim where ${HELD_CLAIMS_FILTER}`).get()
      : db.prepare(`select count(*) as n from claim where ${HELD_CLAIMS_FILTER} and claim.session_id = ?`).get(sessionId)
  ) as { n: number };
  return row.n;
}

/** How many nodes a lesson has born — a count, not the rows. */
export function countClaims(db: Db, sessionId: string): number {
  return (db.prepare("select count(*) as n from claim where session_id = ?").get(sessionId) as { n: number }).n;
}

export function claimsOf(db: Db, sessionId: string): ClaimView[] {
  return decorate(db, db.prepare("select * from claim where session_id = ? order by rowid").all(sessionId) as Claim[]);
}

/** M-09: a clash is recorded with its evidence, never fixed by overwriting. */
export function openContradiction(
  db: Db,
  input: { sessionId: string; claimId: string; againstClaimId: string; evidence: string; now?: Clock },
): Contradiction {
  const check = checkContradiction({ evidence: input.evidence });
  if (!check.ok) throw new RefusedError(check.code, "противоречие обязано называть, что в ответах ученика дало основание");
  if (input.claimId === input.againstClaimId) {
    throw new RefusedError("contradiction_same_claim", "узлу нельзя противоречить самому себе");
  }
  const id = newId("ctr");

  return db.transaction(() => {
    for (const claimId of [input.claimId, input.againstClaimId]) {
      if (!db.prepare("select id from claim where id = ?").get(claimId)) {
        throw new RefusedError("claim_missing", `узла ${claimId} в графе нет`);
      }
    }

    const now = (input.now ?? systemClock)().toISOString();
    db.prepare(
      `insert into contradiction (id, session_id, claim_id, against_claim_id, evidence, opened_at)
       values (?, ?, ?, ?, ?, ?)`,
    ).run(id, input.sessionId, input.claimId, input.againstClaimId, input.evidence.trim(), now);
    // A doubted node wears its doubt: the node itself says «question», not just an edge.
    db.prepare("update claim set status = 'question' where id = ?").run(input.againstClaimId);

    appendEvent(db, {
      sessionId: input.sessionId,
      type: "contradiction_opened",
      actor: "teacher",
      payload: { contradiction_id: id, claim_id: input.claimId, against_claim_id: input.againstClaimId, evidence: input.evidence.trim() },
      ...(input.now ? { now: input.now } : {}),
    });
    return getContradiction(db, id)!;
  })();
}

/** Only an outcome closes a contradiction; leaving it open stays an option. */
export function resolveContradiction(
  db: Db,
  input: { id: string; outcome: "kept" | "replaced"; now?: Clock },
): Contradiction {
  const check = checkContradiction({ evidence: "есть", outcome: input.outcome });
  if (!check.ok) throw new RefusedError(check.code, "исход противоречия: kept или replaced");
  const existing = getContradiction(db, input.id);
  if (!existing) throw new RefusedError("contradiction_missing", `противоречия ${input.id} нет`);
  if (existing.resolved_at !== null) throw new RefusedError("contradiction_resolved", "это противоречие уже закрыто");

  return db.transaction(() => {
    const now = (input.now ?? systemClock)().toISOString();
    db.prepare("update contradiction set outcome = ?, resolved_at = ? where id = ?").run(input.outcome, now, input.id);
    // «kept» answers the doubt: if nothing else is open on that node, the mark
    // comes off. «replaced» does not — the old node stays under question by design.
    if (input.outcome === "kept") {
      db.prepare(
        `update claim set status = 'ok'
           where id = ? and status = 'question'
             and not exists (select 1 from contradiction where against_claim_id = ? and resolved_at is null)`,
      ).run(existing.against_claim_id, existing.against_claim_id);
    }
    appendEvent(db, {
      sessionId: existing.session_id,
      type: "contradiction_resolved",
      actor: "teacher",
      payload: { contradiction_id: input.id, outcome: input.outcome },
      ...(input.now ? { now: input.now } : {}),
    });
    return getContradiction(db, input.id)!;
  })();
}

export function getContradiction(db: Db, id: string): Contradiction | null {
  return (db.prepare("select * from contradiction where id = ?").get(id) as Contradiction | undefined) ?? null;
}

export function openContradictions(db: Db, sessionId?: string): Contradiction[] {
  return (
    sessionId === undefined
      ? db.prepare("select * from contradiction where resolved_at is null order by rowid").all()
      : db.prepare("select * from contradiction where resolved_at is null and session_id = ? order by rowid").all(sessionId)
  ) as Contradiction[];
}

function decorate(db: Db, claims: readonly Claim[]): ClaimView[] {
  // Targeted reads: one node on the screen must not drag the whole edge
  // table through memory (the full-table version refetched every support
  // row and filtered it quadratically on every claim reading).
  const dependsOn = new Map<string, string[]>();
  const contradicted = new Set<string>();
  const ids = claims.map((claim) => claim.id);
  // Chunked so a huge page never exceeds the host's SQLITE_MAX_VARIABLE_NUMBER.
  for (let from = 0; from < ids.length; from += 500) {
    const part = ids.slice(from, from + 500);
    const mark = part.map(() => "?").join(", ");
    const supportRows = db
      .prepare(`select claim_id, depends_on_claim_id from claim_support where claim_id in (${mark}) order by rowid`)
      .all(...part) as { claim_id: string; depends_on_claim_id: string }[];
    for (const row of supportRows) {
      const list = dependsOn.get(row.claim_id);
      if (list) list.push(row.depends_on_claim_id);
      else dependsOn.set(row.claim_id, [row.depends_on_claim_id]);
    }
    const clashRows = db
      .prepare(
        `select claim_id, against_claim_id from contradiction
         where resolved_at is null and (claim_id in (${mark}) or against_claim_id in (${mark}))`,
      )
      .all(...part, ...part) as { claim_id: string; against_claim_id: string }[];
    for (const row of clashRows) {
      contradicted.add(row.claim_id);
      contradicted.add(row.against_claim_id);
    }
  }

  return claims.map((claim) => ({
    ...claim,
    depends_on: dependsOn.get(claim.id) ?? [],
    contradicted: contradicted.has(claim.id),
  }));
}

/** A search hit: what the map and the teacher may see. Coordinates never leave here. */
export type SearchedClaim = {
  id: string;
  text: string;
  session_id: string;
  group: number | null;
  layer: number | null;
};

/**
 * User words into a safe FTS5 expression: only word runs survive, a trailing
 * `*` stays as a prefix. Garbage in, empty out — never a syntax error from
 * somebody's quote.
 *
 * е/ё: the unicode61 index treats them as different letters, so a learner who
 * types «счет» would get an honest-looking «ничего не найдено» over «счёт».
 * Words carrying either letter expand to their е↔ё spellings (per position,
 * after the 8-word slice) — measured: «счет»→0 vs «счёт»→25 without it.
 */
const YO_SWAP: Record<string, string> = { е: "ё", ё: "е", Е: "Ё", Ё: "Е" };

/**
 * Spellings a word may have been indexed under: the word itself plus one
 * е↔ё flip per position («еще» → еще|ёще|ещё). Flipping every е at
 * once invented «ёщё» and returned 0 over «ещё» — measured, never again.
 */
function yoVariants(word: string): string[] {
  const chars = [...word];
  const out = new Set<string>([word]);
  chars.forEach((c, i) => {
    const flipped = YO_SWAP[c];
    if (flipped === undefined) return;
    const next = [...chars];
    next[i] = flipped;
    out.add(next.join(""));
  });
  return [...out];
}

/**
 * Zero-result rescue: an exact match missed because Russian bends. FTS has no
 * stemmer here, so the retry trims up to 3 tail letters and asks the prefix.
 * shortcut: crude 3-letter trim, upgrade to a stemmer if precision complaints arrive.
 */
export function ftsStemQuery(raw: string): string | null {
  const words = (raw.match(/[\p{L}\p{Nd}]+/gu) ?? []).slice(0, 8);
  if (words.length === 0) return null;
  // A short word is not worth trimming: keep it exact inside the AND.
  const trimmed = words.map((w) => w.length >= 4);
  const parts = words.map((w, i) => (trimmed[i] ? w.slice(0, Math.max(3, w.length - 3)) : w));
  return joinAnd(parts, trimmed);
}

function joinAnd(stems: string[], prefix: boolean[]): string {
  return stems
    .map((stem, i) => {
      const parts = yoVariants(stem).map((p) => (prefix[i] ? `${p}*` : `"${p}"`));
      return parts.length === 1 ? parts[0]! : `(${parts.join(" OR ")})`;
    })
    .join(" AND ");
}

export function ftsQuery(raw: string): string | null {
  const words = (raw.match(/[\p{L}\p{Nd}]+(?:\*)?/gu) ?? [])
    .map((w) => (w.endsWith("*") && w.length > 1 ? `${w.slice(0, -1)}*` : w.replace(/\*/g, "")))
    .filter((w) => w !== "" && w !== "*")
    .slice(0, 8);
  if (words.length === 0) return null;
  return words
    .map((w) => {
      if (w.endsWith("*")) {
        const parts = yoVariants(w.slice(0, -1)).map((p) => `${p}*`);
        return parts.length === 1 ? parts[0]! : `(${parts.join(" OR ")})`;
      }
      const parts = yoVariants(w).map((p) => `"${p}"`);
      return parts.length === 1 ? parts[0]! : `(${parts.join(" OR ")})`;
    })
    .join(" AND ");
}

/** Full-text search over held claims, bm25 order. Global: the graph is one, not per lesson. */
export function searchClaims(db: Db, raw: string, limit: number): SearchedClaim[] {
  const query = ftsQuery(raw);
  if (query === null) return [];
  const rows = db
    .prepare(
      `select c.id, c.text, c.session_id, c."group" as "group", c.layer
         from claim_fts join claim c on c.rowid = claim_fts.rowid
        where claim_fts match ?
        order by bm25(claim_fts)
        limit ?`,
    )
    .all(query, limit) as SearchedClaim[];
  if (rows.length > 0) return rows;
  const stem = ftsStemQuery(raw);
  if (stem === null || stem === query) return rows;
  return db
    .prepare(
      `select c.id, c.text, c.session_id, c."group" as "group", c.layer
         from claim_fts join claim c on c.rowid = claim_fts.rowid
        where claim_fts match ?
        order by bm25(claim_fts)
        limit ?`,
    )
    .all(stem, limit) as SearchedClaim[];
}

/** The node screen: one reading column's worth of facts, nothing invented. */
export type NodeBrief = { id: string; text: string };
export type NodeScreen = {
  id: string;
  text: string;
  group: number | null;
  status: string;
  session_id: string;
  session_title: string;
  origin_step_accepted: boolean;
  supports: NodeBrief[];
  supported_by: NodeBrief[];
  doubts: NodeBrief[];
  doubted_by: (NodeBrief & { evidence: string })[];
  /**
   * When this node comes back — the stored due date, the same one the queue
   * reads. Null only when there is genuinely no date (a row whose schedule was
   * cleared); «not scheduled yet» is not a state a node is ever in.
   */
  review_at: string | null;
  /** Measured memory strength in days; 0 = «не измерялось» — never asked before. */
  stability: number;
};

export function nodeScreen(db: Db, id: string): NodeScreen | null {
  const row = db
    .prepare(
      `select c.id, c.text, c."group" as "group", c.status, c.session_id, s.title as session_title,
              c.due_at as review_at, c.stability,
              case when st.status = 'accepted' then 1 else 0 end as origin_step_accepted
         from claim c join session s on s.id = c.session_id
         left join step st on st.id = c.origin_step_id
        where c.id = ?`,
    )
    .get(id) as Omit<NodeScreen, "supports" | "supported_by" | "doubts" | "doubted_by"> | undefined;
  if (!row) return null;
  const supports = db
    .prepare("select o.id, o.text from claim_support s join claim o on o.id = s.depends_on_claim_id where s.claim_id = ? order by o.id")
    .all(id) as NodeBrief[];
  const supported_by = db
    .prepare("select o.id, o.text from claim_support s join claim o on o.id = s.claim_id where s.depends_on_claim_id = ? order by o.id")
    .all(id) as NodeBrief[];
  // Основание спорa — часть сомнения, экран показывает его под пунктом списка.
  const doubts = db
    .prepare(
      `select o.id, o.text, c.evidence from contradiction c join claim o on o.id = c.against_claim_id
        where c.claim_id = ? and c.resolved_at is null order by o.id`,
    )
    .all(id) as (NodeBrief & { evidence: string })[];
  const doubted_by = db
    .prepare(
      `select o.id, o.text, c.evidence from contradiction c join claim o on o.id = c.claim_id
        where c.against_claim_id = ? and c.resolved_at is null order by o.id`,
    )
    .all(id) as (NodeBrief & { evidence: string })[];
  return { ...row, supports, supported_by, doubts, doubted_by };
}
