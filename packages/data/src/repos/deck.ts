import { newId, systemClock, type Clock } from "@lth/domain";
import type { Db } from "../migrate.ts";

export const DEFAULT_DECK_ID = "deck_default";

export type DeckRow = { id: string; title: string };

/** Creating the same title twice returns the deck that exists: the learner
 * who retypes a name means the deck they can already see. */
export function createDeck(db: Db, title: string, now: Clock = systemClock): DeckRow {
  const clean = title.trim();
  if (clean === "") throw new Error("колода без названия не заводится");
  const slug = clean.toLocaleLowerCase();
  const existing = db.prepare("select id, title from deck where slug = ?").get(slug) as
    | DeckRow
    | undefined;
  if (existing !== undefined) return existing;
  const id = newId("dk");
  db.prepare("insert into deck (id, title, slug, created_at) values (?, ?, ?, ?)").run(
    id,
    clean,
    slug,
    now().toISOString(),
  );
  return { id, title: clean };
}

export type DeckSummary = DeckRow & { cards: number; due: number; news: number };

/** Deck table numbers: due counts cards whose node is due now, new counts
 * cards whose node FSRS has never seen. Both read the node, never the card. */
export function listDecks(db: Db, now: Clock = systemClock): DeckSummary[] {
  const rows = db
    .prepare(
      `select d.id, d.title,
              count(c.id) as cards,
              sum(case when n.fsrs_state != 'new' and n.due_at is not null and n.due_at <= ? then 1 else 0 end) as due,
              sum(case when n.fsrs_state = 'new' then 1 else 0 end) as news
       from deck d
       left join card c on c.deck_id = d.id
       left join node n on n.id = c.node_id
       group by d.id, d.title
       order by d.created_at`,
    )
    .all(now().toISOString()) as (DeckSummary & { due: number | null; news: number | null })[];
  return rows.map((r) => ({ ...r, due: r.due ?? 0, news: r.news ?? 0 }));
}

export function getDeck(db: Db, id: string): DeckRow | undefined {
  return db.prepare("select id, title from deck where id = ?").get(id) as DeckRow | undefined;
}

/** A deck is a box, not knowledge: when it goes, its cards move to the default
 * box and keep their FSRS history. The default box cannot go anywhere — there
 * is no box to receive its cards. */
export function deleteDeck(db: Db, id: string): boolean {
  if (id === DEFAULT_DECK_ID || getDeck(db, id) === undefined) return false;
  db.prepare("update card set deck_id = ? where deck_id = ?").run(DEFAULT_DECK_ID, id);
  db.prepare("delete from deck where id = ?").run(id);
  return true;
}
