// Композёр: открытая проверка больше не сворачивает поле — панель ответа
// живёт в нём. Сворачивание остаётся ручным и работает, когда проверки нет.
//   node ui-test/2026-12-10b/composer-fold.mjs
import { chromium } from "playwright";
import { serve } from "./fixture.mjs";
import { openDb, freshSession, appendEvent } from "../../packages/data/src/index.ts";

const PORT = 8899;
const DB = ".tmp/composer-fold.db";
const FAILS = [];
const check = (name, ok, detail = "") => {
  FAILS.push({ name, ok, detail });
  console.log(`  ${ok ? "OK  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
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

const read = () =>
  page.evaluate(() => {
    const foot = document.querySelector(".composer");
    const fold = document.querySelector(".composer-fold");
    const pill = document.querySelector(".composer-line");
    const dock = document.querySelector(".answer-dock");
    const shown = (el) => el !== null && el.getBoundingClientRect().height > 0;
    const box = fold?.getBoundingClientRect();
    const dockBox = dock?.getBoundingClientRect();
    return {
      height: Math.round(foot.getBoundingClientRect().height),
      folded: shown(fold),
      pillShown: shown(pill),
      tabsShown: shown(document.querySelector(".composer-tabs")),
      collapseShown: (() => {
      const el = document.querySelector(".composer-collapse");
      return el !== null && getComputedStyle(el).display !== "none" && el.getBoundingClientRect().height > 0;
    })(),
      dockShown: shown(dock),
      dockBottom: dockBox ? Math.round(dockBox.bottom) : 0,
      dockAnswer: dock !== null && shown(dock.querySelector(".thinking-input, .free-answer")),
      label: fold?.getAttribute("aria-label") ?? "",
      icon: fold?.querySelector(".icon")?.getAttribute("data-icon") ?? "",
      right: box ? Math.round(box.right) : 0,
      edge: Math.round(foot.getBoundingClientRect().right),
      hit: box ? [Math.round(box.width), Math.round(box.height)] : null,
      dot: document.querySelector(".composer-fold-dot") !== null,
    };
  });

/* — фаза 1: проверка открыта, панель ответа пристегнута к полю — */
const open = await read();
check("проверка ждёт ответа", (await page.locator(".answer-dock textarea, ol.feed .check textarea").count()) > 0);
check(
  "открытая проверка не сворачивает композёр",
  !open.folded && open.dockShown && open.dockAnswer,
  `${open.height} пикс., панель ответа видна: ${open.dockAnswer}`,
);
check("панель ответа целиком в окне", open.dockBottom > 0 && open.dockBottom <= 900, `нижний край ${open.dockBottom}`);
check("во время проверки свернуть нельзя", !open.collapseShown);

/* — фаза 2: проверка оценена, поле свободно — сворачивание вручную — */
say("verdict", "server", { check_id: "chk_test", ok: true, why: "верно", confidence: 80, reference: "" });
await page.reload({ waitUntil: "commit" });
await page.waitForTimeout(2200);
await page.locator("[class*=queue]").getByText("Композ", { exact: false }).first().click();
await page.waitForTimeout(1500);

await page.locator(".composer-collapse").click();
await page.waitForTimeout(300);
const folded = await read();
check("кнопка сворачивания сворачивает композёр", folded.folded && !folded.pillShown, `${folded.height} пикс.`);
check("свёрнутый композёр не показывает панель ответа", !folded.dockShown);
check(
  "значок — кнопка не меньше 36×36",
  folded.hit !== null && folded.hit[0] >= 36 && folded.hit[1] >= 36,
  JSON.stringify(folded.hit),
);
check("значок внутри колонки", folded.right > 0 && folded.right <= folded.edge, `правый край ${folded.right} против ${folded.edge}`);
check("подпись значка называет действие", folded.label.toLowerCase().includes("развернуть"), `«${folded.label}»`);
check("значок рисует раскрытие (вверх)", folded.icon === "up", folded.icon);

await page.screenshot({ path: ".tmp/composer-folded.png" });
await page.locator(".composer-fold").click();
await page.waitForTimeout(300);
const wide = await read();
check(
  "клик по значку разворачивает",
  wide.pillShown && wide.tabsShown && wide.height >= folded.height + 40,
  `${folded.height} → ${wide.height} пикс.`,
);

await browser.close();
stop();

const bad = FAILS.filter((f) => !f.ok);
if (bad.length > 0) {
  console.log(`\nНЕ СВЕРТЫВАЕТСЯ: ${bad.map((f) => f.name).join(", ")}`);
  process.exit(1);
}
console.log("\nКОМПОЗЁР СВЕРТЫВАЕТСЯ РУКАМИ, ПАНЕЛЬ ОТВЕТА НА МЕСТЕ");
