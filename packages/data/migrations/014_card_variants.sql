-- 014_card_variants.sql
-- Extra wordings of the same recall question. One node, one schedule (D-012);
-- variants only change how the question is phrased from round to round.

alter table card add column variants text not null default '[]';
