-- 004_check_kind.sql
-- Free-text checks: the key is a list of required points, the verdict arrives
-- from an evaluator parsed by the server — still never from the wire (M-02).
-- SQLite forbids CHECK on an added column; the kind rule lives in the repo.

alter table check_item add column kind text not null default 'choice';
alter table check_item add column points text;
