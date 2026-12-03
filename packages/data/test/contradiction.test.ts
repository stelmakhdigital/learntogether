import test from "node:test";
import assert from "node:assert/strict";
import {
  appendEvent,
  contradictionsOf,
  freshSession,
  graphWindow,
  linkContradiction,
  linkNodes,
  migrate,
  openDb,
  resolveContradictions,
  upsertNode,
} from "../src/index.ts";
import { fileURLToPath } from "node:url";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

function lesson(title = "урок") {
  const db = openDb(":memory:");
  migrate(db, MIGRATIONS, ":memory:");
  return { db, session: freshSession(db, title) };
}

function pair(db: ReturnType<typeof openDb>) {
  const a = upsertNode(db, { title: "Энтропия меры не имеет" });
  const b = upsertNode(db, { title: "Изоляция — идеализация" });
  return { a, b };
}

test("противоречие без причины не заводится (M-19)", () => {
  const { db } = lesson();
  const { a, b } = pair(db);
  assert.throws(() => linkContradiction(db, { from: a.id, to: b.id, note: "   " }), /без причины/);
  assert.throws(() => linkContradiction(db, { from: a.id, to: a.id, note: "сам себе" }), /не противоречит себе/);
});

test("опора и опровержение между двумя узлами не уживаются (M-20)", () => {
  const { db } = lesson();
  const { a, b } = pair(db);
  linkNodes(db, { from: a.id, to: b.id, kind: "supports" });
  assert.throws(() => linkContradiction(db, { from: a.id, to: b.id, note: "разные определения" }), /опирается/);
  // and the other way round: «B builds on A» is the same pair
  assert.throws(() => linkContradiction(db, { from: b.id, to: a.id, note: "разные определения" }), /опирается/);

  const { db: free } = lesson();
  const second = pair(free);
  const edge = linkContradiction(free, { from: second.a.id, to: second.b.id, note: "одно и то же слово значит разное" });
  assert.equal(edge.kind, "contradicts");
  assert.equal(contradictionsOf(free, second.a.id)[0]?.other_title, second.b.title);
});

test("отстоянная сторона снимает противоречие, и оно уходит с карты (M-22)", () => {
  const { db, session } = lesson();
  const { a, b } = pair(db);
  linkContradiction(db, { from: a.id, to: b.id, note: "одно слово — два смысла" });
  assert.equal(graphWindow(db).edges.filter((e) => e.kind === "contradicts").length, 1, "пока спор открыт, он на карте");

  const verdict = appendEvent(db, { sessionId: session.id, type: "verdict", actor: "server", payload: { verdict: "correct" } });
  const settled = resolveContradictions(db, { nodeId: b.id, seq: verdict.seq });
  assert.equal(settled.length, 1);
  assert.equal(settled[0]?.resolved_seq, verdict.seq, "у снятия есть адрес в ленте");
  assert.equal(graphWindow(db).edges.filter((e) => e.kind === "contradicts").length, 0, "снятое с карты уходит");
  assert.equal(contradictionsOf(db, a.id).length, 0);
  assert.equal(resolveContradictions(db, { nodeId: b.id, seq: verdict.seq }).length, 0, "второй раз снимать нечего");
});

test("a settled conflict that comes back is live again", () => {
  // Уникальный ключ на пару держит одну строку: повторное заведение обязано
  // открыть её, а не молча оставить снятой.
  const { db, session } = lesson();
  const { a, b } = pair(db);
  linkContradiction(db, { from: a.id, to: b.id, note: "первая причина" });
  resolveContradictions(db, { nodeId: a.id, seq: appendEvent(db, { sessionId: session.id, type: "verdict", actor: "server", payload: {} }).seq });
  assert.equal(contradictionsOf(db, a.id).length, 0);

  linkContradiction(db, { from: a.id, to: b.id, note: "вторая причина" });
  assert.equal(contradictionsOf(db, a.id)[0]?.note, "вторая причина", "спор открыт заново, с новой причиной");
  assert.equal(graphWindow(db).edges.filter((e) => e.kind === "contradicts").length, 1);
});

test("a conflict raised the other way round reopens the same dispute", () => {
  // Ключ на пару один: заявить спор обратным направлением — то же самое событие,
  // оно обязано открыть строку, а не остаться снятой.
  const { db, session } = lesson();
  const { a, b } = pair(db);
  linkContradiction(db, { from: b.id, to: a.id, note: "заведён обратным направлением" });
  resolveContradictions(db, { nodeId: b.id, seq: appendEvent(db, { sessionId: session.id, type: "verdict", actor: "server", payload: {} }).seq });
  assert.equal(contradictionsOf(db, a.id).length, 0);

  linkContradiction(db, { from: a.id, to: b.id, note: "опять не уживаются" });
  assert.equal(contradictionsOf(db, a.id)[0]?.note, "опять не уживаются");
  assert.equal(graphWindow(db).edges.filter((e) => e.kind === "contradicts").length, 1, "на карте ровно одна линия спора");
});
