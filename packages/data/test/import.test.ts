import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { backupCopy, freshSession, getSetting, ImportError, importDump, migrate, openDb, schemaVersion } from "../src/index.ts";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));
const db = () => {
  const handle = openDb(":memory:");
  migrate(handle, MIGRATIONS, ":memory:");
  return handle;
};
const rows = (handle: ReturnType<typeof openDb>, table: string): number =>
  (handle.prepare(`select count(*) as n from ${table}`).get() as { n: number }).n;

/** A dump of the shape the export produces, with the fields a screen carries. */
const dumpOf = (sessions: { id: string; title: string }[], schema?: number): Record<string, unknown> => ({
  app: "learntogether",
  ...(schema === undefined ? {} : { schema }),
  exported_at: "2026-12-06T00:00:00Z",
  session: sessions.map((session, index) => ({ id: session.id, title: session.title, created_at: `2026-01-0${index + 1}T00:00:00Z` })),
});

test("the schema stamp is the last migration applied", () => {
  const handle = db();
  assert.ok(schemaVersion(handle) >= 18, "миграций применено достаточно, чтобы номер имел смысл");
});

test("a dry run counts what would land and writes nothing", () => {
  const handle = db();
  const before = rows(handle, "session");
  const preview = importDump(handle, dumpOf([{ id: "ses_a", title: "энтропия" }, { id: "ses_b", title: "изопроцессы" }]), { dryRun: true });
  assert.deepEqual(
    preview.report.map((row) => [row.table, row.inserted]).filter(([, n]) => Number(n) > 0),
    [["session", 2]],
  );
  assert.equal(preview.applied, false);
  assert.equal(rows(handle, "session"), before, "сухой прогон не оставил ни строки");

  const applied = importDump(handle, dumpOf([{ id: "ses_a", title: "энтропия" }, { id: "ses_b", title: "изопроцессы" }]));
  assert.equal(applied.applied, true);
  assert.equal(rows(handle, "session"), before + 2, "тот же файл применяет ровно то, что обещал");
});

test("a file from a newer build is refused before the first row", () => {
  const handle = db();
  const ours = schemaVersion(handle);
  let code = "";
  try {
    importDump(handle, dumpOf([{ id: "ses_a", title: "энтропия" }], ours + 1));
  } catch (error) {
    code = error instanceof ImportError ? error.code : "не тот класс ошибки";
  }
  assert.equal(code, "import_schema_newer");
  assert.equal(rows(handle, "session"), 0, "отказ ничего не пишет");

  // Ровно наша схема принимается: отказывать собственному файлу — значит
  // сделать обновление приложения причиной потери копии.
  assert.equal(importDump(handle, dumpOf([{ id: "ses_a", title: "энтропия" }], ours)).applied, true);
});

test("a file never brings a key back, and never hides a bad column", () => {
  const handle = db();
  const report = importDump(handle, {
    session: [{ id: "ses_a", title: "энтропия", created_at: "2026-01-01T00:00:00Z" }],
    setting: [
      { key: "provider", value: '{"base":"http://x","model":"m","apiKey":"[скрыто:apikey]"}', updated_at: "2026-01-01T00:00:00Z" },
      { key: "provider.key.prv_aaaaaa", value: "[скрыто:apikey]", updated_at: "2026-01-01T00:00:00Z" },
      { key: "theme", value: "paper", updated_at: "2026-01-01T00:00:00Z" },
    ],
  });
  assert.equal(rows(handle, "setting"), 1, "ключ не приезжает из файла");
  assert.ok(report.report.some((row) => row.table === "setting" && row.inserted === 1));
  assert.equal(getSetting(handle, "provider.key.prv_aaaaaa"), null, "строка с ключом не прошла");

  let message = "";
  try {
    importDump(handle, { session: [{ id: "ses_z", title: "нет такой колонки", nope: 1 }] });
  } catch (error) {
    message = error instanceof Error ? error.message : "";
  }
  assert.match(message, /столбца нет в базе/);
  assert.equal(rows(handle, "session"), 1, "строка с лишним полем не дописана к половине файла");
});

test("an already living id is skipped, never rewritten", () => {
  const handle = db();
  const kept = freshSession(handle, "названный вручную");
  const report = importDump(handle, dumpOf([{ id: kept.id, title: "приехало из файла" }]));
  const row = handle.prepare("select title from session where id = ?").get(kept.id) as { title: string };
  assert.equal(row.title, "названный вручную", "файл не переписывает то, что уже есть");
  assert.ok(report.report.some((table) => table.table === "session" && table.skipped === 1));
});

test("a file-backed base is copied before an import writes into it", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lth-backup-"));
  const file = path.join(dir, "app.db");
  const handle = openDb(file);
  migrate(handle, MIGRATIONS, file);
  // Копия живёт рядом с базой и называется действием, которое её потребовало.
  const copy = backupCopy(file, "before-import", () => new Date("2026-05-05T05:05:05Z"));
  assert.equal(copy, path.join(dir, "app.db-backups", "2026-05-05T05-05-05-before-import.db"));
  assert.ok(fs.existsSync(copy ?? ""));
  assert.equal(backupCopy(":memory:", "before-import"), null, "в памяти копировать нечего");
  // окно закрыто до удаления: на Windows занятый файл не отдаётся, и тест
  // падал на уборке, а не на проверке
  handle.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
