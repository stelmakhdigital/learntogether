-- 002_lesson.sql
-- Lesson state: phase machine, aim, and checks whose key lives only here (M-03).
-- Table is check_item: CHECK is a reserved word and refuses to be a table name.

create table lesson (
  session_id text primary key references session(id),
  phase text not null default 'start'
    check (phase in ('start', 'probing', 'planned', 'teaching', 'held')),
  aim text,
  ready_when text,
  updated_at text not null
);

create table check_item (
  id text primary key,
  session_id text not null references session(id),
  prompt text not null,
  options text not null,
  correct_index integer not null,
  verdict text check (verdict in ('correct', 'incorrect', 'unknown_admitted', 'no_answer')),
  created_at text not null,
  graded_at text
);

create index check_item_session_open on check_item (session_id, verdict) where verdict is null;
