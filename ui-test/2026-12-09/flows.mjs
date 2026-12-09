// Сквозные взаимодействия: не «кнопка кликабельна», а «дело дошло до результата».
// Проверка отвечает вердиктом, цепочка собирается в практику, повторения живут,
// язык переключается и остаётся после перезагрузки.
import { chromium } from "playwright";

// Перед прогоном карточкеReturning нужно вернуть срок и дать серверу её увидеть:
//   node ui-test/2026-12-09/reseed.mjs && <рестарт сервера> && node ui-test/2026-12-09/flows.mjs
// (внешняя запись в тот же файл живёт по законам WAL: сервер читает снапшот на момент
// своего запуска — сидинг без рестарта серверу не виден).

const BASE = process.argv[2] ?? "http://127.0.0.1:4200";
const problems = [];
const check = (name, ok) => {
  console.log((ok ? "ok   " : "FAIL ") + name);
  if (!ok) problems.push(name);
};
const appears = (page, selector, ms = 8000) =>
  page
    .waitForFunction((sel) => document.querySelectorAll(sel).length > 0, selector, { timeout: ms })
    .then(() => true)
    .catch(() => false);

const b = await chromium.launch();
const page = await b.newPage({ viewport: { width: 1440, height: 900 } });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));

// 1. урок: выбор варианта и отправка ставят вердикт
await page.goto(`${BASE}/#ses_fkgvg4sdnsxz2sgl27he0x4k`, { waitUntil: "networkidle" });
await appears(page, ".check");
// карточка переживает перезагрузку оценённой: повторный прогон ищет вердикт сразу
const submit = page.locator(".check .thinking-actions .btn-primary");
if ((await submit.count()) > 0) {
  await page.locator(".check .options > *").first().click();
  await submit.first().click();
}
const graded = await appears(page, ".check .option-right, .check .verdict", 12000);
check("ответ на проверку принят, вердикт выставлен", graded);
if (!graded) await page.screenshot({ path: "/tmp/flows-fail-check.png" });

// 2. практика: вердикт из ленты
await page.goto(`${BASE}/#ses_scjn3a2e3d9sch5sgaak1vg3`, { waitUntil: "networkidle" });
const practiceSubmit = page.locator(".check .thinking-actions .btn-primary");
if ((await practiceSubmit.count()) > 0) {
  await page.locator(".check .options > *").first().click();
  await practiceSubmit.first().click();
}
check("практика показывает вердикт", await appears(page, ".check .option-right, .check .verdict", 12000));

// 3. цепочки: отметить звенья и отправить их в практику
await page.goto(`${BASE}/#chains`, { waitUntil: "networkidle" });
check("цепочки отрисованы", await appears(page, ".chains-row", 6000));
const boxes = await page.locator(".chains-row input[type=checkbox]").all();
for (const box of boxes.slice(0, 2)) await box.click();
const send = page.locator(".chains-actions .btn-primary");
check("отмеченные цепочки просят практику", (await send.count()) === 1);
if ((await send.count()) === 1) {
  await send.click();
  await page.waitForTimeout(1500);
  check("практика по цепочкам открыта", (await page.evaluate(() => location.hash)).includes("ses_"));
}

// 4. повторения: карточка отвечает на оценку
await page.goto(`${BASE}/#reviews`, { waitUntil: "networkidle" });
check("повторения открыли карточку по сроку", await appears(page, ".review-card", 6000));
await page.locator(".review-card textarea").fill("антиградиент ведёт к локальному минимуму потерь");
await page.locator(".review-card .check-actions .btn-primary").click();
check("оценщик поставил вердикт карточке", await appears(page, ".review-card .verdict", 15000));
await page.locator(".review-card .check-actions .btn-primary").click();
await page.waitForTimeout(1200);
check("после вердикта очередь опустела честно", await appears(page, ".reviews .state", 6000));

// 5. язык: переключается и живёт после перезагрузки
await page.goto(`${BASE}/#settings`, { waitUntil: "networkidle" });
const langSel = page.locator("select[aria-label]").first();
await langSel.selectOption("en");
await page.waitForTimeout(600);
const lang1 = await page.evaluate(() => document.documentElement.lang);
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(800);
const lang2 = await page.evaluate(() => document.documentElement.lang);
check("язык переключается и сохраняется", lang1 === "en" && lang2 === "en");
await page.locator("select[aria-label]").first().selectOption("ru");
await page.waitForTimeout(400);

// 6. урок продолжает объяснять по просьбе (мок-учитель)
await page.goto(`${BASE}/#ses_fkgvg4sdnsxz2sgl27he0x4k`, { waitUntil: "networkidle" });
await appears(page, ".lesson-composer textarea, .composer textarea, textarea");
const composer = page.locator(".sheet textarea").last();
const before = await page.evaluate(() => document.querySelectorAll(".feed > *, .lesson-main > *").length);
await composer.fill("объясни ещё проще");
await page.keyboard.press("Enter");
await page.waitForTimeout(4000);
const after = await page.evaluate(() => document.querySelectorAll(".feed > *, .lesson-main > *").length);
check("урок дописал ответ в ленту", after > before);

// 7. Esc закрывает лист
await page.keyboard.press("Escape");
await page.waitForTimeout(500);
check("Esc закрывает лист", await page.evaluate(() => !document.querySelector(".sheet")));

check("нет ошибок страницы", pageErrors.length === 0);
if (pageErrors.length > 0) console.log(pageErrors.slice(0, 3).join("\n"));

await b.close();
console.log(problems.length === 0 ? "ПОТОКИ ЧИСТЫ" : "поломки:\n" + problems.join("\n"));
process.exit(problems.length === 0 ? 0 : 1);
