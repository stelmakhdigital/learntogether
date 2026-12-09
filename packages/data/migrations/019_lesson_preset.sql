-- 019_lesson_preset.sql
-- A lesson may run on a provider preset other than the active one: the picker
-- on the header says «this brain for this lesson». `preset` names the row in
-- the provider list; NULL keeps answering from the active preset, so every
-- lesson started before this column stays exactly where it was.

alter table lesson add column preset text;
