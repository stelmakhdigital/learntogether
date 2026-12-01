import { newId, systemClock, type Clock } from "@lth/domain";
import { DEFAULT_DECK_ID } from "./deck.ts";
import type { Db } from "../migrate.ts";
import type { NodeRow } from "./graph.ts";

export type CardRow = {
  id: string;
  node_id: string;
  cue: string;
  variants: string[];
  points: string[];
  last_result: string | null;
  last_at: string | null;
};

export function createCard(
  db: Db,
  input: { nodeId: string; cue: string; points: string[]; variants?: string[]; deckId?: string },
  now: Clock = systemClock,
): CardRow {
  if (input.points.length === 0) throw new Error("карточка без пунктов оценки не заводится");
  const variants = (input.variants ?? []).map((v) => v.trim()).filter((v) => v !== "").slice(0, 4);
  const id = newId("cd");
  db.prepare("insert into card (id, node_id, cue, variants, points, deck_id, created_at) values (?, ?, ?, ?, ?, ?, ?)").run(
    id,
    input.nodeId,
    input.cue,
    JSON.stringify(variants),
    JSON.stringify(input.points),
    input.deckId ?? DEFAULT_DECK_ID,
    now().toISOString(),
  );
  return getCard(db, id) as CardRow;
}

export function getCard(db: Db, id: string): CardRow | undefined {
  const row = db
    .prepare("select id, node_id, cue, variants, points, last_result, last_at from card where id = ?")
    .get(id) as (Omit<CardRow, "points" | "variants"> & { points: string; variants: string }) | undefined;
  return row === undefined
    ? undefined
    : { ...row, variants: JSON.parse(row.variants) as string[], points: JSON.parse(row.points) as string[] };
}

export function cardsOfNode(db: Db, nodeId: string): number {
  const row = db.prepare("select count(*) as n from card where node_id = ?").get(nodeId) as { n: number };
  return row.n;
}

export type DueCard = Omit<CardRow, "last_result" | "last_at"> & {
  due_at: string;
  reason: "due" | "questioned";
  node_title: string;
  rating: number;
  reps: number;
  deck_id: string | null;
};

/** The queue is the node's due date speaking: a card never carries its own
 * schedule. «questioned» names the sharper case — the node fell recently. */
export function dueCards(db: Db, now: Clock = systemClock, limit = 20, deckId?: string): DueCard[] {
  const capped = Math.max(1, Math.min(limit, 100));
  const rows = (deckId === undefined
    ? db.prepare(
        `select c.id, c.node_id, c.cue, c.variants, c.points, c.deck_id,
                n.due_at, n.title as node_title, n.rating, n.reps
         from card c join node n on n.id = c.node_id
         where n.due_at is not null and n.due_at <= ?
         order by n.due_at limit ?`,
      )
    : db.prepare(
        `select c.id, c.node_id, c.cue, c.variants, c.points, c.deck_id,
                n.due_at, n.title as node_title, n.rating, n.reps
         from card c join node n on n.id = c.node_id
         where n.due_at is not null and n.due_at <= ? and c.deck_id = ?
         order by n.due_at limit ?`,
      )
  ).all(...(deckId === undefined ? [now().toISOString(), capped] : [now().toISOString(), deckId, capped])) as (
    Omit<DueCard, "points" | "variants"> & { points: string; variants: string }
  )[];
  return rows.map((row) => ({
    ...row,
    variants: JSON.parse(row.variants) as string[],
    points: JSON.parse(row.points) as string[],
    reason: row.rating <= 1 ? "questioned" : "due",
  }));
}

export function recordCardResult(db: Db, id: string, result: string, now: Clock = systemClock): void {
  db.prepare("update card set last_result = ?, last_at = ? where id = ?").run(result, now().toISOString(), id);
}

export type NodeDue = NodeRow & { cards: number };

/** Count of due cards for badges; capped scan by due date, not a full walk. */
export function dueCardCount(db: Db, now: Clock = systemClock): number {
  const row = db
    .prepare("select count(*) as n from card c join node n on n.id = c.node_id where n.due_at is not null and n.due_at <= ?")
    .get(now().toISOString()) as { n: number };
  return row.n;
}
