-- Группа узла — урок: стабильный dense rank урока по created_at
-- (tie-break id) среди всех уроков. Значение не зависит от того, какие уроки
-- появятся позже: у нового урока ранг всегда больше существующих.
-- Красится не весь rank: Map решает «шесть свежих», данные вручают факт.
update claim set "group" = (
  select count(*) + 1
    from session s2
    join session s1 on s1.id = claim.session_id
   where s2.created_at < s1.created_at
      or (s2.created_at = s1.created_at and s2.id < s1.id)
)
where "group" is null
   or "group" <> (
     select count(*) + 1
       from session s2
       join session s1 on s1.id = claim.session_id
      where s2.created_at < s1.created_at
         or (s2.created_at = s1.created_at and s2.id < s1.id)
   );
