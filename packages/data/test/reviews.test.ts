import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  claimMemory,
  createSession,
  isoSecond,
  migrate,
  openContradiction,
  openDb,
  plannedMigrations,
  QUEUE_LIMIT,
  recordReview,
  rescheduleOnVerdict,
  reviewQueue,
  type Db,
  type QueueItem,
} from "@lth/data";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));

const DAY_MS = 86_400_000;
const NOW = new Date("2026-03-10T12:00:00Z");

function at(days: number, from: Date = NOW): Date {
  return new Date(from.getTime() + days * DAY_MS);
}

function fresh(): { db: Db; sessionId: string; drop: () => void } {
  // A file database: dates, WAL and indexes are part of what is being tested.
  const dir = mkdtempSync(join(tmpdir(), "lth-reviews-"));
  const db = openDb(join(dir, "graph.db"));
  migrate(db, { dir: MIGRATIONS, file: join(dir, "graph.db") });
  const sessionId = createSession(db, { title: "Повторения" }).id;
  return { db, sessionId, drop: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

/** Узлы одного чтения: `skipped` важен ровно там, где про него и тест, — они зовут reviewQueue. */
function queueOf(db: Db, at: Date, limit = 10): QueueItem[] {
  return reviewQueue(db, at, limit).reviews;
}

/** A node as the graph writes it; the birth trigger owns the review fields. */
function put(db: Db, sessionId: string, id: string, created: string, text = `узел ${id}`): void {
  db.prepare(`insert into claim (id, session_id, text, is_root, created_at) values (?, ?, ?, 1, ?)`).run(id, sessionId, text, created);
}

test("a node is born with a due date, in the one format the queue compares", () => {
  const { db, sessionId, drop } = fresh();
  put(db, sessionId, "clm_a", "2026-03-01T09:30:00Z");
  const memory = claimMemory(db, "clm_a")!;
  assert.equal(memory.reviewed_at, "2026-03-01T09:30:00Z", "последний контакт — день рождения узла");
  assert.equal(memory.due_at, "2026-03-02T09:30:00Z", "первый вопрос — через сутки");
  assert.match(memory.due_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/, "миллисекунды ломают строковое сравнение сроков");
  assert.deepEqual(
    { stability: memory.stability, difficulty: memory.difficulty, reps: memory.reps, lapses: memory.lapses },
    { stability: 0, difficulty: 0, reps: 0, lapses: 0 },
  );
  assert.equal(isoSecond(new Date("2026-03-10T12:00:00.472Z")), "2026-03-10T12:00:00Z");
  drop();
});

test("an explicit due date survives the birth trigger (an import brings its own schedule)", () => {
  const { db, sessionId, drop } = fresh();
  db.prepare(`insert into claim (id, session_id, text, is_root, created_at, due_at, reviewed_at, stability, reps)
              values (?, ?, ?, 1, ?, ?, ?, 40, 3)`)
    .run("clm_keep", sessionId, "ввезённый узел", "2026-01-01T00:00:00Z", "2027-01-01T00:00:00Z", "2026-02-01T00:00:00Z");
  assert.equal(claimMemory(db, "clm_keep")!.due_at, "2027-01-01T00:00:00Z");
  drop();
});

test("nodes that lived before the migration get a touch date and a first due date", () => {
  // Migrate to 008, fill rows, then migrate the whole set: 009 must backfill.
  const dir = mkdtempSync(join(tmpdir(), "lth-reviews-old-"));
  const source = plannedMigrations(MIGRATIONS).map((m) => m.name);
  const old = source.filter((name) => !name.startsWith("009") && !name.startsWith("010"));
  assert.ok(old.length >= 8 && source.length === old.length + 2, "миграции 009 и 010 ждут, что до них было 8");
  for (const name of old) copyFileSync(join(MIGRATIONS, name), join(dir, name));

  const file = join(dir, "old.db");
  const db = openDb(file);
  migrate(db, { dir, file });
  const sessionId = createSession(db, { title: "Старый урок" }).id;
  put(db, sessionId, "clm_old", "2026-02-05T18:00:00.250Z");
  const report = migrate(db, { dir: MIGRATIONS, file });
  assert.deepEqual(report.applied.filter((n) => n.startsWith("009")), source.filter((n) => n.startsWith("009")));

  const memory = claimMemory(db, "clm_old")!;
  assert.equal(memory.reviewed_at, "2026-02-05T18:00:00Z", "формат после backfill — тот же, что у новых узлов");
  assert.equal(memory.due_at, "2026-02-06T18:00:00Z");
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test("a first review moves the date by the interval the core named, and says so in the journal", () => {
  const { db, sessionId, drop } = fresh();
  put(db, sessionId, "clm_a", "2026-03-01T09:30:00Z");
  const record = recordReview(db, { claimId: "clm_a", rating: 3, now: NOW });
  assert.deepEqual(record, {
    claim_id: "clm_a",
    rating: 3,
    interval_days: 2,
    due_at: "2026-03-12T12:00:00Z",
    stability: 2.4,
    difficulty: 6,
    reps: 1,
    lapses: 0,
    retrievability: 1,
  });
  const memory = claimMemory(db, "clm_a")!;
  assert.equal(memory.due_at, record.due_at);
  assert.equal(memory.reviewed_at, "2026-03-10T12:00:00Z");

  const events = db.prepare("select type, actor, payload from event order by seq").all() as { type: string; actor: string; payload: string }[];
  const review = events.find((row) => row.type === "review")!;
  assert.equal(review.actor, "server");
  assert.deepEqual(JSON.parse(review.payload), {
    claim_id: "clm_a",
    // Экран ленты пишет строку по этому payload и в граф не заглядывает.
    text: "узел clm_a",
    rating: 3,
    interval_days: 2,
    due_at: "2026-03-12T12:00:00Z",
    stability: 2.4,
    difficulty: 6,
  });
  drop();
});

test("the answer to a review is not a wish: the stored state is what the core returned", () => {
  const { db, sessionId, drop } = fresh();
  put(db, sessionId, "clm_a", "2026-03-01T09:30:00Z");
  recordReview(db, { claimId: "clm_a", rating: 3, now: NOW });
  const second = recordReview(db, { claimId: "clm_a", rating: 3, now: at(2) });
  assert.ok(second.interval_days > 2, `второй good должен расти, получили ${second.interval_days}`);
  const lapsed = recordReview(db, { claimId: "clm_a", rating: 1, now: at(2 + second.interval_days) });
  assert.equal(lapsed.lapses, 1);
  assert.ok(lapsed.interval_days < second.interval_days, "again роняет срок");
  assert.equal(claimMemory(db, "clm_a")!.lapses, 1);
  drop();
});

test("a review of a node that does not exist is refused, and nothing half-written stays", () => {
  const { db, sessionId, drop } = fresh();
  put(db, sessionId, "clm_a", "2026-03-01T09:30:00Z");
  assert.throws(() => recordReview(db, { claimId: "clm_no", rating: 3, now: NOW }), /графе нет/);
  assert.equal((db.prepare("select count(*) n from event where type = 'review'").get() as { n: number }).n, 0);
  assert.throws(() => recordReview(db, { claimId: "clm_a", rating: 9 as 3, now: NOW }), RangeError);
  assert.equal(claimMemory(db, "clm_a")!.reps, 0, "отказ не тронул состояние узла");
  drop();
});

test("the queue names matured nodes oldest first and counts the days they waited", () => {
  const { db, sessionId, drop } = fresh();
  put(db, sessionId, "clm_old", "2026-01-01T00:00:00Z");
  put(db, sessionId, "clm_new", "2026-03-09T00:00:00Z");
  put(db, sessionId, "clm_future", "2026-03-20T00:00:00Z");
  const queue = queueOf(db, NOW, 10);
  assert.deepEqual(queue.map((row) => [row.id, row.reason]), [
    ["clm_old", "due"],
    ["clm_new", "due"],
  ], "зрелые — по сроку, будущий узел не позван");
  assert.equal(queue[0]!.overdue_days, 67);
  assert.equal(queue[1]!.overdue_days, 0);
  drop();
});

test("a node under an open contradiction is offered even when its date is far away", () => {
  const { db, sessionId, drop } = fresh();
  put(db, sessionId, "clm_solid", "2026-03-01T00:00:00Z");
  put(db, sessionId, "clm_doubted", "2026-03-01T00:00:00Z");
  recordReview(db, { claimId: "clm_doubted", rating: 4, now: NOW });
  const item = queueOf(db, NOW, 10).find((row) => row.id === "clm_doubted");
  assert.equal(item, undefined, "свежеотвеченный узел не возвращается сразу");

  openContradiction(db, { sessionId, claimId: "clm_solid", againstClaimId: "clm_doubted", evidence: "ученик назвал две разные цены" });
  const offered = queueOf(db, NOW, 10).find((row) => row.id === "clm_doubted")!;
  assert.equal(offered.reason, "questioned");
  assert.equal(offered.status, "question");
  assert.ok(offered.due_at > isoSecond(NOW), "срок ещё не наступил — зовёт сомнение, а не срок");
  drop();
});

test("neighbours along the support chain ride with the node they hold", () => {
  const { db, sessionId, drop } = fresh();
  put(db, sessionId, "clm_parent", "2026-03-01T00:00:00Z");
  put(db, sessionId, "clm_kid", "2026-03-01T00:00:00Z");
  put(db, sessionId, "clm_alone", "2026-03-01T00:00:00Z");
  db.prepare("insert into claim_support (claim_id, depends_on_claim_id) values ('clm_kid', 'clm_parent')").run();
  // Only the kid is matured; the parent and the lone node are scheduled for later.
  db.prepare("update claim set due_at = '2026-03-09T00:00:00Z' where id = 'clm_kid'").run();
  db.prepare("update claim set due_at = '2027-01-01T00:00:00Z' where id = 'clm_parent'").run();
  db.prepare("update claim set due_at = '2027-01-01T00:00:00Z' where id = 'clm_alone'").run();

  const queue = queueOf(db, NOW, 1);
  assert.deepEqual(queue.map((row) => [row.id, row.reason]), [["clm_kid", "due"]], "limit держит и соседей");

  const wide = queueOf(db, NOW, 5);
  assert.deepEqual(wide.map((row) => [row.id, row.reason]), [
    ["clm_kid", "due"],
    ["clm_parent", "neighbour"],
  ], "цепочка идёт вместе, одинокий узел — нет");
  drop();
});

test("«чуть раньше срока» decides by the share of the interval spent, not by days", () => {
  const { db, sessionId, drop } = fresh();
  put(db, sessionId, "clm_short", "2026-03-01T00:00:00Z");
  put(db, sessionId, "clm_long", "2026-03-01T00:00:00Z");
  recordReview(db, { claimId: "clm_short", rating: 3, now: NOW });
  recordReview(db, { claimId: "clm_long", rating: 4, now: NOW });
  assert.deepEqual(queueOf(db, NOW, 10).map((row) => row.id), [], "сразу после ответа очередь пуста");

  // Short card: interval 2 days, offerable after 1.8 of them. Long card:
  // interval 6 days, offerable after 5.4 — the same day count means different things.
  assert.deepEqual(queueOf(db, at(1), 10).map((row) => row.id), [], "половина интервала — это ещё не «чуть раньше»");
  const early = queueOf(db, at(1.9), 10);
  assert.deepEqual(early.map((row) => [row.id, row.reason]), [["clm_short", "early"]]);
  assert.ok(early[0]!.due_at > isoSecond(at(1.9)), "раньше срока — это ещё не срок");
  assert.ok(early[0]!.retrievability !== null && early[0]!.retrievability < 0.95);

  const late = queueOf(db, at(3), 10).map((row) => [row.id, row.reason]);
  assert.ok(late.some(([id, reason]) => id === "clm_short" && reason === "due"), "просроченный узел идёт как зрелый, а не как ранний");
  drop();
});

test("the queue is capped, ordered and repeats no node", () => {
  const { db, sessionId, drop } = fresh();
  for (let i = 0; i < 30; i += 1) put(db, sessionId, `clm_${String(i).padStart(3, "0")}`, "2026-03-01T00:00:00Z");
  const queue = queueOf(db, NOW, 1000);
  assert.ok(queue.length <= QUEUE_LIMIT, `Queue limit is ${QUEUE_LIMIT}, got ${queue.length}`);
  assert.equal(new Set(queue.map((row) => row.id)).size, queue.length);
  assert.deepEqual(queue.map((row) => row.id), queueOf(db, NOW, 1000).map((row) => row.id), "порядок детерминирован");
  assert.equal(queueOf(db, NOW, 0).length, 1, "ноль — это один узел, а не пустой экран");
  drop();
});

test("a row whose date does not read is skipped and counted, not taken for 1970", () => {
  const { db, sessionId, drop } = fresh();
  put(db, sessionId, "clm_a", "2026-03-01T00:00:00Z");
  put(db, sessionId, "clm_ripe", "2026-01-01T00:00:00Z");
  // The queue picks a doubted node whatever its date says — so a corrupt date
  // on such a node must neither become «due» nor take the whole read down.
  db.prepare("update claim set status = 'question', due_at = 'завтра' where id = 'clm_a'").run();
  const read = reviewQueue(db, NOW, 5);
  assert.deepEqual(read.reviews.map((row) => row.id), ["clm_ripe"], "остальные узлы доезжают");
  assert.equal(read.skipped, 1, "пропуск назван числом, а не промолчан");
  // Запись ответа остаётся строгой: по нечитаемой дате писать нельзя.
  db.prepare("update claim set due_at = '2026-03-20T00:00:00Z', reviewed_at = 'на глаз' where id = 'clm_a'").run();
  assert.throws(() => recordReview(db, { claimId: "clm_a", rating: 3, now: NOW }), /момент времени/);
  drop();
});

test("the review migrations are exactly 009 then 010, each once", () => {
  const names = readdirSync(MIGRATIONS).filter((n) => n.startsWith("009") || n.startsWith("010"));
  assert.deepEqual(names, ["009_review_fields.sql", "010_check_claim.sql"]);
  assert.equal(plannedMigrations(MIGRATIONS).at(-1)!.name, "010_check_claim.sql");
});

test("the queue reads the whole graph: a repetition does not belong to one lesson", () => {
  // Замысел, а не случайность: повторяется удержанное, а не то, что ученик
  // смотрит сейчас. Область экрана задаётся session_id в самом пункте.
  const { db, sessionId, drop } = fresh();
  put(db, sessionId, "clm_first_lesson", "2026-01-01T00:00:00Z");
  const other = createSession(db, { title: "Второй урок" }).id;
  put(db, other, "clm_second_lesson", "2026-01-02T00:00:00Z");

  const queue = queueOf(db, NOW, 10);
  assert.deepEqual(queue.map((row) => [row.id, row.session_id, row.reason]), [
    ["clm_first_lesson", sessionId, "due"],
    ["clm_second_lesson", other, "due"],
  ], "узел чужого урока приезжает так же, как своего");
  drop();
});

test("a node with no due date is skipped by every reason and named in skipped", () => {
  const { db, sessionId, drop } = fresh();
  put(db, sessionId, "clm_undated", "2026-01-01T00:00:00Z");
  put(db, sessionId, "clm_ripe", "2026-03-09T00:00:00Z");
  // Триггер рождения срабатывает на insert; прямой update его обходит — так и
  // выглядит строка, пришедшая мимо путей записи: без срока вообще.
  db.prepare("update claim set due_at = null where id = 'clm_undated'").run();

  // Шаг «срок» отсекает их условием, «раньше срока» не зовёт: срока нет — не о чём говорить.
  assert.deepEqual(queueOf(db, NOW, 10).map((row) => row.id), ["clm_ripe"]);

  // Ровно случай из [R11]: узел под сомнением без срока.
  db.prepare("update claim set status = 'question' where id = 'clm_undated'").run();
  const questioned = reviewQueue(db, NOW, 10);
  assert.deepEqual(questioned.reviews.map((row) => [row.id, row.reason]), [["clm_ripe", "due"]],
    "одна строка без срока не обнуляет очередь");
  assert.equal(questioned.skipped, 1, "и не проходит молча: пропуск в ответе");

  // Сосед по цепочке опор — причина, которой тоже есть что сказать о сроке: тот же исход.
  db.prepare("update claim set status = 'ok' where id = 'clm_undated'").run();
  db.prepare("insert into claim_support (claim_id, depends_on_claim_id) values ('clm_ripe', 'clm_undated')").run();
  const ring = reviewQueue(db, NOW, 5);
  assert.deepEqual(ring.reviews.map((row) => [row.id, row.reason]), [["clm_ripe", "due"]]);
  assert.equal(ring.skipped, 1);
  drop();
});

/**
 * Политика вердикта: срок — следствие факта, следствие не отменяет факта и не
 * имеет права молчать. `rescheduleOnVerdict` — единственная дверь, через которую
 * вердикта касается памяти; она же стоит на рождении узла.
 */
test("a reschedule over unreadable memory dates is a named skip and touches nothing", () => {
  const { db, sessionId, drop } = fresh();
  put(db, sessionId, "clm_ripe", "2026-01-01T00:00:00Z");
  recordReview(db, { claimId: "clm_ripe", rating: 3, now: NOW });
  const before = claimMemory(db, "clm_ripe")!;
  const reviewsBefore = (db.prepare("select count(*) n from event where type = 'review'").get() as { n: number }).n;
  db.prepare("update claim set reviewed_at = 'на глаз' where id = 'clm_ripe'").run();

  assert.doesNotThrow(() =>
    rescheduleOnVerdict(db, { claimId: "clm_ripe", status: "passed", unknown: false, confidence: 90, at: isoSecond(at(2)) }),
  );
  const after = claimMemory(db, "clm_ripe")!;
  assert.deepEqual({ stability: after.stability, reps: after.reps, due_at: after.due_at, reviewed_at: after.reviewed_at },
    { stability: before.stability, reps: before.reps, due_at: before.due_at, reviewed_at: "на глаз" },
    "сроки не тронуты: последнее честное значение остаётся");

  const events = db.prepare("select type, payload from event where type = 'review_skipped'").all() as { type: string; payload: string }[];
  assert.equal(events.length, 1, "пропуск назван в журнале урока");
  const payload = JSON.parse(events[0]!.payload) as Record<string, unknown>;
  assert.deepEqual(payload, { claim_id: "clm_ripe", text: "узел clm_ripe", reason: "unreadable_reviewed_at" });
  assert.equal((db.prepare("select count(*) n from event where type = 'review'").get() as { n: number }).n, reviewsBefore,
    "ни одного нового review: пересчёт не случился");
  drop();
});

test("a row with no readable due date skips with that reason named", () => {
  const { db, sessionId, drop } = fresh();
  put(db, sessionId, "clm_undated", "2026-01-01T00:00:00Z");
  db.prepare("update claim set due_at = null where id = 'clm_undated'").run();

  rescheduleOnVerdict(db, { claimId: "clm_undated", status: "passed", unknown: false, confidence: 90, at: isoSecond(NOW) });
  const payload = JSON.parse((db.prepare("select payload from event where type = 'review_skipped'").get() as { payload: string }).payload) as { reason: string };
  assert.equal(payload.reason, "unreadable_due_at");
  drop();
});

test("readable dates keep the plain path: the verdict reschedules, no skip is written", () => {
  const { db, sessionId, drop } = fresh();
  put(db, sessionId, "clm_ok", "2026-01-01T00:00:00Z");
  rescheduleOnVerdict(db, { claimId: "clm_ok", status: "passed", unknown: false, confidence: 90, at: isoSecond(NOW) });
  const memory = claimMemory(db, "clm_ok")!;
  assert.deepEqual({ stability: memory.stability, reps: memory.reps }, { stability: 5.8, reps: 1 });
  assert.equal(memory.due_at, "2026-03-16T12:00:00Z", "срок — момент ответа плюс интервал планировщика");
  assert.equal((db.prepare("select count(*) n from event where type = 'review_skipped'").get() as { n: number }).n, 0);
  drop();
});
