-- Метка узла плана на проверке: «этот вопрос — про этот шаг пути».
-- Прогресс не хранится нигде: visited/current выводятся из потока уроков.
alter table check_item add column plan_node text not null default '';
