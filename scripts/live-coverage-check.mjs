// Живая проверка покрытия: числа на экране берутся оттуда же, откуда и список
// непокрытого, и оба появляются без перезагрузки. Запуск:
//   node scripts/live-coverage-check.mjs <token> [base]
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

const TEXT = "# Введение\n\n" + "Энтропия меры не имеет. ".repeat(120) + "\n\n# Законы\n\n" + "Изоляция — идеализация. ".repeat(120);

const { chromium } = await import("playwright");
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const problems = [];

const empty = await call("POST", "/v1/sessions", { title: "покрытие: пусто" });
const busy = await call("POST", "/v1/sessions", { title: "покрытие: материал" });
await call("POST", `/v1/sessions/${busy.id}/material`, { name: "doc.md", text: TEXT });
const server = (await call("GET", `/v1/sessions/${busy.id}/coverage`)).materials[0];

// ——— урока без материала: покрытия на экране нет, и это не ошибка ———
await page.goto(`${base}/?token=${token}#${empty.id}`, { waitUntil: "load" });
await page.waitForSelector(".lesson");
await page.waitForTimeout(700);
const silent = await page.locator(".lesson-coverage").count();
console.log("урока без материала:", silent === 0 ? "строки покрытия нет" : "СТРОКА ПОКАЗАНА ПУСТОТА");
if (silent !== 0) problems.push("пустое покрытие показано как покрытие");

// ——— с материалом: число, список, источник числа ———
await page.goto(`${base}/?token=${token}#${busy.id}`, { waitUntil: "load" });
await page.waitForSelector(".lesson-coverage summary");
await page.waitForTimeout(500);
const line = (await page.locator(".lesson-coverage summary").first().innerText()).replace(/\s+/g, " ");
const named = line.includes(`покрыто ${server.covered} из ${server.fragments} фрагментов «doc.md»`);
console.log("строка покрытия:", named ? `«${line}»` : `НЕ СОВПАЛА С СЕРВЕРОМ: «${line}» при ${server.covered}/${server.fragments}`);
if (!named) problems.push("число на экране не то, что посчитал сервер");

await page.locator(".lesson-coverage summary").first().click();
await sleep(300);
const listed = await page.locator(".coverage-list li").count();
const expected = Math.min(20, server.uncovered.length);
console.log("непокрытое списком:", `${listed} строк при ${server.uncovered.length} непокрытых (показываем до 20)`);
if (listed !== expected) problems.push("список непокрытого не доехал целиком");

// ——— материал прилетел, пока урок открыт: покрытие догоняется, как лента ———
const before = await page.locator(".lesson-coverage").innerText();
await call("POST", `/v1/sessions/${busy.id}/material`, { name: "второй.md", text: "# Второй\n\n" + "дополнение. ".repeat(200) });
let arrived = false;
for (let i = 0; i < 25 && !arrived; i += 1) {
  await sleep(400);
  arrived = (await page.locator(".lesson-coverage").innerText()).includes("второй.md");
}
console.log("второй материал:", arrived ? "появился без перезагрузки" : "НЕ ПОЯВИЛСЯ", `· строк покрытия было ${before.split("\n").length}`);
if (!arrived) problems.push("покрытие не догоняет новый материал в открытом уроке");

await page.screenshot({ path: "polish/coverage/coverage-1440.png" }).catch(() => {});
await browser.close();
if (problems.length > 0) {
  console.log("проблемы:", problems.join("; "));
  process.exit(1);
}
console.log("покрытие — чисто");
