-- 008_setting.sql
-- Server settings live in the base: the desktop app has no other persistent
-- home, and the base file is already the user's private data. The API key is
-- stored here as given — this machine is the trust boundary; the wire only
-- ever reports presence, never the value.

create table setting (
  key text primary key,
  value text not null,
  updated_at text not null
);
