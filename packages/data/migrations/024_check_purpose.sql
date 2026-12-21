-- Для чего проверка: проб (где кончается понимание), предсказание (до
-- объяснения) или проверка пониманием (после). Метод держит двери по этому
-- полю: в planned пускаем после трёх пробов, а пониманием по шагу — только
-- когда по этому шагу уже было предсказание.
alter table check_item add column purpose text not null default 'understand'
  check (purpose in ('probe', 'predict', 'understand'));
