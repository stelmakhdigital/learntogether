-- Проверка умеет ставить не один «правильный индекс», а набор верных:
-- [k] — обычный вопрос, [a, b] — «отметь все верные», [] — ловушка «верных
-- нет». multi отмечает, что вопрос спрашивает ВСЕ верные варианты: при нём
-- ученик отмечает подмножество галочками и может не отметить ничего, даже
-- когда верный вариант один (иначе по числу верных угадывается тип вопроса).
-- correct_index остаётся зеркалом первого верного индекса: колонка NOT NULL
-- из 002, и старые чтения опираются на неё.
alter table check_item add column correct_indices text not null default '[]';
alter table check_item add column multi integer not null default 0;
update check_item
  set correct_indices = '[' || correct_index || ']'
  where kind = 'choice';
