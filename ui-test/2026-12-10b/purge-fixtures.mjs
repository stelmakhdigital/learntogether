// FIXTURE: из демо-рейла вычищаются сессии-артефакты прогонов (flows создаёт
// практику каждый заход). Удаляем через сервер — он знает свои каскады.
import { DatabaseSync } from "node:sqlite";
const base = process.argv[2] ?? "http://127.0.0.1:8789";
const KEEP = ["ses_fkgvg4sdnsxz2sgl27he0x4k", "ses_scjn3a2e3d9sch5sgaak1vg3"];
const db = new DatabaseSync("data/design.db");
const junk = db
  .prepare("select id, title from session where id not in (" + KEEP.map(() => "?").join(",") + ")")
  .all(...KEEP)
  .filter((s) => /^(Проб|Практика: \d цеп|chains\.practice)/.test(s.title));
db.close();
let gone = 0;
for (const s of junk) {
  const r = await fetch(`${base}/v1/sessions/${s.id}`, { method: "DELETE" });
  if (r.ok) gone += 1;
}
console.log("удалено сессий:", gone, "из", junk.length);
