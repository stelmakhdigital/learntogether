-- Full-text search over node titles and summaries. A separate FTS index with
-- triggers, not content= sync: with content= a missed sync silently rots the
-- index, here every write path is one trigger long.

create virtual table node_search using fts5(
  node_id unindexed,
  title,
  summary,
  tokenize = 'unicode61 remove_diacritics 2'
);

insert into node_search (node_id, title, summary)
select id, title, summary from node;

create trigger node_search_ai after insert on node begin
  insert into node_search (node_id, title, summary) values (new.id, new.title, new.summary);
end;

create trigger node_search_au after update of title, summary on node begin
  delete from node_search where node_id = old.id;
  insert into node_search (node_id, title, summary) values (new.id, new.title, new.summary);
end;

create trigger node_search_ad after delete on node begin
  delete from node_search where node_id = old.id;
end;
