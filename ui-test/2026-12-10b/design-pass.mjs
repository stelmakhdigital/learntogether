// Проверка правок по дизайн-фидбеку — числами, а не глазами: уверенность в
// процентах и на всю строку, подсказка приглушена и слева от кнопок, у шапки
// листа нет линии, крестик отличается от соседних кнопок, значок композера
// меньше и называет действие, боковое меню шире. `make ui` перед прогоном.
import { chromium } from "playwright";
import { rmSync } from "node:fs";
import { serve } from "./fixture.mjs";
import { openDb, appendEvent, freshSession } from "../../packages/data/src/index.ts";

const PORT = 8901;
const DB = ".tmp/design-pass.db";
for (const suffix of ["", "-wal", "-shm"]) rmSync(DB + suffix, { force: true });

const FAILS = [];
const check = (name, ok, detail) => {
  console.log(`  ${ok ? "OK  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
  if (!ok) FAILS.push(name);
};

const { stop } = await serve(DB, PORT);
const db = openDb(DB);
const clock = () => new Date();
const lesson = freshSession(db, "Меню и проценты", clock);
const say = (type, actor, payload) => appendEvent(db, { sessionId: lesson.id, type, actor, payload });
say("say", "learner", { text: "Хочу разобраться в указателях Go и понять, когда они нужны." });
say("say", "teacher", { text: "Ресивер — обычный аргумент, записанный особым образом." });
say("check", "teacher", { check_id: "chk_open", prompt: "Что напечатается?", options: [], free: true, plan_node: "" });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(`http://127.0.0.1:${PORT}/#`, { waitUntil: "commit" });
await page.waitForTimeout(2500);

const side = await page.evaluate(() => {
  const el = document.querySelector(".sidebar");
  return el === null ? null : Math.round(el.getBoundingClientRect().width);
});
check("боковое меню стало шире", side !== null && side >= 700, `${side} пикс. (было 540)`);

await page.locator("[class*=queue]").getByText("Меню и проценты", { exact: false }).first().click();
await page.waitForTimeout(2000);

const head = await page.evaluate(() => {
  const alphaOf = (c) => {
    if (c === "transparent") return 0;
    const nums = (c.match(/-?[\d.]+/g) ?? []).map(Number);
    if (c.includes("/")) return nums[nums.length - 1] ?? 1;
    return nums.length >= 4 ? nums[3] : 1;
  };
  const h = document.querySelector(".sheet-head");
  const close = document.querySelector(".sheet-close");
  const seg = document.querySelector(".sheet-head .seg button");
  const cs = (el) => getComputedStyle(el);
  return {
    line: cs(h).borderBottomStyle + " " + cs(h).borderBottomWidth,
    closeBorderColor: cs(close).borderTopColor,
    segBorderColor: cs(seg).borderTopColor,
    closeVisible: alphaOf(cs(close).borderTopColor) >= 0.15 && cs(close).borderTopStyle !== "none",
    segVisible: alphaOf(cs(seg).borderTopColor) >= 0.15 && cs(seg).borderTopStyle !== "none",
  };
});
check("у шапки листа нет линии снизу", head.line.startsWith("none") || head.line.endsWith("0px"), head.line);
check(
  "крестик отделён от соседних кнопок",
  head.closeVisible && !head.segVisible,
  `рамка крестика ${head.closeBorderColor}, у соседа ${head.segBorderColor}`,
);

const conf = await page.evaluate(() => {
  const row = document.querySelector(".thinking-row");
  const box = (el) => el.getBoundingClientRect();
  const mini = row.querySelector(".confidence-mini");
  const range = mini.querySelector("input[type=range]");
  const keys = row.querySelector(".thinking-keys");
  const actions = row.querySelector(".thinking-actions");
  const alpha = (c) => {
    if (c === "transparent") return 0;
    const nums = (c.match(/-?[\d.]+/g) ?? []).map(Number);
    if (c.includes("/")) return nums[nums.length - 1] ?? 1;
    return nums.length >= 4 ? nums[3] : 1;
  };
  return {
    min: range.min,
    max: range.max,
    step: range.step,
    shown: mini.querySelector("output").textContent,
    share: Math.round((box(mini).width / box(row).width) * 100),
    keysAlpha: alpha(getComputedStyle(keys).color),
    buttonAlpha: alpha(getComputedStyle(actions.querySelector("button")).color),
    keysLeft: Math.round(box(keys).right) <= Math.round(box(actions).left),
    // строка та же, если центры совпадают: подсказка ниже кнопок по высоте глифа
    keysRow: Math.abs((box(keys).top + box(keys).bottom) / 2 - (box(actions).top + box(actions).bottom) / 2) < 8,
  };
});
check(
  "уверенность: ноль = «не отправлять», дальше шаг 1% до ста",
  conf.min === "0" && conf.max === "100" && conf.step === "1" && conf.shown === "не отправлять",
  `${conf.min}…${conf.max} шаг ${conf.step}, на экране «${conf.shown}»`,
);
check("ползунок уверенности занимает строку", conf.share >= 90, `${conf.share}% ширины строки`);
check("подсказка про ↵ приглушена", conf.keysAlpha < conf.buttonAlpha, `прозрачность ${conf.keysAlpha} против ${conf.buttonAlpha} у кнопок`);
check("подсказка слева от кнопок, в одной строке с ними", conf.keysLeft && conf.keysRow);
await page.screenshot({ path: ".tmp/design-check-card.png", clip: { x: 600, y: 400, width: 760, height: 420 } });

const fold = await page.evaluate(() => {
  const b = document.querySelector(".composer-fold");
  const box = b.getBoundingClientRect();
  return { w: Math.round(box.width), h: Math.round(box.height), label: b.getAttribute("aria-label") ?? "", icon: b.querySelector(".icon")?.getAttribute("data-icon") ?? "" };
});
check("свёрнутый значок стал меньше", fold.w <= 40 && fold.h <= 40, `${fold.w}×${fold.h} пикс.`);
check("значок называет действие", fold.label.toLowerCase().includes("развернуть"), `«${fold.label}»`);
check("иконка рисует раскрытие (вверх)", fold.icon === "up", fold.icon);

// развёрнутый композер: кнопка сворачивания показывает вниз
await page.locator(".composer-fold").click();
await page.waitForTimeout(250);
const collapse = await page.evaluate(() => document.querySelector(".composer-collapse .icon")?.getAttribute("data-icon") ?? "");
check("кнопка сворачивания рисует стрелку вниз", collapse === "down", collapse);
await page.locator(".composer-collapse").click();
await page.waitForTimeout(250);

// один голос чтения: объяснение и вопрос проверки набраны одинаково
const voice = await page.evaluate(() => {
  const pick = (sel) => {
    const el = document.querySelector(sel);
    if (el === null) return null;
    const cs = getComputedStyle(el);
    return `${cs.fontSize}/${Math.round(parseFloat(cs.lineHeight))}/${cs.fontFamily.split(",")[0]}`;
  };
  return { teacher: pick(".say-teacher"), prompt: pick(".check-prompt"), learner: pick(".say-learner") };
});
check("объяснение и вопрос проверки одним голосом", voice.teacher !== null && voice.teacher === voice.prompt, `учитель ${voice.teacher}, вопрос ${voice.prompt}`);
check("реплика ученика читаема", voice.learner !== null && parseFloat(voice.learner) >= 14, voice.learner);

// откалиброванный ответ: echo показывает проценты
say("check", "teacher", { check_id: "chk_done", prompt: "Второй вопрос", options: [], free: true, plan_node: "" });
say("verdict", "server", { check_id: "chk_done", ok: true, why: "верно", confidence: 80, reference: "" });
await page.reload({ waitUntil: "commit" });
await page.waitForTimeout(2500);
const echo = await page.evaluate(() => {
  const read = document.querySelector(".confidence-read");
  return read === null ? null : { text: read.innerText.replace(/\s+/g, " "), width: read.querySelector(".confidence-fill").style.width };
});
check("эхо оценки показывает процент", echo !== null && /80%/.test(echo.text) && echo.width === "80%", echo === null ? "блока нет" : `${echo.text}, полоса ${echo.width}`);
await page.screenshot({ path: ".tmp/design-pass.png" });

await browser.close();
stop();
console.log(FAILS.length === 0 ? "\nФИДБЕК ЗАКРЫТ" : `\nНЕ ЗАКРЫТО: ${FAILS.join(", ")}`);
process.exitCode = FAILS.length > 0 ? 1 : 0;
