-- 013_jobs.sql
-- Background jobs (wave 5): the queue lives in the base, so a restart resumes
-- what it never finished instead of losing the promise silently.
create table job (
  id text primary key,
  kind text not null,
  session_id text not null references session(id),
  instruction text not null,
  status text not null default 'queued'
    check (status in ('queued', 'running', 'done', 'failed')),
  detail text not null default '',
  created_at text not null,
  started_at text,
  finished_at text
);

create index job_queue on job (status, created_at);
