// Клавиатура ответа: список вариантов — radiogroup, Tab проходит по нему один
// раз, стрелки двигают выбор (и он остаётся видимым), отправка остаётся явным
// действием. Плюс обход фокуса по экрану урока: ни одного tabindex > 0, порядок
// — порядок ленты, фокус не теряется.
//   node ui-test/2026-12-10b/focus-keyboard.mjs
import { existsSync, rmSync } from "node:fs";
import { chromium } from "playwright";
import { openDb, migrate, freshSession, ensureLesson, appendEvent } from "../../packages/data/src/index.ts";
import { serve } from "./fixture.mjs";

const DB = ".tmp/focus-keyboard.db";
const PORT = 8814;
const MIGRATIONS = new URL("../../packages/data/migrations", import.meta.url).pathname;

for (const suffix of ["", "-wal", "-shm"]) if (existsSync(DB + suffix)) rmSync(DB + suffix);
const db = openDb(DB);
migrate(db, MIGRATIONS, DB);
const lesson = freshSession(db, "Клавиатура ответа");
ensureLesson(db, lesson.id);
appendEvent(db, { sessionId: lesson.id, type: "say", actor: "teacher", payload: { text: "Сначала предскажи, что напечатается." } });
appendEvent(db, {
  sessionId: lesson.id,
  type: "check",
  actor: "teacher",
  payload: { check_id: "chk_kb", prompt: "Что напечатает эта программа?", options: ["0", "1", "2", "ничего"], purpose: "predict", plan_node: "vv-once" },
});
db.close();

const { stop } = await serve(DB, PORT);
const t = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto(`http://127.0.0.1:${PORT}/#`, { waitUntil: "commit" });
await t(2200);
await p.locator("[class*=queue]").getByText("Клавиатура ответа", { exact: false }).first().click();
await t(1800);

const read = () =>
  p.evaluate(() => {
    const group = document.querySelector(".answer-dock [role=radiogroup], .check [role=radiogroup]");
    const radios = group === null ? [] : [...group.querySelectorAll('[role="radio"]')];
    return {
      групп: document.querySelectorAll("[role=radiogroup]").length,
      вариантов: radios.length,
      отмечено: radios.filter((el) => el.getAttribute("aria-checked") === "true").length,
      tabнулевых: radios.filter((el) => el.tabIndex === 0).length,
      выбранный: radios.findIndex((el) => el.getAttribute("aria-checked") === "true"),
      фокус_внутри: radios.includes(document.activeElement),
      фокус_это: document.activeElement?.getAttribute("role") ?? document.activeElement?.className?.toString().slice(0, 18) ?? "",
    };
  });

const before = await read();
// вход в группу с клавиатуры: Tab до первого radio
await p.evaluate(() => document.querySelector('[role="radiogroup"] [role="radio"]')?.focus());
await t(120);
const first = await read();
await p.keyboard.press("ArrowDown");
await t(150);
const down = await read();
await p.keyboard.press("ArrowDown");
await t(150);
const down2 = await read();
await p.keyboard.press("ArrowRight");
await t(150);
const right = await read();
await p.keyboard.press("ArrowUp");
await t(150);
const up = await read();
await p.keyboard.press("End");
await t(150);
const end = await read();
await p.keyboard.press("Home");
await t(150);
const home = await read();
await p.keyboard.press("ArrowLeft");
await t(150);
const wrap = await read();
await p.keyboard.press("Space");
await t(150);
const space = await read();

// отправка остаётся явной: после стрелок вердикта в базе нет
const after = openDb(DB);
const verdictless =
  after.prepare("select count(*) as n from event where type = 'verdict'").get().n > 0;
after.close();

// обход фокуса по всему экрану: Tab собирает остановки
const stops = [];
await p.evaluate(() => document.activeElement === null ? null : document.activeElement.blur());
for (let i = 0; i < 26; i += 1) {
  await p.keyboard.press("Tab");
  await t(60);
  stops.push(
    await p.evaluate(() => {
      const el = document.activeElement;
      if (el === null || el === document.body) return "(мимо)";
      const name = (el.getAttribute("aria-label") ?? el.textContent ?? el.tagName).trim().replace(/\s+/g, " ").slice(0, 26);
      return `${el.tagName.toLowerCase()}${el.getAttribute("role") ? ":" + el.getAttribute("role") : ""} «${name}»`;
    }),
  );
}
const hazards = await p.evaluate(() => ({
  положительных: [...document.querySelectorAll('[tabindex]')].filter((el) => Number(el.getAttribute("tabindex")) > 0).length,
  ловушек: [...document.querySelectorAll("*")].filter((el) => el.getAttribute("aria-hidden") === "true" && el.tabIndex >= 0).length,
}));
await p.screenshot({ path: ".tmp/focus-keyboard.png" });
await b.close();
stop();

console.log(JSON.stringify({ до: before, первый: first, вниз: down, вправо: right, вверх: up, конец: end, домой: home, круг: wrap, пробел: space, вердикт_после_стрелок: verdictless, hazards, stops }, null, 1));

const fail = [];
if (before.групп !== 1) fail.push(`radiogroup: ${before.групп}, ждали 1`);
if (before.вариантов !== 4) fail.push(`вариантов в группе ${before.вариантов}, ждали 4`);
if (before.отмечено !== 0) fail.push("выбор отмечен до того, как ученик выбрал");
if (first.tabнулевых !== 1) fail.push(`остановок Tab в списке ${first.tabнулевых}, ждали одну`);
if (!first.фокус_внутри) fail.push("фокус не внутри списка");
if (down.выбранный !== 1 || !down.фокус_внутри) fail.push(`ArrowDown: выбор ${down.выбранный}, фокус ${down.фокус_это}`);
if (down2.выбранный !== 2) fail.push(`второй ArrowDown: выбор ${down2.выбранный}, ждали 2`);
if (right.выбранный !== 3) fail.push(`ArrowRight: выбор ${right.выбранный}, ждали 3`);
if (up.выбранный !== 2) fail.push(`ArrowUp: выбор ${up.выбранный}, ждали 2`);
if (end.выбранный !== 3 || home.выбранный !== 0) fail.push(`End/Home: ${end.выбранный} и ${home.выбранный}, ждали 3 и 0`);
if (wrap.выбранный !== 3) fail.push(`с первого вверх должны уйти на последний, получили ${wrap.выбранный}`);
if (space.выбранный !== 3 || !space.фокус_внутри) fail.push("пробел не оставил выбор на焦点е элементе");
if (verdictless === true) fail.push("стрелки отправили ответ — отправка перестала быть явным действием");
if (hazards.положительных > 0) fail.push(`tabindex > 0: ${hazards.положительных} элементов ломают порядок обхода`);
if (hazards.ловушек > 0) fail.push(`фокус внутри aria-hidden: ${hazards.ловушек}`);
/* Обход обязан вернуться: один выход за конец документа — это конец
   документа, а не ловушка; два подряд — уже потерянный фокус. */
const lost = stops.reduce((acc, name, i) => acc + (name === "(мимо)" && stops[i - 1] === "(мимо)" ? 1 : 0), 0);
if (lost > 0) fail.push("Tab теряет фокус: две остановки в никуда подряд");
if (stops.filter((name) => name !== "(мимо)").length < 10) fail.push(`остановок обхода мало: ${stops.length}`);
if (fail.length > 0) {
  console.log("FAIL\n " + fail.join("\n "));
  process.exit(1);
}
console.log(`OK   клавиатура: один Tab на список, стрелки выбирают (круг замкнут), отправка явная, обход без обрывов (${stops.length} остановок)`);
