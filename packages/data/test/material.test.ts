import test from "node:test";
import assert from "node:assert/strict";
import {
  appendEvent,
  coverage,
  freshSession,
  markCovered,
  migrate,
  openDb,
  recordMaterial,
  upsertNode,
  nodeFragments,
} from "../src/index.ts";
import { fileURLToPath } from "node:url";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

function lesson(text: string) {
  const db = openDb(":memory:");
  migrate(db, MIGRATIONS, ":memory:");
  const { id } = freshSession(db, "урок");
  const seq = appendEvent(db, { sessionId: id, type: "material", actor: "learner", payload: { name: "doc.md", text } }).seq;
  const material = recordMaterial(db, { sessionId: id, seq, name: "doc.md", text });
  return { db, sessionId: id, material };
}

const TEXT = "# Введение\n\n" + "Энтропия меры не имеет. ".repeat(120) + "\n\n# Законы\n\n" + "Изоляция — идеализация. ".repeat(120);

test("coverage counts from rows and lists what is left unread", () => {
  const { db, sessionId, material } = lesson(TEXT);
  const before = coverage(db, sessionId)[0]!;
  assert.equal(before.fragments, material.fragments);
  assert.equal(before.covered, 0);
  assert.equal(before.uncovered.length, before.fragments, "пока никто не ручался узлом, весь материал непокрыт");
  assert.ok(before.uncovered.every((row) => row.excerpt !== ""), "список непокрытого называет фрагмент, а не id");

  const node = upsertNode(db, { title: "Энтропия", kind: "concept", sessionId });
  const marked = markCovered(db, { sessionId, nodeId: node.id, fragmentIds: ["1:1", "1:2", "42:9"], seq: 7 });
  assert.equal(marked.marked, 2);
  assert.deepEqual(marked.unknown, ["42:9"], "id, которого нет, не увеличивает покрытие молча (M-16)");

  const after = coverage(db, sessionId)[0]!;
  assert.equal(after.covered, 2);
  assert.equal(after.uncovered.length, after.fragments - 2, "число и список из одного запроса (M-17)");
  assert.deepEqual(nodeFragments(db, node.id).map((f) => f.id), ["1:1", "1:2"], "узел называет, чем он закрыт");
});

test("marking the same fragment twice changes nothing, twice", () => {
  const { db, sessionId } = lesson(TEXT);
  const node = upsertNode(db, { title: "Изоляция", kind: "concept", sessionId });
  markCovered(db, { sessionId, nodeId: node.id, fragmentIds: ["1:1"], seq: 3 });
  markCovered(db, { sessionId, nodeId: node.id, fragmentIds: ["1:1"], seq: 4 });
  assert.equal(coverage(db, sessionId)[0]?.covered, 1);
});

test("re-uploading a file rebuilds its fragments instead of stacking them", () => {
  const { db, sessionId } = lesson(TEXT);
  recordMaterial(db, { sessionId, seq: 1, name: "doc.md", text: "# Только одно\n\nКороткий текст." });
  const again = coverage(db, sessionId)[0]!;
  assert.equal(again.fragments, 1, "фрагменты пересозданного материала не наследуются от прежней версии");
});

test("«1:1» in two lessons are two fragments, not one", () => {
  // Это и был настоящий дефект схемы: адрес человекочитаем внутри урока, а ключ
  // фрагмента обязан различать уроки — иначе второй материал падает на UNIQUE.
  const db = openDb(":memory:");
  migrate(db, MIGRATIONS, ":memory:");
  const a = freshSession(db, "урок а");
  const b = freshSession(db, "урок б");
  for (const { id } of [a, b]) {
    const seq = appendEvent(db, { sessionId: id, type: "material", actor: "learner", payload: { name: "doc.md", text: TEXT } }).seq;
    recordMaterial(db, { sessionId: id, seq, name: "doc.md", text: TEXT });
  }
  const first = coverage(db, a.id)[0]!;
  const second = coverage(db, b.id)[0]!;
  assert.equal(first.uncovered[0]?.id, second.uncovered[0]?.id, "адрес одинаковый — он внутриурочный");
  const node = upsertNode(db, { title: "Энтропия", kind: "concept", sessionId: a.id });
  markCovered(db, { sessionId: a.id, nodeId: node.id, fragmentIds: [first.uncovered[0]!.id], seq: 5 });
  assert.equal(coverage(db, a.id)[0]!.covered, 1, "отметка закрыла фрагмент своего урока");
  assert.equal(coverage(db, b.id)[0]!.covered, 0, "и не тронула чужой");
});
