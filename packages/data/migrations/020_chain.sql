-- Цепочка вывода: посылки jointly влекут заключение (референс: chains как
-- первоклассная сущность, наш собственный формат). premises — json-массив
-- id узлов, отсортированный: дубль цепочки опознаётся уникальным индексом.
create table if not exists chain (
  id text primary key,
  conclusion text not null references node(id) on delete cascade,
  premises text not null,
  note text not null default '',
  session text not null default '',
  created_at text not null
);
create unique index if not exists chain_uniq on chain (conclusion, premises);
