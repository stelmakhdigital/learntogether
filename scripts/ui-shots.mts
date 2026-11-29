// Screenshots of the lesson screen for the stage acceptance (docs/ui.md):
// empty list -> lesson with a short feed -> a feed of 500+ records -> the
// server dies under the retry, and the old feed stays visible (stale).
//
//   pnpm build:ui && node scripts/ui-shots.mts   # writes /tmp/lth-shots
import { mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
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
openCheck(db, { sessionId: short.id, stepId: step2.id, kind: "explain", stem: "Своими словами: почему энтропия — это число микросостояний?", reference: "ЭТАЛОН-НЕ-НАРУЖУ: логарифм числа микросостояний" });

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
await shot("02-lesson-short.png");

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
