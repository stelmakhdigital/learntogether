-- Lesson kinds: teach builds understanding from under it, practice is doing
-- the task under it. Phases and capabilities are shared; only the teacher's
-- briefing differs, so the difference lives in one column, not a fork.
alter table lesson add column kind text not null default 'teach'
  check (kind in ('teach', 'practice'));
