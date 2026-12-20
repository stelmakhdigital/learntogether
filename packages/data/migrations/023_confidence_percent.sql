-- Уверенность переехала с лестницы 1..5 в проценты: шаг стал тоньше, а число на
-- экране — тем, что человек действительно выставил (Brier считается по нему).
-- Старые значения — единственные, что меньше 6, и они всегда 1..5.
update event
   set payload = json_set(payload, '$.confidence', json_extract(payload, '$.confidence') * 20)
 where type = 'verdict'
   and json_valid(payload)
   and json_extract(payload, '$.confidence') is not null
   and json_extract(payload, '$.confidence') between 1 and 5;
