// Общая фикстура тяжёлой карты: уроки, которые действительно склеиваются в
// сферы, и сервер на своей базе. big-graph.mjs меряет кадры, layout-clock.mjs —
// часы входа; seeding и сервер должны быть одни и те же, иначе пробы меряют
// разные миры.

import { spawn } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { openDb, migrate, freshSession, upsertNode, linkNodes, linkContradiction } from "../../packages/data/src/index.ts";

const MIGRATIONS = new URL("../../packages/data/migrations", import.meta.url).pathname;

/* ── фикстура: уроки, которые действительно склеиваются в сферы ────────── */
export function seedGraph(target, DB) {
  // следы прежнего прогона (сервер убит сигкиллом) — wal/shm переживают файл
  // базы и на свежей базе превращаются в SQLITE_IOERR
  for (const suffix of ["", "-wal", "-shm"]) {
    if (existsSync(DB + suffix)) rmSync(DB + suffix);
  }
  const db = openDb(DB);
  migrate(db, MIGRATIONS, DB);
  let t = Date.parse("2026-01-01T00:00:00Z");
  const clock = () => new Date((t += 1000));

  const words = ["алгоритмы", "структуры", "потоки", "память", "индексы", "кэш"];
  const lessons = 12;
  const perLesson = Math.max(4, Math.round((target - 16) / lessons));
  const ids = [];
  for (let l = 0; l < lessons; l += 1) {
    const lesson = freshSession(db, `Урок ${l}`, clock); // узел ссылается на урок — без урока узла не бывает
    const row = [];
    for (let k = 0; k < perLesson; k += 1) {
      row.push(
        upsertNode(
          db,
          {
            title: `Тема ${l}-${k} — ${words[l % words.length]}`,
            summary: "короткое описание узла для проб большого графа",
            sessionId: lesson.id,
          },
          clock,
        ).id,
      );
    }
    // внутри урока — цепочка «требует»: она и рисует ядро сферы
    for (let k = 1; k < row.length; k += 1) {
      linkNodes(db, { from: row[k], to: row[k - 1], kind: "requires" }, clock);
    }
    ids.push(row);
  }
  // склейка соседних уроков: две и более сильных связи — одна территория;
  // на каждом четвёртом граница группы, чтобы сфер было несколько
  for (let l = 1; l < lessons; l += 1) {
    if (l % 4 === 0) continue;
    const a = ids[l - 1];
    const b = ids[l];
    linkNodes(db, { from: a[1], to: b[0], kind: "requires" }, clock);
    linkNodes(db, { from: a[2] ?? a[0], to: b[1], kind: "supports" }, clock);
  }
  const lonely = [];
  for (let k = 0; k < 10; k += 1) lonely.push(upsertNode(db, { title: `Одинокий узел ${k}` }, clock).id);
  for (let k = 0; k < 6; k += 1) {
    const aim = upsertNode(db, { title: `Цель ${k}`, kind: "aim" }, clock);
    linkNodes(db, { from: aim.id, to: ids[k][0], kind: "requires" }, clock);
  }
  for (let k = 0; k + 1 < lonely.length; k += 2) {
    linkContradiction(db, { from: lonely[k], to: lonely[k + 1], note: "спор фикстуры" }, clock);
  }
  const nodes = db.prepare("select count(*) as n from node").get().n;
  const edges = db.prepare("select count(*) as n from edge").get().n;
  db.close();
  return { nodes, edges };
}

/* Сервер на своей базе: собранный интерфейс, не vite — мерить надо то, что
   уезжает в пакет. */
export async function serve(DB, PORT, uiDist = "apps/ui/dist") {
  // чужой сервер на порту = прогон меряет не тот код: год назад оставленное
  // окном пробы приложение отдавало интерфейс со старым кодом, и человек
  // открывал не сборку, а «сервер не принял ключ доступа»
  const taken = await fetch(`http://127.0.0.1:${PORT}/health`).then(() => true).catch(() => false);
  if (taken) {
    console.log(`FAIL  на :${PORT} уже кто-то отвечает — снимите его: ss -lptnH "sport = :${PORT}"`);
    process.exit(1);
  }
  const server = spawn("node", ["--experimental-strip-types", "packages/server/src/dev.ts"], {
    env: { ...process.env, LTH_DB: DB, LTH_PORT: String(PORT), LTH_UI_DIST: uiDist },
    stdio: ["ignore", "ignore", "ignore"],
    detached: true, // своя группа: нас снимают вместе с сервером, а не наоборот
  });
  const stop = () => {
    try {
      process.kill(-server.pid, "SIGKILL");
    } catch {
      /* группа уже снята */
    }
  };
  process.on("exit", stop);
  process.on("SIGINT", () => {
    stop();
    process.exit(130);
  });
  for (let i = 0; i < 150; i += 1) {
    try {
      if ((await fetch(`http://127.0.0.1:${PORT}/health`)).ok) return { stop };
    } catch {
      /* окно ещё поднимает сервер */
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  console.log("FAIL  сервер не поднялся за 60 с");
  stop();
  process.exit(1);
}
