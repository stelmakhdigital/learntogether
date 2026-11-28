-- First snapshot of the schema: a lesson session and its header data.
-- Method tables (phases, plan, checks, verdicts, graph) arrive with the method.
create table session (
  id text primary key,
  title text not null,
  phase text not null default 'start',
  created_at text not null
);

create index session_created on session(created_at desc);
