-- FSRS-7 per node replaces the home-grown rating ladder (decision D-011 retired
-- 2026-12): the memory state is what the published algorithm needs; rating stays
-- as the display number the graph radius uses, derived from difficulty.
alter table node add column fsrs_state text not null default 'new'
  check (fsrs_state in ('new', 'learning', 'review', 'relearning'));
alter table node add column step integer not null default 0;
alter table node add column stability real not null default 0;
alter table node add column difficulty real not null default 5;
alter table node add column stability_fast real not null default 0;
alter table node add column reps integer not null default 0;
alter table node add column lapses integer not null default 0;
-- ISO timestamp of the last graded answer; empty means "never graded".
alter table node add column last_at text;
