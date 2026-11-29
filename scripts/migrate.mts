// One command for the two things that must never be improvised: applying the
// schema and taking a copy of the data.
//
//   pnpm migrate                    apply pending migrations to LTH_DB
//   pnpm migrate --dump ФАЙЛ       copy the database to ФАЙЛ and say where
import { copyDb, layoutGraph, migrate, openDb } from "../packages/data/src/index.ts";

const dbPath = process.env.LTH_DB ?? new URL("../data/app.db", import.meta.url).pathname;
const migrations = new URL("../packages/data/migrations", import.meta.url).pathname;
const dump = process.argv[2] === "--dump" ? process.argv[3] : undefined;

const db = openDb(dbPath);

if (dump) {
  console.log(`копия базы: ${copyDb(db, dump)}`);
} else {
  const report = migrate(db, { dir: migrations, file: dbPath });
  if (report.applied.length === 0) {
    console.log(`схема уже актуальна (${dbPath})`);
  } else {
    console.log(`применено: ${report.applied.join(", ")}`);
    if (report.backups.length > 0) console.log(`копия перед изменением: ${report.backups.join(", ")}`);
  }
  // Nodes born before the layout are invisible to the window without coordinates.
  // layoutGraph is idempotent (repeat = placed 0), so this is safe on every run.
  const laid = layoutGraph(db);
  if (laid.placed > 0) console.log(`раскладка: расставлено ${laid.placed}, занятого сохранено ${laid.kept}`);
}

db.close();
