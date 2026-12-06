import test from "node:test";
import assert from "node:assert/strict";
import type { InjectOptions } from "fastify";
import { freshSession } from "@lth/data";
import { startServer } from "../src/index.ts";

function server() {
  const s = startServer({ dbFile: ":memory:", token: "t" });
  const call = (method: "GET" | "POST", url: string, body?: Record<string, unknown>) => {
    const opts: InjectOptions = { method, url, headers: { authorization: `Bearer ${s.token}` } };
    if (body !== undefined) opts.payload = body;
    return s.app.inject(opts);
  };
  const count = (table: string): number => (s.db.prepare(`select count(*) as n from ${table}`).get() as { n: number }).n;
  return { ...s, call, count };
}

const dumpOf = (schema: number | undefined, id: string): Record<string, unknown> => ({
  app: "learntogether",
  ...(schema === undefined ? {} : { schema }),
  exported_at: "2026-01-01T00:00:00Z",
  session: [{ id, title: "энтропия", created_at: "2026-01-01T00:00:00Z" }],
});

test("the export names the schema it was written against", async () => {
  const s = server();
  const dump = (await s.call("GET", "/v1/export")).json<{ schema: number; app: string; session: unknown[] }>();
  assert.equal(dump.app, "learntogether");
  assert.ok(dump.schema >= 18, "штамп схемы — номер последней миграции");
  assert.ok(Array.isArray(dump.session));
  await s.close();
});

test("?dry=1 answers what would land and leaves the base alone", async () => {
  const s = server();
  const before = s.count("session");
  const preview = (await s.call("POST", "/v1/import?dry=1", dumpOf(undefined, "ses_dry"))).json<{
    applied: boolean;
    report: { table: string; inserted: number }[];
  }>();
  assert.equal(preview.applied, false);
  assert.ok(preview.report.some((row) => row.table === "session" && row.inserted === 1));
  assert.equal(s.count("session"), before, "предпросмотр не написал ни строки");

  const applied = (await s.call("POST", "/v1/import", dumpOf(undefined, "ses_dry"))).json<{ applied: boolean }>();
  assert.equal(applied.applied, true);
  assert.equal(s.count("session"), before + 1, "применение добавляет ровно обещанное");
  await s.close();
});

test("a dump from a newer build is refused with a name the screen can say", async () => {
  const s = server();
  const schema = (await s.call("GET", "/v1/export")).json<{ schema: number }>().schema;
  const refused = await s.call("POST", "/v1/import", dumpOf(schema + 1, "ses_new"));
  assert.equal(refused.statusCode, 400);
  assert.equal(refused.json<{ code: string }>().code, "import_schema_newer");
  assert.equal(s.count("session"), 0);
  await s.close();
});

test("import carries a lesson and its protocol, not only the title", async () => {
  const s = server();
  const own = freshSession(s.db, "свой урок").id;
  s.db
    .prepare("insert into event (id, session_id, seq, type, actor, payload, created_at) values (?,?,?,?,?,?,?)")
    .run("evt_own", own, 1, "say", "learner", JSON.stringify({ text: "своё" }), "2026-01-01T00:00:00Z");

  const body = {
    app: "learntogether",
    exported_at: "2026-01-01T00:00:00Z",
    session: [{ id: "ses_file", title: "чужой урок", created_at: "2026-01-02T00:00:00Z" }],
    event: [
      { id: "evt_own", session_id: own, seq: 1, type: "say", actor: "learner", payload: JSON.stringify({ text: "своё" }), created_at: "2026-01-01T00:00:00Z" },
      { id: "evt_file", session_id: "ses_file", seq: 1, type: "say", actor: "teacher", payload: JSON.stringify({ text: "привет" }), created_at: "2026-01-02T00:00:00Z" },
    ],
  };
  const report = (await s.call("POST", "/v1/import", body)).json<{ report: { table: string; inserted: number; skipped: number }[] }>();
  const byTable = new Map(report.report.map((row) => [row.table, row]));
  assert.equal(byTable.get("session")?.inserted, 1);
  assert.deepEqual([byTable.get("event")?.inserted, byTable.get("event")?.skipped], [1, 1], "чужое вошло, своё не перезаписано");

  const events = (await s.call("GET", "/v1/sessions/ses_file/events")).json<{ events: { type: string }[] }>();
  assert.equal(events.events.length, 1, "протокол приехавшего урока читается");
  await s.close();
});

test("applying a file copies the base first and names where", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lth-import-"));
  const dbFile = path.join(dir, "app.db");
  const s = startServer({ dbFile, token: "t" });
  const call = (url: string) =>
    s.app.inject({ method: "POST", url, headers: { authorization: `Bearer ${s.token}` }, payload: dumpOf(undefined, "ses_backup") });

  // Предпросмотр не трогает базу — значит и копий плодить не должен.
  const dry = (await call("/v1/import?dry=1")).json<{ backup: string | null }>();
  assert.equal(dry.backup, null);

  const applied = (await call("/v1/import")).json<{ applied: boolean; backup: string | null }>();
  assert.equal(applied.applied, true);
  // Обещание «откатиться можно» требует пути, а не слова «копия есть».
  assert.ok(applied.backup !== null);
  assert.ok(fs.existsSync(applied.backup ?? ""), "копия лежит там, где её назвали");
  assert.match(applied.backup ?? "", /before-import\.db$/);

  await s.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
