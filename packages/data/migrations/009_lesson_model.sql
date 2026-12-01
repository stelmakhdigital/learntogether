-- 009_lesson_model.sql
-- Per-lesson model and thinking level (wave 6): the lesson remembers what it
-- was taught with; null means «whatever the provider setting says».

alter table lesson add column model text;
alter table lesson add column thinking text check (thinking in ('off', 'low', 'medium', 'high'));
