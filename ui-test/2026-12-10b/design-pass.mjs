// Проверка правок по дизайн-фидбеку — числами, а не глазами: уверенность в
// процентах и на всю строку, подсказка приглушена и слева от кнопок, у шапки
// листа нет линии, крестик отличается от соседних кнопок, значок композера
// меньше и называет действие, боковое меню — одна колонка. `make ui` перед прогоном.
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
check("боковое меню — одна колонка", side !== null && side <= 360, `${side} пикс. (две колонки съедали 700)`);

await page.locator("[class*=queue]").getByText("Меню и проценты", { exact: false }).first().click();
await page.waitForTimeout(2000);

const sheet = await page.evaluate(() => {
  const el = document.querySelector(".sheet");
  return el === null ? null : Math.round(el.getBoundingClientRect().width);
});
check("чтению досталось окно", sheet !== null && sheet >= 1000, `лист ${sheet} пикс. при вьюпорте 1440`);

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
  // цвет -> каналы (переносим и rgb(), и color(srgb ...))
  const chans = (c) => {
    const nums = (c.match(/-?[\d.]+/g) ?? []).map(Number);
    if (nums.length < 3) return null;
    const rgb = c.startsWith("color(srgb") ? nums.slice(0, 3).map((v) => v * 255) : nums.slice(0, 3);
    const a = c.includes("/") ? nums[nums.length - 1] : nums.length >= 4 ? nums[3] : 1;
    return { r: rgb[0], g: rgb[1], b: rgb[2], a };
  };
  const lum = (c) => {
    const k = chans(c);
    if (k === null) return 0;
    const f = (v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(k.r) + 0.7152 * f(k.g) + 0.0722 * f(k.b);
  };
  // подложка берётся у ближайшего предка с непрозрачным фоном
  const bgOf = (el) => {
    for (let n = el; n !== null; n = n.parentElement) {
      const k = chans(getComputedStyle(n).backgroundColor);
      if (k !== null && k.a > 0.95) return getComputedStyle(n).backgroundColor;
    }
    return "rgb(12, 12, 13)";
  };
  const ratio = (fg, bg) => {
    const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
    return (a + 0.05) / (b + 0.05);
  };
  const hint = getComputedStyle(keys).color;
  const btn = getComputedStyle(actions.querySelector("button")).color;
  return {
    min: range.min,
    max: range.max,
    step: range.step,
    shown: mini.querySelector("output").textContent,
    share: Math.round((box(mini).width / box(row).width) * 100),
    hint,
    hintLum: lum(hint),
    buttonLum: lum(btn),
    hintAa: ratio(hint, bgOf(keys)) >= 4.5,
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
check(
  "подсказка про ↵ тише кнопок, но не ниже AA",
  conf.hintLum < conf.buttonLum - 0.02 && conf.hintAa,
  `подсказка ${conf.hint} (светлота ${conf.hintLum.toFixed(3)}, AA держится: ${conf.hintAa}), кнопки ${conf.buttonLum.toFixed(3)}`,
);
check("подсказка слева от кнопок, в одной строке с ними", conf.keysLeft && conf.keysRow);
await page.screenshot({ path: ".tmp/design-check-card.png", clip: { x: 600, y: 400, width: 760, height: 420 } });

const dock = await page.evaluate(() => {
  const panel = document.querySelector(".answer-dock");
  const card = document.querySelector("ol.feed .check");
  const shown = (el) => el !== null && el.getBoundingClientRect().height > 0;
  return {
    панель: shown(panel),
    вопрос: panel?.querySelector(".check-prompt")?.textContent?.trim().slice(0, 22) ?? "",
    сворачивание: shown(document.querySelector(".composer-collapse")),
    метка: card?.classList.contains("check-docked") ?? false,
    разметка: card === null ? "лента пуста" : card.tagName,
    поле: shown(document.querySelector(".composer-line textarea")),
  };
});
check("панель ответа пристегнута к полю ввода", dock.панель && dock.вопрос !== "" && dock.поле, `вопрос «${dock.вопрос}…» в панели, поле ввода живо`);
check("во время открытой проверки свернуть нельзя", !dock.сворачивание);
check("в ленте от открытой проверки осталась строка", dock.метка && dock.разметка === "LI", `метка в ленте, тег ${dock.разметка}`);

// Композёр сворачивается руками и только когда открытой проверки нет (контракт
// probe-composer): фикстуре закрываем проверку вердиктом и перезагружаем страницу,
// иначе прогон просит то, что приложение нарочно запретило.
say("verdict", "server", { check_id: "chk_open", ok: true, why: "верно", confidence: 60, reference: "" });
await page.reload({ waitUntil: "commit" });
await page.waitForTimeout(2200);
const collapse = await page.evaluate(() => document.querySelector(".composer-collapse .icon")?.getAttribute("data-icon") ?? "");
check("кнопка сворачивания рисует стрелку вниз", collapse === "down", collapse);
await page.locator(".composer-collapse").click();
await page.waitForTimeout(250);
const foldedIcon = await page.evaluate(() => document.querySelector(".composer-fold .icon")?.getAttribute("data-icon") ?? "");
check("свёрнутый значок называет разворот", foldedIcon === "up", foldedIcon);
await page.locator(".composer-fold").click();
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
  // эхо смотрим у той карточки, где сеяли 80%: первым в ленте теперь другой
  // вердикт, и read без привязки к вопросу мерил не то число
  const card = [...document.querySelectorAll(".check")].find((el) => (el.textContent ?? "").includes("Второй вопрос"));
  const read = card?.querySelector(".confidence-read") ?? null;
  const fill = read?.querySelector(".confidence-fill") ?? null;
  return read === null || fill === null ? null : { text: read.innerText.replace(/\s+/g, " "), width: fill.style.width };
});
check("эхо оценки показывает процент", echo !== null && /80%/.test(echo.text) && echo.width === "80%", echo === null ? "блока нет" : `${echo.text}, полоса ${echo.width}`);
await page.screenshot({ path: ".tmp/design-pass.png" });

await browser.close();
stop();
console.log(FAILS.length === 0 ? "\nФИДБЕК ЗАКРЫТ" : `\nНЕ ЗАКРЫТО: ${FAILS.join(", ")}`);
process.exitCode = FAILS.length > 0 ? 1 : 0;
