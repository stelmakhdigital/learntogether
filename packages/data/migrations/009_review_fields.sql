-- Этап 4, кусок 1: поля повторения у узла знания.
-- Смысл полей и формулы живут в packages/domain/src/repeat.ts (чистое ядро);
-- здесь только хранение. Проверяемые инварианты:
--   * у узла всегда есть срок (due_at) — очередь не должна догадываться;
--   * due_at/reviewed_at — текст в одной форме (%Y-%m-%dT%H:%M:%SZ), иначе
--     строковое сравнение due_at <= now врёт на разряде миллисекунд.

alter table claim add column stability real not null default 0;
alter table claim add column difficulty real not null default 0;
alter table claim add column reps integer not null default 0;
alter table claim add column lapses integer not null default 0;
-- Последний контакт с узлом: из него считается elapsed days для ядра. Без него
-- срок пришлось бы вычитать из интервала, а интервал округлён до суток.
alter table claim add column reviewed_at text;
alter table claim add column due_at text;

-- Узлы, дожившие до этой миграции, трогали в последний раз в день рождения
-- (шаг, который их породил, был принят). Первый вопрос — через сутки.
update claim
   set reviewed_at = strftime('%Y-%m-%dT%H:%M:%SZ', replace(substr(created_at, 1, 19), 'T', ' ')),
       due_at = strftime('%Y-%m-%dT%H:%M:%SZ', replace(substr(created_at, 1, 19), 'T', ' '), '+1 day')
 where due_at is null;

-- Новый узел рождается со сроком, а не с пустотой: очередь читает одно
-- условие, и ни один путь вставки (инструмент, импорт, скрипт) не может его
-- забыть. Явно проставленный срок не переставляется.
create trigger claim_review_birth_ai after insert on claim
begin
  update claim
     set reviewed_at = coalesce(reviewed_at, strftime('%Y-%m-%dT%H:%M:%SZ', replace(substr(new.created_at, 1, 19), 'T', ' '))),
         due_at = coalesce(due_at, strftime('%Y-%m-%dT%H:%M:%SZ', replace(substr(new.created_at, 1, 19), 'T', ' '), '+1 day'))
   where id = new.id;
end;

-- Очередь читается как `due_at <= now order by due_at limit N`.
create index claim_due on claim(due_at, id);
-- Узлы под сомнением — отдельный смысл очереди; частичный индекс держит только их.
create index claim_question on claim(status, id) where status = 'question';
-- Соседи по цепочке опор: детей по родителю раньше искали полным сканом.
create index claim_support_parent on claim_support(depends_on_claim_id);
