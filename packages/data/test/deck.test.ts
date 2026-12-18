import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createCard, dueCards, dueCardCount, DEFAULT_DECK_ID, listDecks } from "../src/index.ts";
import { createDeck, deleteDeck } from "../src/repos/deck.ts";
import { reviewNode, upsertNode } from "../src/repos/graph.ts";
import { migrate, openDb } from "../src/index.ts";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

function freshDb() {
  const db = openDb(":memory:");
  migrate(db, MIGRATIONS, ":memory:");
  return db;
}

test("a deck is born with a trimmed name, a repeated name finds the old deck", () => {
  const db = freshDb();
  const physics = createDeck(db, "  Физика  ");
  assert.equal(physics.title, "Физика");
  assert.throws(() => createDeck(db, "   "));
  const again = createDeck(db, "физика");
  assert.equal(again.id, physics.id, "тот же титул — та же колода");
});

test("deck numbers read the node: unseen is new, past-due is due", () => {
  const db = freshDb();
  let nowMs = Date.parse("2026-06-01T10:00:00Z");
  const clock = () => new Date(nowMs);
  const decks = listDecks(db, clock);
  assert.equal(decks.length, 1, "стоячая колода «Уроки» есть всегда");
  assert.deepEqual(
    { cards: decks[0]!.cards, due: decks[0]!.due, news: decks[0]!.news },
    { cards: 0, due: 0, news: 0 },
  );

  const node = upsertNode(db, { title: "Энтропия" }, clock);
  createCard(db, { nodeId: node.id, cue: "Что это", points: ["мера состояний"] }, clock);
  const unseen = listDecks(db, clock)[0]!;
  assert.deepEqual({ cards: unseen.cards, due: unseen.due, news: unseen.news }, { cards: 1, due: 0, news: 1 });

  reviewNode(db, node.id, "correct", undefined, clock); // обучение: срок +1 минута
  const learning = listDecks(db, clock)[0]!;
  assert.deepEqual({ cards: learning.cards, due: learning.due, news: learning.news }, { cards: 1, due: 0, news: 0 });

  nowMs += 61_000;
  const due = listDecks(db, clock)[0]!;
  assert.equal(due.due, 1, "срок наступил — колода это видит");
});

test("the queue filter answers only the asked deck", () => {
  const db = freshDb();
  const nowMs = Date.parse("2026-06-01T12:00:00Z");
  const clock = () => new Date(nowMs);
  const deck = createDeck(db, "Математика", clock);
  const node = upsertNode(db, { title: "Дробь" }, clock);
  const card = createCard(db, { nodeId: node.id, cue: "Что это", points: ["часть целого"], deckId: deck.id }, clock);
  // срок ставим руками: фильтр проверяет выборку, не планировщик
  db.prepare("update node set fsrs_state = 'review', due_at = ? where id = ?").run(
    new Date(nowMs - 1000).toISOString(),
    node.id,
  );
  assert.deepEqual(dueCards(db, clock, 20, deck.id).map((c) => c.id), [card.id]);
  assert.deepEqual(dueCards(db, clock, 20, DEFAULT_DECK_ID), [], "чужая колода не видит карточку");
  assert.equal(dueCards(db, clock).length, 1, "без фильтра видно всё");
});

test("карточка, с которой не знакомились, ждёт за просроченными, а не вне очереди", () => {
  const db = freshDb();
  const nowMs = Date.parse("2026-06-01T12:00:00Z");
  const clock = () => new Date(nowMs);
  const deck = createDeck(db, "Словарь", clock);

  const stale = upsertNode(db, { title: "Знаменатель" }, clock);
  createCard(db, { nodeId: stale.id, cue: "без чего нельзя", points: ["на ноль не делят"], deckId: deck.id }, clock);
  db.prepare("update node set fsrs_state = 'review', due_at = ? where id = ?").run(
    new Date(nowMs - 3_600_000).toISOString(),
    stale.id,
  );

  const fresh = upsertNode(db, { title: "Микроразметка" }, clock);
  createCard(db, { nodeId: fresh.id, cue: "чем обводят слово", points: ["тегом"], deckId: deck.id }, clock);

  const queue = dueCards(db, clock, 20, deck.id);
  assert.deepEqual(queue.map((c) => c.cue), ["без чего нельзя", "чем обводят слово"], "просроченная вперёд, новая за ней");
  assert.equal(queue[1]?.due_at, null, "у новой карточки даты ещё нет");
  assert.equal(queue[1]?.reason, "new", "экран называет новую карточку новой, а не «по сроку»");
  assert.equal(dueCardCount(db, clock), queue.length, "значок «к повтору» называет ту же очередь, что и экран");
});

test("a card carries up to four extra wordings of its question", () => {
  const db = freshDb();
  const node = upsertNode(db, { title: "Энтропия" }).id;
  const card = createCard(db, {
    nodeId: node,
    cue: "Что такое энтропия?",
    points: ["мера"],
    variants: ["  ", "Мера чего?", "Формула?", "Четвёртая", "Пятая лишняя"],
  });
  assert.deepEqual(card.variants, ["Мера чего?", "Формула?", "Четвёртая", "Пятая лишняя"], "пятая влезла, шестая бы не влезла");
  const overflow = createCard(db, {
    nodeId: node,
    cue: "другая",
    points: ["мера"],
    variants: ["а", "б", "в", "г", "д"],
  });
  assert.equal(overflow.variants.length, 4);
  const again = createCard(db, { nodeId: node, cue: "базовая", points: ["мера"] });
  assert.deepEqual(again.variants, []);
});

test("deleting a deck moves its cards to the default box; the default box stays", () => {
  const db = freshDb();
  const deck = createDeck(db, "История");
  const node = upsertNode(db, { title: "НЭП" });
  const card = createCard(db, { nodeId: node.id, cue: "Что это", points: ["новская экономическая политика"] , deckId: deck.id });
  assert.equal(deleteDeck(db, deck.id), true);
  const moved = db.prepare("select deck_id from card where id = ?").get(card.id) as { deck_id: string };
  assert.equal(moved.deck_id, DEFAULT_DECK_ID, "карточка переехала, а не погибла");
  assert.equal(deleteDeck(db, DEFAULT_DECK_ID), false, "основную колоду не удаляют");
  assert.equal(deleteDeck(db, "dk_нет"), false, "нет колоды — нет успеха");
});
