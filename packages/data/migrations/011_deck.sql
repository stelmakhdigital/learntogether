-- 011_deck.sql
-- Decks group flashcards; the deck schedules nothing — the due date stays on
-- the node (D-012), the deck only decides which cards enter the queue.
create table deck (
  id text primary key,
  title text not null,
  -- Casefolded name for uniqueness: SQLite lower() is ASCII-only and would
  -- let «Физика» and «физика» both in, so the fold happens in code.
  slug text not null unique,
  created_at text not null
);

-- Cards born in lessons land in a standing deck, so the table screen never
-- shows a card without a home.
insert into deck (id, title, slug, created_at) values ('deck_default', 'Уроки', 'уроки', '2026-01-01T00:00:00Z');

alter table card add column deck_id text references deck(id);
update card set deck_id = 'deck_default' where deck_id is null;
