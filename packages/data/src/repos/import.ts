// Importing a dump the export produced: the file moves data between machines.
// A row whose id is already here is skipped, never overwritten; a provider
// key never lands, even if the file carries one.
import { schemaVersion, type Db } from "../migrate.ts";

/** Insert order obeys the foreign keys, not the alphabet. */
const TABLES = ["session", "node", "deck", "lesson", "check_item", "card", "edge", "layout", "job", "event", "setting"] as const;

export type ImportTable = { table: string; inserted: number; skipped: number };
export type ImportReport = { report: ImportTable[]; applied: boolean; schema: number };

/** A refusal with a name: the screen shows its own sentence per cause instead
 * of pasting a database message under a heading. */
/** Thrown inside the transaction of a dry run so the same code path writes and
 * unwrites: a preview built by different logic would drift from the real act. */
class DryRunRollback extends Error {}

export class ImportError extends Error {
  readonly code: "import_bad" | "import_schema_newer";
  constructor(message: string, code: "import_bad" | "import_schema_newer") {
    super(message);
    this.code = code;
  }
}

/** Dry run does the same work and writes nothing: the person sees what a file
 * would add before any of it is in the base. */
export function importDump(db: Db, dump: unknown, options: { dryRun?: boolean } = {}): ImportReport {
  const ours = schemaVersion(db);
  if (typeof dump !== "object" || dump === null || Array.isArray(dump)) {
    throw new ImportError("ожидался объект выгрузки", "import_bad");
  }
  const source = dump as Record<string, unknown>;
  // A file from a newer build may name columns this one does not have; those
  // rows would lose fields row by row, in silence.
  const theirs = typeof source.schema === "number" && Number.isFinite(source.schema) ? source.schema : 0;
  if (theirs > ours) {
    throw new ImportError(`файл создан более новой версией приложения (схема ${theirs}, у нас ${ours})`, "import_schema_newer");
  }
  for (const key of Object.keys(source)) {
    if (key === "exported_at" || key === "schema" || key === "app") continue;
    if (!(TABLES as readonly string[]).includes(key)) throw new ImportError(`неизвестная таблица в файле: ${key}`, "import_bad");
    if (!Array.isArray(source[key])) throw new ImportError(`таблица ${key}: ожидался список строк`, "import_bad");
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
        throw new ImportError(`таблица ${table}: строка должна быть объектом`, "import_bad");
      }
      const fields = Object.keys(row);
      if (fields.length === 0) throw new ImportError(`таблица ${table}: пустая строка`, "import_bad");
      for (const field of fields) {
        if (!allowed.includes(field)) throw new ImportError(`таблица ${table}: столбца нет в базе: ${field}`, "import_bad");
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
    if (options.dryRun === true) throw new DryRunRollback();
  });
  try {
    run();
  } catch (error) {
    if (!(error instanceof DryRunRollback)) throw error;
  }
  return { report, applied: options.dryRun !== true, schema: ours };
}
