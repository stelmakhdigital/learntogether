-- 017_material.sql
-- Material gains a shape: the file stays an event (the transcript is the memory),
-- and its fragments become addressable rows so coverage can be computed, named
-- and refused (M-15..M-18). Nothing here stores model opinion: a fragment is
-- covered only when a node vouches for it in node_fragment.
--
-- A fragment's key is (session, material_seq, idx): `seq` is dense per session,
-- so «1:1» means two different fragments in two lessons — the address a human
-- and a model see is session-scoped, the key is not.

create table material (
  session_id text not null references session(id),
  seq integer not null,
  name text not null,
  chars integer not null,
  fragments integer not null,
  -- the split stopped early: the tail of the file is not counted as coverable
  capped integer not null default 0,
  created_at text not null,
  primary key (session_id, seq)
);

create table fragment (
  session_id text not null references session(id),
  material_seq integer not null,
  idx integer not null,
  chars integer not null,
  heading text not null default '',
  excerpt text not null,
  primary key (session_id, material_seq, idx)
);

create table node_fragment (
  node_id text not null references node(id),
  fragment_session text not null,
  fragment_material integer not null,
  fragment_idx integer not null,
  -- which transcript line recorded the act: coverage names its source (M-17)
  seq integer not null,
  created_at text not null,
  primary key (node_id, fragment_session, fragment_material, fragment_idx),
  foreign key (fragment_session, fragment_material, fragment_idx)
    references fragment (session_id, material_seq, idx)
);

create index fragment_session on fragment (session_id, material_seq);
create index node_fragment_node on node_fragment (node_id);
