// Screenshots of the lesson screen for the stage acceptance (docs/ui.md):
// empty list -> lesson with a short feed -> card states in both themes with a
// keyboard run and axe -> a feed of 500+ records -> the server dies under the
// retry: the refusal appears at the answer button, the feed stays (stale).
//
//   pnpm build:ui && node scripts/ui-shots.mts   # writes /tmp/lth-shots
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { optionOrder } from "../packages/domain/src/index.ts";
import { addPlanNode, appendEvent, createSession, migrate, openCheck, openDb, openStep, recordAnswer } from "../packages/data/src/index.ts";
import { buildApp } from "../packages/server/src/app.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = process.env.LTH_SHOTS_DIR ?? "/tmp/lth-shots";
mkdirSync(out, { recursive: true });

const dbFile = join(mkdtempSync(join("/tmp", "lth-shot-")), "shot.db");
const db = openDb(dbFile);
migrate(db, { dir: join(root, "packages/data/migrations"), file: dbFile });

const app = buildApp({ db, token: "shot-token", uiDist: join(root, "apps/ui/dist") });
await app.listen({ host: "127.0.0.1", port: 0 });
const info = app.server.address();
if (info === null || typeof info === "string") throw new Error("сервер не слушает порт");
const address = `http://127.0.0.1:${info.port}`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const shot = async (name: string) => {
  await page.screenshot({ path: join(out, name), full_page: true });
  console.log(`снимок: ${join(out, name)}`);
};

await page.goto(address);
await page.getByText("Уроков пока нет").waitFor();
await shot("01-list-empty.png");

// Seed after the first shot: the same server now has lessons to show.
const short = createSession(db, { title: "Ряды" });
appendEvent(db, { sessionId: short.id, type: "teacher_text", actor: "teacher", payload: { text: "Прежде чем говорить о рядах, проверю, что ты уже держишь. Что, по-твоему, происходит с частичками в замкнутой коробке — порядок растёт или убывает?" } });
appendEvent(db, { sessionId: short.id, type: "say", actor: "learner", payload: { text: "кажется, беспорядка становится больше" } });
const node1 = addPlanNode(db, { sessionId: short.id, title: "Энтропия", why: "мера беспорядка", readyWhen: "ученик объясняет сам" });
const step1 = openStep(db, { sessionId: short.id, planNodeId: node1.id });
const first = openCheck(db, {
  sessionId: short.id,
  stepId: step1.id,
  kind: "choice",
  stem: "Что не убывает в замкнутой системе?",
  options: ["энтропия", "порядок", "скорость"],
  correct: 0,
});
recordAnswer(db, { checkId: first.check.id, chosen: 0, confidence: 70 });
appendEvent(db, { sessionId: short.id, type: "teacher_text", actor: "teacher", payload: { text: "Верно. Теперь своими словами: почему энтропия — это про число способов, а не про беспорядок в бытовом смысле?" } });
const node2 = addPlanNode(db, { sessionId: short.id, title: "Число микросостояний", why: "опора для энтропии", readyWhen: "свободный ответ" });
const step2 = openStep(db, { sessionId: short.id, planNodeId: node2.id });

// One open check per session is the storage rule. For the shot demo the rows
// are closed by hand; the feed decides the card state, and it has no verdict
// events for these checks — so the cards show open, exactly as a learner sees.
const closeRow = (id: string) =>
  db.prepare('update "check" set closed_at = ?, answered_at = ? where id = ?').run(new Date().toISOString(), new Date().toISOString(), id);

const freeTalk = openCheck(db, { sessionId: short.id, stepId: step2.id, kind: "explain", stem: "Своими словами: почему энтропия — это число микросостояний?", reference: "ЭТАЛОН-НЕ-НАРУЖУ: логарифм числа микросостояний" });
closeRow(freeTalk.check.id);

// The card states the acceptance asks to see: an open choice, a wrong answer,
// and an explain whose grader never answered (the answer stands, the check stays open).
const wrongChoice = openCheck(db, {
  sessionId: short.id,
  stepId: step2.id,
  kind: "choice",
  stem: "Что не убывает в замкнутой системе — второй заход?",
  options: ["энтропия", "порядок", "скорость"],
  correct: 0,
});
// Pick a shown option that is not the correct one under this check's shuffle.
const wrongOrder = optionOrder(wrongChoice.check.id, wrongChoice.view.options.length);
const shownWrong = wrongOrder.findIndex((stored) => stored !== wrongChoice.check.correct_choice);
recordAnswer(db, { checkId: wrongChoice.check.id, chosen: shownWrong, confidence: 50 });
const judgeCheck = openCheck(db, {
  sessionId: short.id,
  stepId: step2.id,
  kind: "explain",
  stem: "Почему рост энтропии не запрещает порядку возникать локально?",
  reference: "ЭТАЛОН-НЕ-НАРУЖУ: локальные убыли компенсируются",
});
recordAnswer(db, { checkId: judgeCheck.check.id, text: "локально может, суммарно нет", confidence: 50 });
closeRow(judgeCheck.check.id);

const OPEN_STEM = "Что обозначает температура в этом разговоре?";
openCheck(db, {
  sessionId: short.id,
  stepId: step2.id,
  kind: "choice",
  stem: OPEN_STEM,
  options: ["среднюю кинетическую энергию", "полную энергию тела", "давление газа", "объём коробки"],
  correct: 0,
});


const long = createSession(db, { title: "Долгий разговор" });
for (let i = 1; i <= 520; i += 1) {
  appendEvent(db, i % 2 === 0
    ? { sessionId: long.id, type: "teacher_text", actor: "teacher", payload: { text: `Ход учителя номер ${i}: держи мысль про ${i} и попробуй связать её с предыдущей.` } }
    : { sessionId: long.id, type: "say", actor: "learner", payload: { text: `моя реплика ${i}` } });
}

await page.reload();
await page.getByRole("button", { name: "Ряды" }).click();
await page.getByRole("listitem").first().waitFor();
const leaked = await page.content();
if (leaked.includes("ЭТАЛОН-НЕ-НАРУЖУ")) throw new Error("эталон протёк в интерфейс");
if (leaked.includes("correct_choice")) throw new Error("ключ протёк в интерфейс");
await shot("02-lesson-short.png");

// ---- Card acceptance: states in both themes, keyboard contract, axe. ----
const ok = (label: string) => console.log(`[ok] ${label}`);
const cardGroup = page.getByRole("radiogroup", { name: OPEN_STEM });
await cardGroup.waitFor();
const radios = cardGroup.locator('[role="radio"]');
const selectedIndexOf = async () => radios.evaluateAll((nodes) => nodes.findIndex((n) => n.getAttribute("aria-checked") === "true"));
const focusedIndexOf = async () =>
  radios.evaluateAll((nodes) => {
    const active = document.activeElement;
    return nodes.findIndex((n) => n === active || n.contains(active));
  });
const focusInsideGroup = () =>
  page.evaluate((stem) => {
    const group = document.querySelector(`[role="radiogroup"][aria-label="${stem}"]`);
    return group !== null && (document.activeElement === group || group.contains(document.activeElement));
  }, OPEN_STEM);

await radios.first().evaluate((node) => node.focus());
await page.keyboard.press("ArrowDown");
if ((await focusedIndexOf()) !== 1) throw new Error("стрелка не переставила фокус");
if ((await selectedIndexOf()) !== -1) throw new Error("стрелка выбрала вариант");
ok("стрелки только двигают фокус");
await page.keyboard.press("Enter");
if ((await selectedIndexOf()) !== 1) throw new Error("Enter не выбрал вариант");
ok("Enter выбирает вариант под фокусом");
await page.keyboard.press("ArrowUp");
if ((await selectedIndexOf()) !== 1) throw new Error("стрелка вверх сбросила выбор");
ok(" стрелка вверх не снимает выбор");
await page.keyboard.press("Escape");
if ((await selectedIndexOf()) !== -1) throw new Error("Escape не снял выбор");
if (!(await focusInsideGroup())) throw new Error("Escape увёл фокус из группы");
ok("Escape снимает выбор, фокус остаётся в группе");
await page.keyboard.press("ArrowDown");
const back = await focusedIndexOf();
if (back < 0) throw new Error("из группы не вернуться к варианту");
await page.keyboard.press("Enter");
if ((await selectedIndexOf()) !== back) throw new Error("Enter после возврата не выбрал");
ok(`возврат в группу: выбран вариант ${back + 1}`);

const stopped = await page.getByRole("radiogroup", { name: "уверенность" }).first().locator('[role="radio"]').allTextContents();
if (stopped.join(",") !== "0,30,50,70,90,100") throw new Error(`ступени уверенности съехали: ${stopped}`);
ok("уверенность — ступени 0/30/50/70/90/100, не слайдер");

await page.addScriptTag({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
const audit = await page.evaluate(async () =>
  await (window as unknown as { axe: { run(el: Element, opts: object): Promise<{ violations: { id: string; nodes: unknown[] }[] }> } })
    .axe.run(document, { resultTypes: ["violations"] }),
);
if (audit.violations.length > 0) {
  console.log(JSON.stringify(audit.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => { const node = n as unknown as { target: string[]; failureSummary?: string }; return { target: node.target, why: node.failureSummary }; }) })), null, 2));
  throw new Error("axe нашёл замечания");
}
ok("axe: 0 замечаний на экране урока с открытой карточкой");

await page.emulateMedia({ colorScheme: "dark" });
await page.locator("article.check-card", { hasText: "второй заход" }).screenshot({ path: join(out, "09-card-wrong-dark.png") });
await shot("06-card-states-dark.png");
await page.emulateMedia({ colorScheme: "light" });
await shot("07-card-states-light.png");
await page.emulateMedia({ colorScheme: "dark" });
ok("карточки сняты в обеих темах");

await page.getByRole("button", { name: "К списку уроков" }).click();
await page.getByRole("button", { name: "Долгий разговор" }).click();
await page.getByRole("listitem").first().waitFor();
const shown = await page.getByRole("listitem").count();
const more = page.getByRole("button", { name: /Показать ещё/ });
console.log(`лента 520 записей: показано ${shown}, кнопка «показать ещё» видна: ${await more.isVisible()}`);
if (shown !== 100) throw new Error(`окно ленты сломалось: ${shown}`);
await shot("03-feed-520.png");
await more.click();
console.log(`после нажатия: ${await page.getByRole("listitem").count()}`);

// The server dies: the refusal appears at the button the learner pressed,
// and the feed that was already on screen does not vanish.
await page.getByRole("button", { name: "К списку уроков" }).click();
await page.getByRole("button", { name: "Ряды" }).click();
await page.getByRole("listitem").first().waitFor();
await app.close();

// The answer button answers for itself when the server is gone: the refusal
// stands next to it and the feed already on screen does not vanish.
const openCard = page.locator("article.check-card", { hasText: OPEN_STEM });
await openCard.locator('[role="radio"]').first().click();
await openCard.getByRole("button", { name: "Ответить" }).click();
await page.waitForTimeout(700);
const cardBody = await page.textContent("body");
if (!cardBody?.includes("сервер не отвечает")) throw new Error("отказ карточки не показался у кнопки");
await shot("08-card-offline-refusal.png");
ok("отказ сети показан у кнопки «Ответить», карточка на месте");

await page.fill("#say-field", "проверим отказ");
await page.getByRole("button", { name: "Сказать" }).click();
await page.waitForTimeout(700);
const body = await page.textContent("body");
if (!body?.includes("сервер не отвечает")) throw new Error("отказ не показался у кнопки");
if (!body?.includes("Теперь своими словами")) throw new Error("старая лента пропала при отказе");
await shot("04-server-down-stale.png");

// A lesson opened while the server is dead: the error is said out loud, not
// hidden behind an empty screen, and the retry stands next to it.
await page.getByRole("button", { name: "К списку уроков" }).click();
await page.getByRole("button", { name: "Долгий разговор" }).click();
await page.getByRole("button", { name: "Повторить" }).first().waitFor();
await shot("05-feed-error.png");

await browser.close();
console.log("готово: пустой список, короткая лента, 520 записей, сервер лёг — отказ у кнопки, лента цела");
