-- 018_contradiction.sql
-- A contradiction has to say why and has to be able to end (M-19, M-22). `note`
-- is mandatory at the API boundary — SQLite cannot tell an empty reason from no
-- reason — and `resolved_at` keeps the history instead of deleting the edge:
-- a settled dispute is a fact about the graph, a permanent red line is not.

alter table edge add column note text not null default '';
alter table edge add column resolved_at text;
alter table edge add column resolved_seq integer;
