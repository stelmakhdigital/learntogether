// Открытая проверка забирает себе ответ: композер в этот момент не нужен целиком,
// и он сжимается в одну строку, чтобы лента дышала. Проверяем три вещи: узкий
// композер (табов и мета-строки нет, высота меньше), честный placeholder (поле
// не обещает «ответь», ответ — дело карточки), и что клик по полю возвращает всё
// назад. `make ui` перед прогоном.
import { chromium } from "playwright";
import { rmSync } from "node:fs";
import { serve } from "./fixture.mjs";
import { openDb, appendEvent, freshSession } from "../../packages/data/src/index.ts";

const PORT = 8899;
const DB = ".tmp/composer-narrow.db";
for (const suffix of ["", "-wal", "-shm"]) rmSync(DB + suffix, { force: true });

const FAILS = [];
const check = (name, ok, detail) => {
  console.log(`  ${ok ? "OK  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
  if (!ok) FAILS.push(name);
};

const { stop } = await serve(DB, PORT);
const db = openDb(DB);
const clock = () => new Date();
const lesson = freshSession(db, "Композер", clock);
const say = (type, actor, payload) => appendEvent(db, { sessionId: lesson.id, type, actor, payload });
say("say", "teacher", { text: "Ресивер — обычный аргумент, записанный особым образом." });
say("check", "teacher", {
  check_id: "chk_test",
  prompt: "Что напечатается?",
  options: [],
  free: true,
  plan_node: "",
});

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(`http://127.0.0.1:${PORT}/#`, { waitUntil: "commit" });
await page.waitForTimeout(2500);
await page.locator("[class*=queue]").getByText("Композер", { exact: false }).first().click();
await page.waitForTimeout(2000);
check("проверка ждёт ответа", (await page.locator(".check textarea").count()) > 0);

const read = async () =>
  await page.evaluate(() => {
    const box = document.querySelector(".composer").getBoundingClientRect();
    const hidden = (sel) => getComputedStyle(document.querySelector(sel)).display === "none";
    return {
      height: Math.round(box.height),
      tabs: hidden(".composer-tabs"),
      meta: hidden(".composer-meta"),
      placeholder: document.querySelector(".composer-pill textarea").getAttribute("placeholder") ?? "",
    };
  });

const narrow = await read();
check("композер сжат", narrow.height < 110, `${narrow.height} пикс.`);
check("табы и мета-строка убраны", narrow.tabs && narrow.meta);
check(
  "поле не обещает ответ",
  !narrow.placeholder.toLowerCase().includes("ответь") && narrow.placeholder !== "",
  `«${narrow.placeholder}»`,
);
await page.screenshot({ path: ".tmp/composer-narrow.png", clip: { x: 540, y: 620, width: 900, height: 280 } });

await page.locator(".composer-pill textarea").click();
await page.waitForTimeout(300);
const wide = await read();
check(
  "клик по полю возвращает управление",
  !wide.tabs && !wide.meta && wide.height >= narrow.height + 40,
  `${narrow.height} → ${wide.height} пикс.`,
);

// закрытая проверка больше не держит композер узким
say("verdict", "server", { check_id: "chk_test", ok: true, why: "верно", confidence: 0.9, reference: "" });
await page.reload({ waitUntil: "commit" });
await page.waitForTimeout(2500);
const done = await read();
check(
  "без открытой проверки композер целый",
  !done.tabs && !done.meta && done.height > 130,
  `${done.height} пикс.`,
);
await browser.close();
stop();
console.log(FAILS.length === 0 ? "\nПОЛЕ УСТУПАЕТ" : `\nНЕ УСТУПАЕТ: ${FAILS.join(", ")}`);
process.exitCode = FAILS.length > 0 ? 1 : 0;
