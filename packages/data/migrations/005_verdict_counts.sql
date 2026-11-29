-- Счётчики для линии учителя при reference_item: сколько пунктов эталона
-- оценщик вернул эхом и сколько их всего. Считать нужно до склейки деталей
-- в строку — разбор готовой строки по «; » завышает M на пунктах, где «; »
-- уже был внутри. Значения серверные, на провод не выходят.
alter table verdict add column detail_items integer;
alter table verdict add column detail_echoes integer;
