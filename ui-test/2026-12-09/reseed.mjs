// Возвращает карточке наступивший срок для прогонов flows.mjs.
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync("data/design.db");
db.prepare("update node set fsrs_state='review', due_at = ? where id = 'node_grad'").run(
  new Date(Date.now() - 3_600_000).toISOString().replace(/\.\d+Z$/, ".000+00:00"),
);
db.close();
console.log("срок возвращён");
