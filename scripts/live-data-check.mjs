// Живая проверка владения данными: экран «Данные» — единственное место, где
// человек одним файлом может испортить всё, что накопил. Держим три правила:
// предпросмотр считает, не написав ни строки; применение добавляет ровно
// обещанное; тот же файл второй раз честно говорит «нечего добавлять», а не
// делает вид, что работает.
import { existsSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [port = "4200"] = process.argv.slice(2);
const { chromium } = await import("playwright");
const base = `http://127.0.0.1:${port}`;
const file = join(tmpdir(), "lth-import.json");
writeFileSync(
  file,
  JSON.stringify({
    app: "learntogether",
    schema: 18,
    exported_at: "2026-12-01T00:00:00Z",
    session: [
      { id: "ses_livecopy01", title: "Живой импорт: тепловой насос", created_at: "2026-12-01T00:00:00Z" },
      { id: "ses_livecopy02", title: "Живой импорт: цикл Карно", created_at: "2026-12-01T00:00:00Z" },
    ],
    event: [
      {
        id: "evt_livecopy01",
        session_id: "ses_livecopy01",
        seq: 1,
        type: "say",
        actor: "learner",
        payload: JSON.stringify({ text: "а почему не вечный двигатель?" }),
        created_at: "2026-12-01T00:00:00Z",
      },
    ],
  }),
  "utf8",
);

const b = await chromium.launch({ args: ["--no-sandbox"] });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
const p = await ctx.newPage();
const errs = [];
p.on("pageerror", (e) => errs.push(String(e).slice(0, 140)));

await p.goto(base, { waitUntil: "load" });
await p.waitForSelector(".map-home canvas");
const about = await p.evaluate(async () => await fetch("/health").then((r) => r.json()));
console.log("сервер:", JSON.stringify(about), "| версия на экране:", await p.locator(".settings-pane").count());

const backupDirs = readdirSync("data").filter((name) => name.endsWith("-backups"));
const copiesBefore = backupDirs.length > 0 ? readdirSync(join("data", backupDirs[0] ?? "")).length : 0;
console.log("копий базы перед прогоном:", copiesBefore, "в", backupDirs.join(","));

const openData = async () => {
  await p.goto(base, { waitUntil: "load" });
  await p.waitForSelector(".map-home canvas");
  const gear = p.getByRole("button", { name: /Настройки|Settings/ }).first();
  const box = await gear.boundingBox();
  if (box === null || box.x < 0) {
    await p.getByRole("button", { name: /Меню|Menu/ }).first().click();
    await p.waitForTimeout(400);
  }
  await gear.click();
  await p.waitForSelector(".settings-nav");
  await p.getByRole("button", { name: /Данные|Data/ }).first().click();
  await p.waitForTimeout(300);
};
await openData();
await p.screenshot({ path: "concepts/shots/live-data-1440.png" });

const chooser = p.locator(".settings-pane input[type=file]");
const show = async () =>
  p.evaluate(() => ({
    строк: document.querySelectorAll(".import-rows li").length,
    пусто: document.querySelector(".import-preview .state")?.textContent ?? null,
    применить: document.querySelector(".import-preview .btn-primary")?.disabled ?? null,
    заголовок: document.querySelector(".import-preview .section-note")?.textContent ?? null,
    ответ: document.querySelector(".modal-status")?.textContent ?? null,
  }));

// 1. предпросмотр: посчитал и ничего не написал
await chooser.setInputFiles(file);
await p.waitForSelector(".import-preview", { timeout: 8000 });
const preview = await show();
console.log("предпросмотр:", JSON.stringify(preview));
await p.screenshot({ path: "concepts/shots/live-data-preview-1440.png" });

// 2. применяем: добавилось ровно обещанное
await p.getByRole("button", { name: /Применить|Apply/ }).click();
await p.waitForTimeout(800);
const applied = await show();
const arrived = await p.evaluate(async () => {
  const rows = await fetch("/v1/sessions").then((r) => r.json());
  const list = Array.isArray(rows) ? rows : (rows.sessions ?? []);
  return list.filter((row) => String(row.id).startsWith("ses_livecopy")).map((row) => row.title);
});
const protocol = await p.evaluate(async () => {
  const r = await fetch("/v1/sessions/ses_livecopy01/events").then((res) => res.json());
  return Array.isArray(r.events) ? r.events.length : (Array.isArray(r) ? r.length : 0);
});
// копия базы до файла называется путём и лежит на диске
const backupPath = (applied.ответ ?? "").replace(/^.*копия базы до файла: /, "").trim();
console.log("после применения:", JSON.stringify(applied), "| приехало уроков:", arrived.length, "| событий в первом:", protocol);
const backupOnDisk = backupPath !== "" && backupPath !== applied.ответ && existsSync(backupPath);

// 3. тот же файл второй раз: честное «нечего добавлять», кнопка применения зажата
await chooser.setInputFiles(file);
await p.waitForSelector(".import-preview", { timeout: 8000 });
const again = await show();
console.log("второй раз:", JSON.stringify(again));

// 4. файл из более новой схемы называется, а не принимается на веру
const newer = join(tmpdir(), "lth-import-newer.json");
writeFileSync(newer, JSON.stringify({ app: "learntogether", schema: 999, session: [] }), "utf8");
await chooser.setInputFiles(newer);
await p.waitForTimeout(900);
const refused = await show();
console.log("новая схема:", JSON.stringify(refused));

// уборка: живая база не должна помнить про проверку
const cleaned = await p.evaluate(async () => {
  const rows = await fetch("/v1/sessions").then((r) => r.json());
  const list = Array.isArray(rows) ? rows : (rows.sessions ?? []);
  const mine = list.filter((row) => String(row.id).startsWith("ses_livecopy"));
  for (const row of mine) await fetch(`/v1/sessions/${row.id}`, { method: "DELETE", headers: { authorization: `Bearer ${localStorage.getItem("lth.token") ?? ""}` } });
  return mine.length;
});
console.log("убрано уроков:", cleaned);
await p.screenshot({ path: "concepts/shots/live-data-after-1440.png" });

const copiesAfter = backupDirs.length > 0 ? readdirSync(join("data", backupDirs[0] ?? "")).length : 0;
const broken =
  errs.length > 0 ||
  typeof about?.schema !== "number" ||
  preview.строк < 2 ||
  preview.ответ !== null ||
  arrived.length !== 2 ||
  protocol !== 1 ||
  again.пусто === null ||
  again.применить !== true ||
  !/новой версией|newer version/.test(refused.ответ ?? "") ||
  !backupOnDisk ||
  cleaned !== 2 ||
  copiesAfter < copiesBefore;
console.log(broken ? "ПРОВЕРКА НЕ ПРОЙДЕНА" : "пройдено: предпросмотр не пишет, применение точное, повтор назван, чужая схема отклонена");
await b.close();
unlinkSync(file);
unlinkSync(newer);
process.exit(broken ? 1 : 0);
