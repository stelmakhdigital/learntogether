// Importing a dump the export produced: the file moves data between machines.
// A row whose id is already here is skipped, never overwritten; a provider
// key never lands, even if the file carries one.
import type { Db } from "../migrate.ts";

/** Insert order obeys the foreign keys, not the alphabet. */
const TABLES = ["session", "node", "deck", "lesson", "check_item", "card", "edge", "layout", "job", "event", "setting"] as const;

export type ImportTable = { table: string; inserted: number; skipped: number };

export function importDump(db: Db, dump: unknown): ImportTable[] {
  if (typeof dump !== "object" || dump === null || Array.isArray(dump)) {
    throw new Error("ожидался объект выгрузки");
  }
  const source = dump as Record<string, unknown>;
  for (const key of Object.keys(source)) {
    if (key === "exported_at") continue;
    if (!(TABLES as readonly string[]).includes(key)) throw new Error(`неизвестная таблица в файле: ${key}`);
    if (!Array.isArray(source[key])) throw new Error(`таблица ${key}: ожидался список строк`);
  }

  const columns = new Map<string, string[]>();
  for (const table of TABLES) {
    const info = db.prepare(`pragma table_info(${table})`).all() as { name: string }[];
    columns.set(table, info.map((c) => c.name));
  }

  // Validate every row before the first write: one bad field and nothing lands.
  for (const table of TABLES) {
    const rows = source[table];
    if (rows === undefined) continue;
    const allowed = columns.get(table)!;
    for (const row of rows as unknown[]) {
      if (typeof row !== "object" || row === null || Array.isArray(row)) {
        throw new Error(`таблица ${table}: строка должна быть объектом`);
      }
      const fields = Object.keys(row);
      if (fields.length === 0) throw new Error(`таблица ${table}: пустая строка`);
      for (const field of fields) {
        if (!allowed.includes(field)) throw new Error(`таблица ${table}: столбца нет в базе: ${field}`);
      }
    }
  }

  const report: ImportTable[] = [];
  const run = db.transaction(() => {
    for (const table of TABLES) {
      const rows = source[table];
      if (rows === undefined) continue;
      const allowed = columns.get(table)!;
      let inserted = 0;
      let skipped = 0;
      for (const raw of rows as Record<string, unknown>[]) {
        // Provider secrets never come back from a file: the single provider row
        // and every per-preset key row are skipped by name.
        if (table === "setting" && (raw["key"] === "provider" || String(raw["key"]).startsWith("provider.key."))) continue;
        const cols = Object.keys(raw).filter((f) => allowed.includes(f));
        const result = db
          .prepare(`insert or ignore into ${table} (${cols.join(", ")}) values (${cols.map(() => "?").join(", ")})`)
          .run(...cols.map((c) => raw[c] ?? null));
        if (result.changes === 0) skipped += 1;
        else inserted += 1;
      }
      report.push({ table, inserted, skipped });
    }
  });
  run();
  return report;
}
