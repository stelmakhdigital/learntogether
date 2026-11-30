import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createSession, migrate, openContradiction, openDb, recordReview, type Db } from "@lth/data";
import { buildApp } from "../src/index.ts";

const TOKEN = "check-token-01";
const MIGRATIONS = fileURLToPath(new URL("../../data/migrations", import.meta.url));

function store(): Db {
  const opened = openDb(":memory:");
  migrate(opened, { dir: MIGRATIONS, file: ":memory:" });
  return opened;
}

function appWith(db: Db) {
  return buildApp({ db, token: TOKEN, uiDist: join(tmpdir(), "lth-нет-интерфейса") });
}

function auth(): string {
  return `Bearer ${TOKEN}`;
}

/** A lesson with nodes of chosen ages; the birth trigger gives them their dates. */
function seed(db: Db, title = "Повторения"): string {
  const sessionId = createSession(db, { title }).id;
  const ins = db.prepare(`insert into claim (id, session_id, text, is_root, created_at) values (?, ?, ?, 1, ?)`);
  ins.run("clm_old", sessionId, "первое начало", "2026-01-01T00:00:00Z");
  ins.run("clm_fresh", sessionId, "вчерашний узел", "2026-03-01T00:00:00Z");
  return sessionId;
}

function queue(app: ReturnType<typeof appWith>, query = "") {
  return app.inject({ url: `/api/reviews/due${query}`, headers: { authorization: auth() } });
}

test("the queue answers only to the access token", async () => {
  const app = appWith(store());
  for (const header of [undefined, "", "Bearer чужой", "токен без схемы"]) {
    const response = await app.inject({
      url: "/api/reviews/due",
      ...(header === undefined ? {} : { headers: { authorization: header } }),
    });
    assert.equal(response.statusCode, 401, `пропустил запрос без токена: "${header}"`);
    assert.match(response.json().error, /токен/);
  }
  assert.equal((await queue(app)).statusCode, 200);
  await app.close();
});

test("an empty graph answers an empty queue and names the moment it read", async () => {
  const app = appWith(store());
  const before = Date.now();
  const body = (await queue(app)).json();
  assert.deepEqual(Object.keys(body).sort(), ["at", "limit", "reviews", "skipped"]);
  assert.deepEqual(body.reviews, []);
  assert.equal(body.limit, 10);
  assert.equal(body.skipped, 0, "нечего пропускать — пропуск обязан быть нулём, а не отсутствием поля");
  const at = Date.parse(body.at);
  assert.ok(Number.isFinite(at), "at — настоящий момент, а не строка на память");
  assert.ok(at >= before - 1000 && at <= Date.now() + 1000);
  await app.close();
});

test("matured nodes come back oldest first, with the reason the queue chose them", async () => {
  const db = store();
  seed(db);
  const app = appWith(db);
  const response = await queue(app, "?limit=5");
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.deepEqual(body.reviews.map((row: { id: string; reason: string }) => [row.id, row.reason]), [
    ["clm_old", "due"],
    ["clm_fresh", "due"],
  ]);
  const first = body.reviews[0];
  assert.deepEqual(Object.keys(first).sort(), [
    "difficulty", "due_at", "id", "lapses", "overdue_days", "reason", "reps",
    "retrievability", "reviewed_at", "session_id", "stability", "status", "text",
  ]);
  assert.equal(first.text, "первое начало");
  assert.ok(first.overdue_days > 0);
  // A node that has never been asked has no memory to predict from: null, not 0 %.
  assert.equal(first.retrievability, null);
  await app.close();
});

test("a node answered through the scheduler leaves the queue and the transcript sees the answer", async () => {
  const db = store();
  const sessionId = seed(db);
  const app = appWith(db);
  assert.deepEqual((await queue(app, "?limit=1")).json().reviews.map((row: { id: string }) => row.id), ["clm_old"]);

  recordReview(db, { claimId: "clm_old", rating: 3, now: new Date() });
  assert.deepEqual((await queue(app, "?limit=1")).json().reviews.map((row: { id: string }) => row.id), ["clm_fresh"]);

  const events = (await app.inject({
    url: `/api/sessions/${sessionId}/events`,
    headers: { authorization: auth() },
  })).json().events as { type: string; payload: Record<string, unknown> }[];
  const review = events.find((row) => row.type === "review");
  assert.ok(review, "ответ ученика не записан в транскрипт");
  assert.equal(review!.payload.claim_id, "clm_old");
  assert.equal(typeof review!.payload.due_at, "string");
  // Лента строит метку по этим полям и больше ни к чему не обращается.
  assert.equal(review!.payload.text, "первое начало");
  assert.equal(typeof review!.payload.interval_days, "number");
  await app.close();
});

test("a row without a readable date is counted in the answer, not quietly dropped", async () => {
  const db = store();
  seed(db);
  // Прямой update обходит триггер рождения: строка остаётся без срока.
  db.prepare("update claim set due_at = null, status = 'question' where id = 'clm_old'").run();
  const app = appWith(db);
  const body = (await queue(app)).json();
  assert.deepEqual(body.reviews.map((row: { id: string }) => row.id), ["clm_fresh"],
    "одна битая строка не оставляет экран очереди пустым");
  assert.equal(body.skipped, 1, "сколько строк очередь не смогла назвать — это факт экрана");
  await app.close();
});

test("a node under an open contradiction is offered whatever its date says", async () => {
  const db = store();
  const sessionId = seed(db);
  recordReview(db, { claimId: "clm_old", rating: 4, now: new Date() });
  recordReview(db, { claimId: "clm_fresh", rating: 4, now: new Date() });
  assert.deepEqual((await queue(appWith(db))).json().reviews, [], "свежеотвеченные узлы не возвращаются сразу");

  openContradiction(db, {
    sessionId,
    claimId: "clm_old",
    againstClaimId: "clm_fresh",
    evidence: "ученик назвал два разных начала отсчёта",
  });
  const offered = (await queue(appWith(db))).json().reviews as { id: string; reason: string; status: string }[];
  assert.deepEqual(offered.map((row) => [row.id, row.reason, row.status]), [["clm_fresh", "questioned", "question"]]);
});

test("a limit that is not a whole number in range is refused by name", async () => {
  const app = appWith(store());
  for (const bad of ["0", "-3", "1.5", "abc", "51", "1e309"]) {
    const response = await queue(app, `?limit=${bad}`);
    assert.equal(response.statusCode, 400, `пропустил limit=${bad}`);
    assert.equal(response.json().code, "bad_limit");
    assert.match(response.json().error, /целое число/);
  }
  assert.equal((await queue(app, "?limit=1")).statusCode, 200);
  assert.equal((await queue(app, "?limit=50")).statusCode, 200);
  await app.close();
});
