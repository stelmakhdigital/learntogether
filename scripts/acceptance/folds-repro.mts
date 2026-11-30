// Закреплённый repro (шаг B2): свёрнутая длинная реплика учителя показывала литеральные
// ** в предпросмотре. Данные — живая строка из прогона приёмки (stop-event.png, run-b на
// 364f52d), длина добита до порога сворачивания LONG_SPEECH=1200 тем же текстом.
// Скрипт ПАДАЕТ с ненулевым выходом, если симптом вернулся: свёртка есть, развёрнута,
// литеральных звёздочек в предпросмотре нет. Быстрый юнит — apps/ui/test/feed.test.ts.
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import { migrate, openDb } from "../../packages/data/src/index.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// Данные БЬЮТ по-настоящему: ** незакрыт и сидит в первых 160 знаках
// предпросмотра — парсер оставляет его символами автора, и без stripEmphasis
// свёрнутая реплика печатает литеральные звёздочки. На базе 994166a скрипт
// обязан падать; правка B2 (stripEmphasis до среза) обязана выпускать PASS.
const SPEECH =
  "Ты впервые за урок задал вопрос, а не повторил фразу. Это сдвиг, и я на него отвечаю. **Кипятильник " +
  "Тэны нагревают воду, вода остывает — и её тепло уходит в комнату, но никогда не собирается назад само. ".repeat(14);

const dbFile = path.join(mkdtempSync(path.join(tmpdir(), "lth-folds-")), "x.db");
const db = openDb(dbFile);
migrate(db, { dir: path.join(root, "packages/data/migrations"), file: dbFile });
const sessionId = "ses_fold_repro";
db.prepare("insert into session (id,title,phase,created_at) values (?,?,?,?)").run(sessionId, "Repro сворачивания", "teaching", new Date().toISOString());
db.prepare("insert into event (id,session_id,seq,type,actor,payload,created_at) values (?,?,?,?,?,?,?)").run(
  randomUUID(), sessionId, 1, "teacher_text", "teacher", JSON.stringify({ text: SPEECH }), new Date().toISOString(),
);
db.close();

function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const p = net.createServer();
    p.on("error", rej);
    p.listen(0, "127.0.0.1", () => {
      const a = p.address();
      const port = typeof a === "object" && a ? a.port : 0;
      p.close(() => res(port));
    });
  });
}
const port = await freePort();
const token = randomUUID();
const server = spawn(process.execPath, ["packages/server/src/main.ts"], {
  cwd: root,
  env: { ...process.env, LTH_PORT: String(port), LTH_DB: dbFile, LTH_TOKEN: token },
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
const url = await new Promise<string>((res, rej) => {
  server.stdout?.setEncoding("utf8");
  server.stderr?.setEncoding("utf8");
  const on = (c: string) => {
    log += c;
    const m = /LTH_READY url=(\S+)/.exec(log);
    if (m?.[1]) res(m[1]);
  };
  server.stdout?.on("data", on);
  server.stderr?.on("data", on);
  setTimeout(() => rej(new Error("no ready: " + log)), 20000);
});

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
await page.goto(url, { waitUntil: "load" });
await page.getByText("Repro сворачивания", { exact: true }).first().click();
await page.getByText("Кипятильник", { exact: false }).first().waitFor({ timeout: 10_000 });
const found = await page.evaluate(() => {
  const sum = [...document.querySelectorAll("summary")].find((s) => s.textContent?.includes("Кипятильник"));
  return {
    collapsedIsSummary: sum !== undefined,
    previewText: (sum?.textContent ?? "").slice(0, 220),
    hasLiteralStars: (sum?.textContent ?? "").includes("**"),
    detailsExpanded: sum ? (sum.parentElement as HTMLDetailsElement).open : null,
  };
});
await page.screenshot({ path: "/tmp/lth-folds-repro.png", fullPage: false });
console.log(JSON.stringify({ speechLength: SPEECH.length, foldThreshold: 1200, ...found, shot: "/tmp/lth-folds-repro.png" }, null, 2));
await browser.close();
server.kill("SIGTERM");

// Прежний вывод — данные без правки; теперь это закреплённый тест: симптом — падение.
const failures: string[] = [];
if (!found.collapsedIsSummary) failures.push("длинная реплика не свёрнута в <details><summary>");
if (found.detailsExpanded !== false) failures.push(`свёрнутая реплика открыта: open=${String(found.detailsExpanded)}`);
if (found.hasLiteralStars) failures.push(`литеральные ** в предпросмотре: «${found.previewText.slice(0, 120)}»`);
if (failures.length > 0) {
  console.error("FAIL folds: " + failures.join("; "));
  process.exitCode = 1;
} else {
  console.log("PASS folds: свёртка есть, предпросмотр — только слова");
}
