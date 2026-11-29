-- Статус узла стал смысловым каналом (открытое сомнение ⇔ «под вопросом»).
-- Дёшево и без перестройки таблицы (миграция внутри транзакции, foreign_keys
-- не переключить): домен держат триггеры, CHECK дал бы то же, ценой drop/rename.
create trigger claim_status_bi before insert on claim
begin
  select case when new.status not in ('ok', 'question')
    then raise(abort, 'claim.status бывает только ok или question') end;
end;

create trigger claim_status_bu before update of status on claim
begin
  select case when new.status not in ('ok', 'question')
    then raise(abort, 'claim.status бывает только ok или question') end;
end;
