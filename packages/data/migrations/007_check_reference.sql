-- 007_check_reference.sql
-- The reference explanation is written BEFORE the question is shown (wave 2).
-- It lives on the check server-side and reaches the wire only inside the
-- verdict event — a check event carrying its own answer is an answer leak.

alter table check_item add column reference_text text;
