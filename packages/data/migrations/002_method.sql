-- Этап 1: то, что сделалось в уроке. События только добавляются, открытая
-- проверка ровно одна, эталон проверки записывается вместе с проверкой.

create table event (
  id text primary key,
  session_id text not null references session(id) on delete cascade,
  seq integer not null,
  type text not null,
  actor text not null check (actor in ('teacher', 'learner', 'server')),
  payload text not null,
  created_at text not null
);

create unique index event_session_seq on event(session_id, seq);
create index event_session_time on event(session_id, created_at);

create trigger event_no_update
before update on event
begin
  select raise(abort, 'события только добавляются');
end;

create trigger event_no_delete
before delete on event
begin
  select raise(abort, 'события только добавляются');
end;

create table session_capability (
  session_id text not null references session(id) on delete cascade,
  capability text not null,
  granted_at text not null,
  primary key (session_id, capability)
);

create table goal (
  id text primary key,
  session_id text not null references session(id) on delete cascade,
  aim text not null,
  ready_when text not null,
  created_at text not null
);

create table plan_node (
  id text primary key,
  session_id text not null references session(id) on delete cascade,
  parent_id text references plan_node(id) on delete cascade,
  title text not null,
  why text not null,
  ready_when text not null,
  position integer not null,
  accepted_at text
);

create index plan_node_session on plan_node(session_id, position);

create table step (
  id text primary key,
  session_id text not null references session(id) on delete cascade,
  plan_node_id text not null references plan_node(id) on delete restrict,
  status text not null check (status in ('open', 'accepted', 'dropped')),
  created_at text not null,
  accepted_at text
);

create index step_session_status on step(session_id, status);

-- Имя таблицы приходится кавычить: check — ключевое слово SQL.
create table "check" (
  id text primary key,
  session_id text not null references session(id) on delete cascade,
  step_id text not null references step(id) on delete cascade,
  kind text not null check (kind in ('choice', 'explain')),
  stem text not null,
  -- Ключ и эталон появляются вместе с проверкой и больше не меняются:
  -- менять нечем, ни одного обновляющего метода у репозитория нет.
  correct_choice integer,
  reference text,
  reference_hash text,
  created_at text not null,
  answered_at text,
  closed_at text,
  check (kind = 'choice' and correct_choice is not null or kind = 'explain' and reference is not null)
);

-- M-03: открытая проверка одна. Индекс держит правило даже если код о нём
-- забудет — вторая вставка не пройдёт на уровне базы.
create unique index check_one_open on "check"(session_id) where closed_at is null;

create table check_option (
  check_id text not null references "check"(id) on delete cascade,
  position integer not null,
  text text not null,
  primary key (check_id, position)
);

create table answer (
  id text primary key,
  check_id text not null references "check"(id) on delete cascade,
  chosen_position integer,
  text text,
  unknown integer not null default 0 check (unknown in (0, 1)),
  confidence integer not null check (confidence between 0 and 100),
  created_at text not null
);

create unique index answer_one_per_check on answer(check_id);

create table verdict (
  id text primary key,
  check_id text not null references "check"(id) on delete cascade,
  status text not null check (status in ('passed', 'not_yet')),
  reason text not null,
  created_at text not null
);

create unique index verdict_one_per_check on verdict(check_id);

create table claim (
  id text primary key,
  session_id text not null references session(id) on delete cascade,
  origin_step_id text references step(id) on delete set null,
  text text not null,
  is_root integer not null default 0 check (is_root in (0, 1)),
  created_at text not null
);

create table claim_support (
  claim_id text not null references claim(id) on delete cascade,
  depends_on_claim_id text not null references claim(id) on delete cascade,
  primary key (claim_id, depends_on_claim_id),
  check (claim_id <> depends_on_claim_id)
);

create table contradiction (
  id text primary key,
  session_id text not null references session(id) on delete cascade,
  claim_id text not null references claim(id) on delete cascade,
  against_claim_id text not null references claim(id) on delete cascade,
  evidence text not null,
  outcome text check (outcome in ('kept', 'replaced')),
  opened_at text not null,
  resolved_at text,
  check (claim_id <> against_claim_id)
);

create index contradiction_open on contradiction(session_id) where resolved_at is null;

-- Служебная работа, которую человек может посмотреть: вызовы инструментов и
-- отказы по ним.
create table tool_call (
  id text primary key,
  session_id text not null references session(id) on delete cascade,
  name text not null,
  args text not null,
  denial text,
  created_at text not null
);

create index tool_call_session on tool_call(session_id, created_at);
