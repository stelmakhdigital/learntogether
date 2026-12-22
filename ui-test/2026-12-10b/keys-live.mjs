// Живой прогон с клавиатуры: настоящая модель, настоящие нажатия.
// Скриптовый транспорт (path-e2e) покрывает сервер, но не ручной ввод —
// этот прогон закрывает «не проверено» из DESIGN.md: j/k по ленте,
// Ctrl/Cmd+K палитра, Esc из поля с черновиком, Enter/Shift+Enter в ответе
// повторения, `?`, `n`, стрелки шторки.
// Запуск: отдельный сервер на своём файле базы, чтобы демо-данные не трогать:
//   LTH_DB=.tmp/keys-live.db LTH_PORT=8899 LTH_UI_DIST=apps/ui/dist \
//     node --experimental-strip-types packages/server/src/dev.ts &
//   BASE=http://127.0.0.1:8899 node ui-test/2026-12-10b/keys-live.mjs
import { chromium } from "playwright";

const B = process.env.BASE ?? "http://127.0.0.1:8899";
const SHOTS = new URL("./shots/", import.meta.url).pathname;
const results = [];
const ok = (name, pass, note = "") => {
  results.push({ name, pass, note });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${note === "" ? "" : "  — " + note}`);
};
const jget = async (u) => (await fetch(B + u)).json();
const post = (u, b) =>
  fetch(B + u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b ?? {}) }).then((r) => r.json());

const b = await chromium.launch();
const report = () => {
  const failed = results.filter((r) => !r.pass);
  console.log(`\nитог: ${results.length - failed.length}/${results.length}`);
  return failed.length;
};
// один упавший шаг не должен съедать отчёт остальных проверок
process.on("uncaughtException", (e) => {
  console.log("СБОЙ ПРОГОНА:", String(e).slice(0, 120));
  ok("прогон дошёл до конца", false, String(e).slice(0, 80));
  process.exit(report() + 1);
});
const page = await b.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(B + "/#", { waitUntil: "networkidle" });
await page.waitForTimeout(1200);

/* ── ? — справка ─────────────────────────────────────────────────────── */
const helpCount = () => page.locator("[role=\"dialog\"][aria-label=\"Клавиатура\"]").count();
const paletteCount = () => page.locator("[role=\"dialog\"][aria-label=\"Командная строка\"]").count();
const before = await helpCount();
await page.keyboard.press("?");
await page.waitForTimeout(400);
const opened = await helpCount();
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
const closed = await helpCount();
ok("? поднимает справку и Esc гасит", opened > before && closed === before, `${before}→${opened}→${closed}`);

/* ── n + ввод с клавиатуры: урок рождается живым ходом ───────────────── */
await page.keyboard.press("n");
await page.waitForTimeout(600);
const deskFocused = await page.evaluate(() => document.activeElement?.className !== undefined
  && Boolean(document.activeElement?.closest(".desk")));
ok("`n` ставит курсор в поле новой темы", deskFocused);
await page.keyboard.type("Почему горутины блокируются на незакрытом канале", { delay: 8 });
await page.keyboard.press("Control+Enter");
await page.waitForTimeout(1500);
const lessonHash = await page.evaluate(() => location.hash);
ok("Enter в поле темы открывает урок", /ses_/.test(lessonHash), lessonHash);

const sessionId = (lessonHash.match(/ses_[\w-]+/) ?? [""])[0];
// палитра водит по экранам и может увести с урока; шаги про шторки требуют его
const backToLesson = async () => {
  if (/ses_/.test(await page.evaluate(() => location.hash))) return;
  await page.evaluate((id) => { location.hash = id; }, sessionId);
  await page.waitForFunction(() => document.querySelector(".sheet textarea") !== null, null, { timeout: 20000 });
  await page.waitForTimeout(800);
};
// экран урока стартует с подписи «урок начнётся с ваших вопросов» — ход
// учителя поднимается кнопкой «Начать урок», не самим открытием
await page.getByRole("button", { name: "Начать урок" }).first().click();
const feedCount = () => page.locator(".feed > li").count();
// живая модель: ждём первую реплику учителя
let first = 0;
for (let i = 0; i < 60; i += 1) {
  first = await feedCount();
  if (first >= 1) break;
  await page.waitForTimeout(2000);
}
ok("живой учитель сказал первую реплику", first >= 1, `сообщений: ${first}`);

/* ── ответ ученика: печать в композер урока и Ctrl+Enter ─────────────── */
const composer = page.locator('textarea[aria-label="Спроси, ответь или поведи урок…"], textarea[aria-label="Спроси или поведи урок…"]').first();
await composer.click();
await page.keyboard.type("Объясни на пальцах, что именно держит горутину и как это чинят", { delay: 5 });
await page.keyboard.press("Enter");
let grown = first;
for (let i = 0; i < 45; i += 1) {
  await page.waitForTimeout(2000);
  grown = await feedCount();
  if (grown > first) break;
}
ok("ответ ученика поднимает новый ход учителя", grown > first, `${first}→${grown}`);

/* ── j / k по сообщениям ленты ────────────────────────────────────── */
// лента урока крутится в .lesson-main; проверяем, что шаг реально переносит
// ленту от сообщения к сообщению, а не прыгает в конец
const tops = () => page.evaluate(() => [...document.querySelectorAll(".feed > li")].map((el) => Math.round(el.getBoundingClientRect().top)));
// «у строки» стоит то сообщение, чей верх ближе всего к верхней кромке ленты
const aligned = () => page.evaluate(() => {
  const scroller = document.querySelector(".lesson-main") ?? document.querySelector(".sheet-body");
  const line = scroller.getBoundingClientRect().top;
  const lis = [...document.querySelectorAll(".feed > li")];
  return lis.reduce((best, el, i) => {
    const d = Math.abs(el.getBoundingClientRect().top - line);
    return d < best.d ? { i, d } : best;
  }, { i: -1, d: Infinity }).i;
});
await page.evaluate(() => { const el = document.querySelector(".lesson-main"); el?.scrollTo(0, 0); });
await page.locator(".lesson-topic").first().click(); // курсор вне поля ввода: j/k работают только так
// Первый j на самом верху никуда не ведёт: первое сообщение уже у кромки,
// контейнеру некуда крутиться — это не шаг назад, это потолок сверху.
const walk = [await aligned()];
for (const key of ["j", "j", "j"]) {
  await page.keyboard.press(key);
  await page.waitForTimeout(600);
  walk.push(await aligned());
}
const monotonic = walk.every((v, i) => i === 0 || v >= (walk[i - 1] ?? v));
ok("j идёт по сообщениям сверху вниз", monotonic && walk[walk.length - 1] >= 2, `у строки: ${walk.join("→")} из ${(await tops()).length}`);
await page.keyboard.press("k");
await page.waitForTimeout(600);
const back = await aligned();
ok("k возвращает на предыдущее", back < walk[walk.length - 1] && back >= walk[walk.length - 2], `у строки после k: ${back}`);

/* ── Ctrl+K: палитра, стрелки, Enter ведёт, Esc гасит ────────────────── */
await page.keyboard.press("Control+k");
await page.waitForTimeout(500);
const paletteInput = page.locator(".palette input, input[role=\"combobox\"], .palette-command input").first();
const paletteUp = await paletteInput.count();
ok("Ctrl+K открывает палитру", paletteUp === 1);
if (paletteUp === 1) {
  await paletteInput.type("Почему", { delay: 10 });
  await page.waitForTimeout(700);
  // поиск обязана сузить список, а стрелка — двигать выбор по полному списку:
  // на чистой базе по запросу может быть ровно один пункт, и там стрелке
  // некуда идти — это не поломка
  const pickedIndex = () => page.evaluate(() => [...document.querySelectorAll(".palette-item")].findIndex((el) => el.classList.contains("is-picked")));
  const allCount = await page.locator(".palette-item").count();
  await page.locator(".palette input").first().fill("");
  await page.waitForTimeout(400);
  ok("поиск сужает палитру", allCount > 0 && allCount < (await page.locator(".palette-item").count()), `${allCount} из ${(await page.locator(".palette-item").count())}`);
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(300);
  const sel1 = await pickedIndex();
  ok("стрелки двигают выбор в палитре", sel1 === 1, `выбран ${sel1}`);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(900);
  const afterEnter = await page.evaluate(() => ({ hash: location.hash, palette: document.querySelectorAll(".palette").length }));
  ok("Enter в палитре ведёт и гасит её", afterEnter.palette === 0, afterEnter.hash);
  await page.screenshot({ path: SHOTS + "keys-after-palette-1440.png" });
}
await page.keyboard.press("Control+k");
await page.waitForTimeout(400);
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
ok("Esc гасит палитру", (await paletteCount()) === 0);

/* ── Esc: черновик в поле сохраняет шторку ───────────────────────────── */
// шаг выше водил палитру, а её второй пункт — «Граф»: шторка могла закрыться,
// и поле урока в DOM пропадает. Возвращаемся на тот же урок, с которого начали
await backToLesson();
await composer.click();
await page.keyboard.type("черновик", { delay: 5 });
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
const afterEsc1 = await page.evaluate(() => ({ hash: location.hash, active: document.activeElement?.tagName }));
await page.keyboard.press("Escape");
await page.waitForTimeout(600);
const afterEsc2 = await page.evaluate(() => location.hash);
ok("первый Esc из поля с черновиком только снимает фокус", /ses_/.test(afterEsc1.hash) && afterEsc1.active !== "TEXTAREA",
  `hash=${afterEsc1.hash} active=${afterEsc1.active}`);
ok("второй Esc закрывает шторку", !/ses_/.test(afterEsc2), afterEsc2 === "" ? "карта" : afterEsc2);

/* ── стрелки: шаги шторки ─────────────────────────────────────────────── */
await page.keyboard.press("Control+k");
await page.waitForTimeout(400);
const pIn = page.locator(".palette input").first();
if (await pIn.count() === 1) { await pIn.type("урок", { delay: 10 }); await page.waitForTimeout(600); await page.keyboard.press("Enter"); await page.waitForTimeout(1200); }
const sheetClass = () => page.evaluate(() => document.querySelector(".sheet")?.className ?? "нет шторки");
if ((await sheetClass()) === "нет шторки") await backToLesson();
// фокус после палитры возвращается в поле, а стрелка в поле — текст, не шаг шторки
await page.locator(".sheet-head, .lesson-head").first().click();
await page.waitForTimeout(300);
const c0 = await sheetClass();
await page.keyboard.press("ArrowUp");
await page.waitForTimeout(600);
const c1 = await sheetClass();
await page.keyboard.press("ArrowDown");
await page.waitForTimeout(600);
ok("стрелки меняют положение шторки", c0 !== c1, `${c0} → ${c1}`);

/* ── повторения: Enter отправляет, Shift+Enter переносит ─────────────── */
// Карточкy берём настоящим продуктовым путём — импорт словаря. Раньше такая
// карточка («новая», без даты) в очередь не попадала вовсе и проверить ответ
// было не на чем; теперь она ждёт за просроченными.
let dueN = Number((await jget("/v1/reviews/count").catch(() => ({}))).due ?? 0);
if (dueN === 0) {
  await post("/v1/decks/deck_default/cards/import", { text: "Что держит горутину\tЧтение или запись в канал без второй стороны" });
  dueN = Number((await jget("/v1/reviews/count")).due ?? 0);
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
}
if (dueN === 0) {
  ok("импортированная карточка попала в очередь повторений", false, "«к повтору» всё ещё ноль");
} else {
  ok("импортированная карточка попала в очередь повторений", true, `к повтору: ${dueN}`);
  await page.keyboard.press("Control+k");
  await page.waitForTimeout(400);
  const rIn = page.locator(".palette input").first();
  await rIn.type("повтор", { delay: 10 });
  await page.waitForTimeout(600);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1200);
  const area = page.locator("textarea[aria-label=\"Твой ответ\"], .sheet textarea").first();
  await area.click();
  await page.keyboard.type("Горутину держит чтение из", { delay: 5 });
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type(" незакрытого канала, а чинят её select с default.", { delay: 5 });
  const withBreak = await area.inputValue();
  ok("Shift+Enter в поле ответа — перенос строки", withBreak.includes("\n"), JSON.stringify(withBreak.slice(-30)));
  const queueBefore = (await jget("/v1/reviews/queue")).cards.length;
  await page.keyboard.press("Enter");
  let queueAfter = queueBefore;
  for (let i = 0; i < 40 && queueAfter >= queueBefore; i += 1) {
    await page.waitForTimeout(1500);
    queueAfter = (await jget("/v1/reviews/queue").catch(() => ({ cards: [] }))).cards.length;
  }
  ok("Enter отправляет ответ, карточка уходит с проверки", queueAfter < queueBefore, `очередь ${queueBefore}→${queueAfter}`);
  await page.screenshot({ path: SHOTS + "keys-reviews-1440.png" });
}

await page.screenshot({ path: SHOTS + "keys-live-1440.png", fullPage: false });
console.log("урок прогона:", sessionId, "— база остаётся в .tmp, её не коммитят");
ok("страница не роняла скрипт", errors.length === 0, errors.slice(0, 2).join(" | "));
await b.close();

process.exit(report() === 0 ? 0 : 1);
