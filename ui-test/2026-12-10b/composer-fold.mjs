// Открытая проверка забирает ответ себе: композёр сворачивается в значок, чтобы
// лента дышала. Проверяем, что сворачивание работает в обе стороны руками (без
// перезагрузки страницы), что начатый набросок сворачивание переживает, и что
// значок — настоящая кнопка, а не точка в углу. `make ui` перед прогоном.
import { chromium } from "playwright";
import { rmSync } from "node:fs";
import { serve } from "./fixture.mjs";
import { openDb, appendEvent, freshSession } from "../../packages/data/src/index.ts";

const PORT = 8899;
const DB = ".tmp/composer-fold.db";
for (const suffix of ["", "-wal", "-shm"]) rmSync(DB + suffix, { force: true });

const FAILS = [];
const check = (name, ok, detail) => {
  console.log(`  ${ok ? "OK  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
  if (!ok) FAILS.push(name);
};

const { stop } = await serve(DB, PORT);
const db = openDb(DB);
const clock = () => new Date();
const lesson = freshSession(db, "Композёр", clock);
const say = (type, actor, payload) => appendEvent(db, { sessionId: lesson.id, type, actor, payload });
say("say", "teacher", { text: "Ресивер — обычный аргумент, записанный особым образом." });
say("check", "teacher", { check_id: "chk_test", prompt: "Что напечатается?", options: [], free: true, plan_node: "" });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(`http://127.0.0.1:${PORT}/#`, { waitUntil: "commit" });
await page.waitForTimeout(2500);
await page.locator("[class*=queue]").getByText("Композ", { exact: false }).first().click();
await page.waitForTimeout(2000);
check("проверка ждёт ответа", (await page.locator(".check textarea").count()) > 0);

const read = () =>
  page.evaluate(() => {
    const foot = document.querySelector(".composer");
    const fold = document.querySelector(".composer-fold");
    const pill = document.querySelector(".composer-pill");
    const shown = (el) => el !== null && el.getBoundingClientRect().height > 0;
    const box = fold?.getBoundingClientRect();
    return {
      height: Math.round(foot.getBoundingClientRect().height),
      folded: shown(fold),
      pillShown: shown(pill),
      tabsShown: shown(document.querySelector(".composer-tabs")),
      label: fold?.getAttribute("aria-label") ?? "",
      right: box ? Math.round(box.right) : 0,
      edge: Math.round(foot.getBoundingClientRect().right),
      hit: box ? [Math.round(box.width), Math.round(box.height)] : null,
      dot: document.querySelector(".composer-fold-dot") !== null,
    };
  });

const folded = await read();
check("открытая проверка сворачивает композёр", folded.folded && !folded.pillShown, `${folded.height} пикс.`);
check("поле ввода и табы скрыты", !folded.pillShown && !folded.tabsShown);
// 36px — выше минимума WCAG 2.2 AA (24px); 44px (AAA) просили раньше, значок уменьшен по фидбеку
check("значок — кнопка не меньше 36×36", folded.hit !== null && folded.hit[0] >= 36 && folded.hit[1] >= 36, JSON.stringify(folded.hit));
check("значок внутри колонки", folded.right > 0 && folded.right <= folded.edge, `правый край ${folded.right} против ${folded.edge}`);
check("подпись значка называет действие", folded.label.toLowerCase().includes("развернуть"), `«${folded.label}»`);
console.log("значок:", JSON.stringify(await page.evaluate(() => { const r = document.querySelector(".composer-fold").getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; })));
await page.screenshot({ path: ".tmp/composer-folded.png" });

await page.locator(".composer-fold").click();
await page.waitForTimeout(300);
const wide = await read();
check("клик по значку разворачивает", wide.pillShown && wide.tabsShown && wide.height >= folded.height + 60, `${folded.height} → ${wide.height} пикс.`);
check(
  "фокус уходит в поле",
  await page.evaluate(() => document.activeElement?.classList.contains("composer-pill") === false && document.activeElement?.tagName === "TEXTAREA" && document.querySelector(".composer-pill textarea") === document.activeElement),
);
check("в развёрнутом поле есть кнопка свернуть", await page.locator(".composer-collapse").isVisible());

// набросок переживает сворачивание
await page.locator(".composer-pill textarea").fill("а при указателе?");
await page.locator(".composer-collapse").click();
await page.waitForTimeout(300);
const refolded = await read();
check("сворачивается обратно без перезагрузки", refolded.folded && !refolded.pillShown, `${refolded.height} пикс.`);
check("набранное помечено точкой", refolded.dot);
await page.locator(".composer-fold").click();
await page.waitForTimeout(300);
check(
  "набросок цел",
  (await page.locator(".composer-pill textarea").inputValue()) === "а при указателе?",
  await page.locator(".composer-pill textarea").inputValue(),
);

// закрытая проверка больше не держит композёр свёрнутым
say("verdict", "server", { check_id: "chk_test", ok: true, why: "верно", confidence: 0.9, reference: "" });
await page.reload({ waitUntil: "commit" });
await page.waitForTimeout(2500);
const done = await read();
check("без открытой проверки композёр целый", done.pillShown && !done.folded && done.height > 130, `${done.height} пикс.`);
check("placeholder вернул «ответь»", (await page.locator(".composer-pill textarea").getAttribute("placeholder") ?? "").includes("ответь"));

await browser.close();
stop();
console.log(FAILS.length === 0 ? "\nПОЛЕ СВЕРТЫВАЕТСЯ" : `\nНЕ СВЕРТЫВАЕТСЯ: ${FAILS.join(", ")}`);
process.exitCode = FAILS.length > 0 ? 1 : 0;
