-- Practice sessions carry a short list of graph nodes the learner picked
-- (or the teacher will). The list is context for the teacher, not a schedule.
create table practice_node (
  session_id text not null references session(id) on delete cascade,
  node_id text not null references node(id) on delete cascade,
  added_at text not null,
  primary key (session_id, node_id)
) strict;
