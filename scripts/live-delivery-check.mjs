// Живая проверка доставки: событие, дописанное сервером, обязано приехать в
// открытый урок без перезагрузки, а длинный урок обязан открываться своей
// концовкой и честно говорить, что показаны не все события.
// Запуск: node scripts/live-delivery-check.mjs <token> [base]
import { setTimeout as sleep } from "node:timers/promises";

const token = process.argv[2];
const base = process.argv[3] ?? "http://127.0.0.1:4200";
const api = base.replace(/:\d+$/, ":8789");
if (!token) {
  console.error("нужен токен");
  process.exit(2);
}

const call = async (method, path, body) => {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error(`${method} ${path} → ${response.status}`);
  return await response.json();
};

const { chromium } = await import("playwright");
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const problems = [];

const session = await call("POST", "/v1/sessions", { title: "проверка доставки" });

// ——— 1. открытый урок догоняет ленту: пишет другой клиент ———
await page.goto(`${base}/?token=${token}#${session.id}`, { waitUntil: "load" });
await page.waitForSelector(".lesson");
await page.waitForTimeout(800);
const before = await page.locator(".lesson-main").innerText();
await call("POST", `/v1/sessions/${session.id}/say`, { text: "это написал другой клиент" });
let arrived = false;
for (let i = 0; i < 30 && !arrived; i += 1) {
  await sleep(300);
  arrived = (await page.locator(".lesson-main").innerText()).includes("это написал другой клиент");
}
console.log("доставка в открытый урок:", arrived ? "приехало без перезагрузки" : "НЕ ПРИЕХАЛО");
if (!arrived) problems.push("событие от другого клиента не появилось в открытом уроке");
if ((await page.locator(".lesson-main").innerText()) === before && arrived) {
  problems.push("текст не изменился, хотя событие засчитано — проверка слепа");
}

// ——— 2. длинный урок открывается концовкой, история по кнопке ———
for (let i = 0; i < 250; i += 1) {
  await call("POST", `/v1/sessions/${session.id}/say`, { text: `строка ${i + 1}` });
}
const fresh = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
await fresh.goto(`${base}/?token=${token}#${session.id}`, { waitUntil: "load" });
await fresh.waitForSelector(".feed-partial");
await fresh.waitForTimeout(600);
const shown = await fresh.locator(".lesson-main").innerText();
const tailHere = shown.includes("строка 250");
const headHidden = !shown.includes("строка 1\n");
console.log("длинный урок:", tailHere ? "открылся концовкой" : "НЕ показал конец", "·", headHidden ? "начало спрятано и названо" : "начал приехало без спроса");
if (!tailHere) problems.push("урок из 250+ событий не показал свою концовку");
if (!headHidden) problems.push("вся транскрипция приехала без страницы истории");

await fresh.getByRole("button", { name: "Показать раньше" }).click();
await sleep(900);
const afterOlder = await fresh.locator(".lesson-main").innerText();
const stillAtPlace = afterOlder.includes("строка 250");
const olderArrived = afterOlder.includes("строка 30");
console.log("история назад:", olderArrived ? "доехала" : "НЕ доехала", "·", stillAtPlace ? "читателя не выбросило" : "скролл утащило");
if (!olderArrived) problems.push("кнопка «Показать раньше» не догрузила историю");
if (!stillAtPlace) problems.push("довеска истории утащила читателя с его места");

// ——— 3. research: завёлся, назван в ленте, пришёл туда же ———
const started = await fresh.locator(".node-note").allInnerTexts();
await fresh.getByRole("button", { name: "Исследовать тему" }).click();
await sleep(900);
const queued = (await fresh.locator(".node-note").allInnerTexts()).join(" ").length > started.join(" ").length;
let jobEvent = false;
for (let i = 0; i < 40 && !jobEvent; i += 1) {
  await sleep(250);
  const feed = await call("GET", `/v1/sessions/${session.id}/events?afterSeq=0`);
  jobEvent = feed.events.some((e) => e.type === "job" && e.payload?.kind === "research");
}
const job = (await call("GET", "/v1/jobs")).jobs.find((j) => j.kind === "research");
console.log(
  "research:",
  queued ? "кнопка ответила человеку" : "ОТВЕТА КНОПКИ НЕТ",
  `· ${jobEvent ? "назван в ленте" : "В ЛЕНТУ НЕ ПОПАЛ"} · статус: ${job?.status ?? "?"}${job?.detail ? ` (${job.detail})` : ""}`,
);
if (!queued) problems.push("нажатие «Исследовать тему» не ответило ничем на экране");
if (!jobEvent) problems.push("research-работа не названа в ленте урока");
if (job?.status === "failed" && job.detail === "модель не настроена") {
  problems.push("research не выполнен: модель не настроена — проверка не может считать гарантию доставленной");
}

await browser.close();
if (problems.length > 0) {
  console.log("проблемы:", problems.join("; "));
  process.exit(1);
}
console.log("доставка — чисто");
