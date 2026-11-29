import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createSession, ftsQuery, migrate, openDb, searchClaims, type Db } from "@lth/data";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

function fresh(): { db: Db; sessionId: string } {
  const db = openDb(":memory:");
  migrate(db, { dir: MIGRATIONS, file: ":memory:" });
  return { db, sessionId: createSession(db, { title: "Термодинамика" }).id };
}

function put(db: Db, sessionId: string, text: string, group: number | null = null): string {
  const id = `cl_${Math.random().toString(36).slice(2, 9)}`;
  db.prepare(`insert into claim (id, session_id, text, is_root, "group", created_at) values (?, ?, ?, 0, ?, '2026-01-01T00:00:00Z')`)
    .run(id, sessionId, text, group);
  return id;
}

test("ftsQuery: words survive, syntax garbage cannot break the match", () => {
  assert.equal(ftsQuery("энтроп*"), "энтроп*");
  assert.equal(ftsQuery('Энтропия "; DROP TABLE claim; --'), '"Энтропия" AND "DROP" AND "TABLE" AND "claim"');
  assert.equal(ftsQuery("рычаг*"), "рычаг*");
  assert.equal(ftsQuery("   "), null);
  assert.equal(ftsQuery("***"), null);
  assert.equal(
    ftsQuery("рычаг момент сила опора тепло работа энергия давление объём"),
    // Spellings per е-position (original first); only eight words ever reach the match.
    '"рычаг" AND ("момент" OR "момёнт") AND "сила" AND "опора" AND ("тепло" OR "тёпло") AND "работа" AND ("энергия" OR "энёргия") AND ("давление" OR "давлёние" OR "давлениё")',
  );
});

test("the index follows the table: add, rename, remove", () => {
  const { db, sessionId } = fresh();
  const id = put(db, sessionId, "энтропия — мера числа микросостояний");
  assert.deepEqual(searchClaims(db, "энтроп*", 10).map((hit) => hit.id), [id], "insert не дошёл до индекса");

  db.prepare("update claim set text = 'свобода — это необходимость' where id = ?").run(id);
  assert.deepEqual(searchClaims(db, "энтроп*", 10), [], "старый текст остался в индексе");
  assert.deepEqual(searchClaims(db, "необходимость", 10).map((hit) => hit.id), [id], "новый текст не дошёл до индекса");

  db.prepare("delete from claim where id = ?").run(id);
  assert.deepEqual(searchClaims(db, "необходимость", 10), [], "удалённый узел ищется");
});

test("a hit carries group and layer, never coordinates", () => {
  const { db, sessionId } = fresh();
  const id = put(db, sessionId, "нулевое начало: система в равновесии", 3);
  db.prepare("update claim set layer = 2, x = 100, y = 200 where id = ?").run(id);
  const hits = searchClaims(db, "равновесии", 10);
  assert.deepEqual(hits, [{ id, text: "нулевое начало: система в равновесии", session_id: sessionId, group: 3, layer: 2 }]);
});

test("empty or garbage query answers empty, not an error", () => {
  const { db, sessionId } = fresh();
  put(db, sessionId, "что-то держим");
  assert.deepEqual(searchClaims(db, "«?!»", 10), []);
});

test("20k claims: the roadmap acceptance — prefix search under 150 ms at p95", () => {
  const { db, sessionId } = fresh();
  const ins = db.prepare(`insert into claim (id, session_id, text, is_root, "group", created_at) values (?, ?, ?, 0, ?, '2026-01-01T00:00:00Z')`);
  let seed = 42;
  const rnd = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const words = ["энтропия", "энтропийный", "вероятность", "макросостояние", "теплота", "КПД", "рычаг", "равновесие"];
  db.exec("begin");
  for (let i = 0; i < 20000; i += 1) {
    const w = words[Math.floor(rnd() * words.length)]!;
    ins.run(`cl_${i}`, sessionId, `узел ${i}: ${w} и то, что на него опирается`, Math.floor(rnd() * 6));
  }
  db.exec("commit");

  const terms = ["энтроп*", "энтропий*", "теплота", "рычаг", "макросостояни*", "КПД"];
  const times: number[] = [];
  for (let i = 0; i < 300; i += 1) {
    const term = terms[i % terms.length]!;
    const t0 = process.hrtime.bigint();
    searchClaims(db, term, 20);
    times.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  times.sort((a, b) => a - b);
  const p95 = times[Math.floor(times.length * 0.95)]!;
  assert.ok(p95 < 150, `p95 ${p95.toFixed(1)} мс — приёмка Этапа 3 (150 мс) не пройдена`);
  assert.ok(searchClaims(db, "энтроп*", 20).length === 20, "префикс обязан находить много");
});

test("е/ё: one spelling finds the other", () => {
  const { db, sessionId } = fresh();
  put(db, sessionId, "счёт тепла в калориметре");
  put(db, sessionId, "еще одна грань: её учёли");
  put(db, sessionId, "нее и её — одно и то же");
  assert.equal(searchClaims(db, "счет", 10).length, 1, "«счет» не нашёл «счёт»");
  assert.equal(searchClaims(db, "еще", 10).length, 1, "«еще» не нашёл «ещё» (замер Sentry: было 0)");
  assert.equal(searchClaims(db, "ее", 10).length, 2, "«ее» не нашёл «её» в обоих узлах");
  assert.equal(searchClaims(db, "неё", 10).length, 1, "«неё» не нашёл «нее»");
  assert.equal(searchClaims(db, "СЧЁТ", 10).length, 1, "регистр и ё должны быть при своих");
  const root = put(db, sessionId, "счет времени");
  assert.equal(searchClaims(db, "счёт*", 10).filter((hit) => hit.id === root).length, 1, "префикс с ё не нашёл е-написание");

  assert.equal(ftsQuery("еще"), '("еще" OR "ёще" OR "ещё")', "позиционные написания, не один переворот всех е");
  assert.equal(ftsQuery("рычаг"), '"рычаг"');
  // Кап 8 слов держится и с написаниями: восемь слов — восемь склеек.
  const eight = ftsQuery("рычаг момент сила опора тепло работа энергия давление")!;
  assert.equal(eight.split(" AND ").length, 8);
  put(db, sessionId, "рычаг момент сила опора тепло работа энергия давление");
  assert.equal(searchClaims(db, "рычаг момент сила опора тепло работа энергия давление", 10).length, 1, "восемь слов с написаниями должны находить, а не ронять поиск");
});

test("morphology: an exact miss retries on the stem, not on a coin flip", () => {
  const { db, sessionId } = fresh();
  // Ни одного вхождении «энтропия» словоформа́ми — только согнутые падежи и числа.
  const forms = ["энтропии", "энтропию", "энтропией", "энтропией же", "энтропиями", "об энтропии"];
  for (let i = 0; i < 20; i += 1) put(db, sessionId, `про ${forms[i % forms.length] ?? "энтропии"} узел ${i}`);
  put(db, sessionId, "про момент импульса совсем про другое");
  assert.equal(searchClaims(db, "энтропия", 50).length, 0 + 20, "ноль по точной форме — не приговор: стебловый повтор обязан найти все 20");
  assert.equal(searchClaims(db, "момент импульса", 50).length, 1, "точное попадание до стебла не дожидается");
  assert.equal(searchClaims(db, "сопротивление", 50).length, 0, "ни точных, ни стебловых — честный ноль");
  put(db, sessionId, "про счёта и счёту ни слова");
  assert.equal(searchClaims(db, "счёт", 50).length, 1, "четырёхбуквенное слово тоже стеблится: «счёт» ловит «счёта»");
});
