-- 003_graph.sql
-- Knowledge graph: nodes are what the learner holds, edges are how things lean
-- on each other. Positions are computed once and stored — the client renders,
-- it does not simulate.

create table node (
  id text primary key,
  kind text not null default 'concept' check (kind in ('concept', 'aim', 'source', 'question')),
  title text not null,
  summary text not null default '',
  rating integer not null default 0,
  due_at text,
  source_session text references session(id),
  created_at text not null
);

create table edge (
  id text primary key,
  from_node text not null references node(id),
  to_node text not null references node(id),
  kind text not null default 'supports'
    check (kind in ('supports', 'requires', 'contradicts', 'relates')),
  weight real not null default 1,
  created_at text not null,
  unique (from_node, to_node, kind)
);

create table layout (
  node_id text primary key references node(id),
  x real not null,
  y real not null,
  pinned integer not null default 0
);
