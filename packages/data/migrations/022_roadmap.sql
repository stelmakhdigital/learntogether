-- Учебный план: цель и путь к ней, выведенный из рёбер requires.
-- Прогресс не хранится — статус шага выводится из FSRS-состояния узла.
create table if not exists roadmap (
  id text primary key,
  title text not null,
  goal text not null,
  steps text not null,
  created_at text not null
);
