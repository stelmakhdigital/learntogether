-- 006_card.sql
-- Flashcards born from knowledge nodes (wave 4): a cue to answer and the
-- points an answer must cover. The due date is the node's — one scheduler
-- (M-13) owns both lesson checks and reviews, cards never invent their own.

create table card (
  id text primary key,
  node_id text not null references node(id),
  cue text not null,
  points text not null,
  last_result text check (last_result in ('correct', 'incorrect', 'unknown_admitted', 'no_answer')),
  last_at text,
  created_at text not null
);

create index card_node on card (node_id);
