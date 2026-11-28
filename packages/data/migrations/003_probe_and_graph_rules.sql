-- Замер: что модель увидела о держании темы. Наблюдения добавляются, а не
-- правятся: поздний взгляд — новый факт, и урок хранит след меняющегося
-- понимания, а не текущее впечатление.

create table observation (
  id text primary key,
  session_id text not null references session(id) on delete cascade,
  sign text not null,
  relation text not null check (relation in ('holds', 'partial', 'absent', 'confused')),
  note text,
  created_at text not null
);

create index observation_session on observation(session_id, created_at);

-- «Держит неверное» и «не знает» — разные вещи: у первого есть содержание, и с
-- ним работают иначе, чем с пустотой.

-- M-08: шаг рождает один узел знания. Повторная запись того же шага дубль не
-- создаёт — индекс держит это, даже если код забудет посмотреть.
create unique index claim_one_per_step on claim(origin_step_id) where origin_step_id is not null;
