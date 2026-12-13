// FIXTURE: чистая лента демо-сессий — мусор и повторы это следы прогонов.
import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync("data/design.db");
const JUNK = /^((bn)+|(n)+|(п)+|o+|окок|тест\d*)$/i;
let removed = 0;
for (const { id: sid } of db.prepare("select id from session").all()) {
  const evs = db.prepare("select seq, type, actor, payload from event where session_id = ? order by seq").all(sid);
  const del = [];
  const seenLearner = new Set();
  const seenTeacher = new Set();
  let dropTeacherRun = false;
  for (const e of evs) {
    let text = "";
    try { text = JSON.parse(e.payload)?.text ?? ""; } catch {}
    if (e.type === "say") {
      if (e.actor === "learner") {
        dropTeacherRun = false;
        if (JUNK.test(text.trim())) { del.push(e.seq); dropTeacherRun = true; continue; }
        if (seenLearner.has(text)) { del.push(e.seq); dropTeacherRun = true; continue; }
        seenLearner.add(text);
      } else {
        // мока-учитель повторяет один и тот же абзац на каждый ход: в ленте
        // демо это читается как сломанный урок — оставляем первое вхождение
        if (dropTeacherRun) { del.push(e.seq); continue; }
        if (seenTeacher.has(text)) { del.push(e.seq); continue; }
        seenTeacher.add(text);
      }
    } else if (dropTeacherRun && (e.type === "thinking")) {
      del.push(e.seq);
    } else if (e.type !== "say") {
      dropTeacherRun = false;
    }
  }
  if (del.length) {
    const st = db.prepare("delete from event where session_id = ? and seq = ?");
    for (const q of del) st.run(sid, q);
    removed += del.length;
  }
}
console.log("удалено событий:", removed);
