-- Этап 3, кусок 2: поля модели узла (контракт макета graph) и поиск FTS5.
-- Координаты заполняет кусок 3 (раскладка слоями); здесь только колонки и индекс окна.
-- «group» — зарезервированное слово SQLite, в кавычках всегда (проверено пробом 20k).

alter table claim add column "group" integer;
alter table claim add column status text not null default 'ok';
alter table claim add column layer integer;
alter table claim add column x real;
alter table claim add column y real;

create index claim_pos on claim(x, y);

-- Поиск по тексту узла. Внешняя таблица: текст живёт один раз в claim,
-- индекс синхронизируется триггерами; 'rebuild' ниже догоняет старые записи.
create virtual table claim_fts using fts5(
  text,
  content='claim',
  content_rowid='rowid',
  tokenize='unicode61'
);

-- Канон fts5 для внешних таблиц (sqlite.org/fts5.html): правка = удалить старое,
-- вставить новое; команде 'delete' обязаны быть переданы все индексированные колонки.
create trigger claim_fts_ai after insert on claim begin
  insert into claim_fts(rowid, text) values (new.rowid, new.text);
end;

create trigger claim_fts_au after update of text on claim begin
  insert into claim_fts(claim_fts, rowid, text) values ('delete', old.rowid, old.text);
  insert into claim_fts(rowid, text) values (new.rowid, new.text);
end;

create trigger claim_fts_ad after delete on claim begin
  insert into claim_fts(claim_fts, rowid, text) values ('delete', old.rowid, old.text);
end;

insert into claim_fts(claim_fts) values('rebuild');
