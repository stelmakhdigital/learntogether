-- 001_init.sql
-- The first shape of the world: a lesson session and its transcript.
-- Every change of the lesson is an event; anything derived is a view over events.
-- No PRAGMAs here: journal_mode belongs to openDb, not to a transaction.

create table session (
  id text primary key,
  title text not null,
  created_at text not null
);

create table event (
  id text primary key,
  session_id text not null references session(id),
  seq integer not null,
  type text not null,
  actor text not null check (actor in ('teacher', 'learner', 'server')),
  payload text not null,
  created_at text not null,
  unique (session_id, seq)
);

create index event_session_seq on event (session_id, seq);
