import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { addPracticeNode, listPracticeNodes, migrate, openDb, PRACTICE_NODE_MAX, removePracticeNode, upsertNode } from "../src/index.ts";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

test("a practice list is a focus: idempotent, capped, removable", () => {
  const db = openDb(":memory:");
  migrate(db, MIGRATIONS, ":memory:");
  db.prepare("insert into session (id, title, created_at) values ('ses_x', 'практика', '2026-06-01T00:00:00Z')").run();
  const ids: string[] = [];
  for (let i = 0; i < PRACTICE_NODE_MAX + 3; i += 1) {
    const n = upsertNode(db, { title: `узел ${i}` });
    ids.push(n.id);
    addPracticeNode(db, "ses_x", n.id);
    addPracticeNode(db, "ses_x", n.id); // второй раз — не второй узел
  }
  const listed = listPracticeNodes(db, "ses_x");
  assert.equal(listed.length, PRACTICE_NODE_MAX, "двенадцать — и стопка кончается");
  removePracticeNode(db, "ses_x", ids[0]!);
  assert.equal(listPracticeNodes(db, "ses_x").length, PRACTICE_NODE_MAX - 1);
  assert.throws(() => addPracticeNode(db, "ses_x", "nod_нет"), /нет в графе/);
  // каскад: удаление сессии не оставляет висящихfocus-строк
  db.prepare("delete from session where id = 'ses_x'").run();
  assert.equal(listPracticeNodes(db, "ses_x").length, 0);
});
