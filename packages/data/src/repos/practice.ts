// Which graph nodes a practice session is about. Twelve at most: a practice
// list longer than a screen is a pile, not a focus.
import { systemClock, type Clock } from "@lth/domain";
import type { Db } from "../migrate.ts";

export const PRACTICE_NODE_MAX = 12;

export function addPracticeNode(db: Db, sessionId: string, nodeId: string, now: Clock = systemClock): void {
  const node = db.prepare("select id from node where id = ?").get(nodeId);
  if (node === undefined) throw new Error(`узла ${nodeId} нет в графе`);
  const count = (db.prepare("select count(*) as n from practice_node where session_id = ?").get(sessionId) as { n: number }).n;
  const exists = db.prepare("select 1 from practice_node where session_id = ? and node_id = ?").get(sessionId, nodeId);
  if (exists !== undefined || count >= PRACTICE_NODE_MAX) return;
  db.prepare("insert into practice_node (session_id, node_id, added_at) values (?, ?, ?)").run(sessionId, nodeId, now().toISOString());
}

export function removePracticeNode(db: Db, sessionId: string, nodeId: string): void {
  db.prepare("delete from practice_node where session_id = ? and node_id = ?").run(sessionId, nodeId);
}

export function listPracticeNodes(db: Db, sessionId: string): { id: string; title: string }[] {
  return db
    .prepare(
      `select n.id, n.title from practice_node p join node n on n.id = p.node_id
       where p.session_id = ? order by p.added_at`,
    )
    .all(sessionId) as { id: string; title: string }[];
}
