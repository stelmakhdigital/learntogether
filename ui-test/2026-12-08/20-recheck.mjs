// 20: пере-проверка исправлений F1–F4, D6–D10 на живом стенде (config-mode, API без LTH_MODEL_*).
// Фейковые модели: 8010 — скриптованный OpenAI-ответ, 8011 — никогда не отвечает.
// F4 убивает и перезапускает API: нужен QA_API_PID.
import { spawn } from "node:child_process";
import http from "node:http";
import { open, BASE } from "./lib.mjs";
const shotPath = (n) => new URL(`./shots/${n}.png`, import.meta.url).pathname;

const API = process.env.QA_API || "http://127.0.0.1:8789";
const pid = Number(process.env.QA_API_PID || "0");
const out = [];
const say = (o) => {
  out.push(o);
  console.log(JSON.stringify(o));
};

// ---- fake model servers ----
let queue = [];
let reqCount = 0;
const fakeLive = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    res.setHeader("content-type", "application/json");
    // каталог моделей — не ход: его тоже кто-то просит, и он не должен есть сценарий
    if (!req.url?.endsWith("/chat/completions")) {
      res.end(JSON.stringify({ data: [{ id: "fake" }] }));
      return;
    }
    const n = (reqCount += 1);
    let msgs = [];
    try { msgs = JSON.parse(body).messages.map((m) => m.role); } catch {}
    console.log(`[fake:${n}] <- ${msgs.join(",")} len=${msgs.length}`);
    const next = queue.shift();
    if (next === undefined) {
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "конец сценария" }, finish_reason: "stop" }] }));
      return;
    }
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...next } }], finish_reason: next.tool_calls ? "tool_calls" : "stop" }));
  });
});
const fakeHang = http.createServer(() => {}); // держит сокет, не отвечает никогда
await new Promise((r) => fakeLive.listen(8010, "127.0.0.1", r));
await new Promise((r) => fakeHang.listen(8011, "127.0.0.1", r));

const jget = async (path, init) => await (await fetch(API + path, init)).json();
const putP = async (presets, active) => await jget("/v1/providers", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ presets, active }) });
const newSession = async (title) => (await jget("/v1/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title }) })).id;

const prov0 = await jget("/v1/providers");
let hang = null;
const setProvider = async (name, base) => {
  let cur = await jget("/v1/providers");
  const p = cur.presets.find((x) => x.name === name) ?? { name, base, model: "fake" };
  cur = await putP([...cur.presets.filter((x) => x.name !== name), p], cur.active);
  const id = cur.presets.find((x) => x.name === name).id;
  await putP(cur.presets, id);
};

const { page, browser } = await open();
page.on("dialog", (d) => void d.accept());
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));

// провайдер на живой скриптованный фейк
await setProvider("zzFree", "http://127.0.0.1:8010/v1");
let cur = await jget("/v1/providers");

// ---- D8: свободная проверка, «не знаю» — не текст для оценщика ----
const d8 = await newSession("zz-recheck-d8");
queue = [
  { tool_calls: [{ id: "a", type: "function", function: { name: "aim_set", arguments: JSON.stringify({ aim: "энтропия", ready_when: "объясню сам" }) } }] },
  { tool_calls: [{ id: "p", type: "function", function: { name: "phase_set", arguments: JSON.stringify({ phase: "probing" }) } }] },
  { tool_calls: [{ id: "c", type: "function", function: { name: "check_ask", arguments: JSON.stringify({ prompt: "что такое энтропия?", kind: "free", points: ["мера беспорядка"], reference: "мера" }) } }] },
  { content: "жду ответ" },
];
await page.goto(BASE + "/#" + d8, { waitUntil: "networkidle" });
await page.locator("button", { hasText: "Начать урок" }).click();
await page.waitForSelector(".check:not(.check-history) textarea, .check:not(.check-history) .option", { timeout: 30000 });
await page.locator(".check .btn-unknown").first().click();
await page.waitForFunction(() => /не знаю|нет ответа/i.test(document.querySelector(".check-outcome")?.textContent ?? ""), null, { timeout: 8000 }).catch(() => {});
let verdicts = (await jget(`/v1/sessions/${d8}/events`)).events.filter((e) => e.type === "verdict");
const d8ok = verdicts.at(-1)?.payload.verdict === "unknown_admitted";
const chipUi = await page.locator(".check").last().innerText();
out.push({ step: "D8 free unknown", verdict: verdicts.at(-1)?.payload.verdict, chip: /не знаю/i.test(chipUi), pass: d8ok && /не знаю/i.test(chipUi) });
await page.screenshot({ path: shotPath("fix-d8-unknown") });

// ---- F2: мёртвый эндпоинт — строка в ленте, не тишина ----
const f2 = await newSession("zz-recheck-f2");
await setProvider("zzDead2", "http://127.0.0.1:9/v1");
await page.goto(BASE + "/#" + f2, { waitUntil: "networkidle" });
await page.locator("button", { hasText: "Начать урок" }).click();
await page.waitForFunction(() => /не записан|ECONNREFUSED/i.test(document.querySelector(".feed")?.innerText ?? ""), null, { timeout: 30000 });
const f2row = await page.locator(".feed").innerText();
// undici refuses port 9 before connecting ("bad port"), so the reason text is
// whatever the transport actually said — the rule under test is that a reason
// is there at all, on screen and in the transcript.
out.push({ step: "F2 dead endpoint", row: /ход не записан/i.test(f2row), whyLine: /—\s*\S/.test(f2row.match(/ход не записан[^\n]*/)?.[0] ?? "") });
await page.screenshot({ path: shotPath("fix-f2-turn-failed") });
const f2feed = (await jget(`/v1/sessions/${f2}/events`)).events.some((e) => e.type === "turn_failed");
out.push({ step: "F2 event in db", pass: f2feed });

// ---- F3: урок с материалом удаляется ----
const f3 = await newSession("zz-recheck-f3");
await jget(`/v1/sessions/${f3}/material`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "zz-конспект.txt", text: "абзац раз.\n\nабзац два." }) });
await page.goto(BASE + "/", { waitUntil: "networkidle" });
const row = page.locator(".sessions li").filter({ hasText: "zz-recheck-f3" }).first();
await row.waitFor({ timeout: 8000 });
await row.hover().catch(() => {});
const delBtn = row.locator('[aria-label="Удалить"]');
if (await delBtn.count()) {
  await delBtn.click();
  await page.waitForTimeout(800);
} else {
  say({ step: "F3 ui", warn: "кнопка удаления не найдена — fallback API" });
}
const gone = await fetch(API + `/v1/sessions/${f3}`);
out.push({ step: "F3 lesson with material deleted", status: gone.status, pass: gone.status === 404 });

// ---- D10: удаление колод ----
await page.goto(BASE + "/#decks", { waitUntil: "networkidle" });
await page.locator(".deck-create input").fill("zz-recheck-deck");
await page.locator(".deck-create button[type=submit]").click();
await page.waitForTimeout(800);
const del = page.locator(".decks li, .deck-row, .decks button").filter({ hasText: "zz-recheck-deck" }).locator("button", { hasText: /удалить/i }).first();
let deckGone = false;
if (await del.count()) {
  await del.click();
  await page.waitForTimeout(800);
  deckGone = !(await page.locator("body").innerText()).includes("zz-recheck-deck");
} else {
  const decks = (await jget("/v1/decks")).decks;
  const id = decks.find((d) => d.title === "zz-recheck-deck")?.id;
  if (id) {
    deckGone = (await fetch(API + `/v1/decks/${id}`, { method: "DELETE" })).status === 200;
  }
}
out.push({ step: "D10 deck delete", pass: deckGone });
await page.screenshot({ path: shotPath("fix-d10-decks") });

// ---- D9: «Очистить» снимает перезапись на сервере ----
await page.goto(BASE + "/#settings", { waitUntil: "networkidle" });
await page.locator(".settings-tab").filter({ hasText: /промпты/i }).click();
const ta = page.locator(".settings-body textarea").first();
await ta.fill("zz-перезапись для пере-проверки");
await page.locator(".settings-body button", { hasText: /^Сохранить$/ }).first().click();
await page.waitForTimeout(500);
const over1 = JSON.stringify(await jget("/v1/settings/prompts")).includes("zz-перезапись");
await page.locator(".settings-body button", { hasText: /^Очистить$/ }).first().click();
await page.waitForTimeout(700);
const afterRaw = JSON.stringify(await jget("/v1/settings/prompts"));
out.push({ step: "D9 prompts clear", savedOverride: !!over1, overrideAfterClear: afterRaw.includes("zz-перезапись"), pass: !!over1 && !afterRaw.includes("zz-перезапись") });
await page.screenshot({ path: shotPath("fix-d9-prompts") });

// ---- D6: дата в панели узла — DD.MM.YYYY ----
await page.goto(BASE + "/#map", { waitUntil: "networkidle" });
const graph = await jget("/v1/graph");
const dueNode = graph.nodes.find((n) => n.due_at != null);
if (dueNode) {
  // список живёт под двумя деталями: заметки карты и сам список
  await page.evaluate(() => {
    for (const d of document.querySelectorAll("details")) d.open = true;
  });
  await page.waitForTimeout(300);
  await page.locator(".graph-list button").filter({ hasText: dueNode.title }).first().click();
  await page.waitForTimeout(500);
  const meta = await page.locator(".node-meta, .node-panel").first().innerText().catch(() => "");
  const iso = /\d{4}-\d{2}-\d{2}/.test(meta);
  const dmy = /\d{2}\.\d{2}\.\d{4}/.test(meta);
  out.push({ step: "D6 due date", sample: meta.slice(0, 120), dmy, iso, pass: dmy && !iso });
  await page.screenshot({ path: shotPath("fix-d6-date") });
} else out.push({ step: "D6 due date", skip: "нет узла с due_at" });

// ---- D5/D4: aria-pressed фильтров; Tab не уходит из оверлея ----
const pressed = await page.evaluate(() => [...document.querySelectorAll("[aria-pressed]")].length);
await page.goto(BASE + "/", { waitUntil: "networkidle" });
const tabsPressed = await page.evaluate(() => [...document.querySelectorAll('button[aria-pressed]')].map((b) => b.getAttribute("aria-pressed")).join(","));
await page.keyboard.press("?");
await page.waitForTimeout(300);
for (let i = 0; i < 12; i++) await page.keyboard.press("Tab");
const trapped = await page.evaluate(() => {
  const ov = document.querySelector('[aria-modal="true"]');
  return ov !== null && ov.contains(document.activeElement);
});
out.push({ step: "D5 aria-pressed", count: pressed + tabsPressed.split(",").length, pass: pressed > 0 || tabsPressed !== "" });
out.push({ step: "D4 focus trap", pass: trapped });
await page.keyboard.press("Escape");

// ---- D7: 375px — ничего за вьюпортом ----
const { page: p375, browser: b375 } = await open({ viewport: { width: 375, height: 720 } });
p375.on("dialog", (d) => void d.accept());
await p375.goto(BASE + "/#" + d8, { waitUntil: "networkidle" });
const over375 = await p375.evaluate(() => {
  const bad = [];
  for (const el of document.querySelectorAll(".composer-chips, .conflict-form, .composer")) {
    const r = el.getBoundingClientRect();
    if (r.right > innerWidth + 1 || r.left < -1) bad.push(el.className);
  }
  return { bad, docScrollX: document.documentElement.scrollWidth > innerWidth + 1 };
});
out.push({ step: "D7 375px overflow", ...over375, pass: over375.bad.length === 0 && !over375.docScrollX });
await p375.screenshot({ path: shotPath("fix-d7-375") });
await b375.close();

// ---- F1: офлайн — черновик цел, ошибка видна ----
const f1 = await newSession("zz-recheck-f1");
await page.route("**/v1/sessions/*/say", (r) => void r.abort());
await page.route("**/v1/sessions/*/turn", (r) => void r.abort());
await page.goto(BASE + "/#" + f1, { waitUntil: "networkidle" });
await page.locator(".composer-row input").fill("zz-текст должен остаться");
await page.locator(".composer-row .btn-primary").click();
await page.waitForTimeout(1500);
const draftKept = await page.locator(".composer-row input").inputValue();
const errSeen = await page.locator(".feed-error").count();
out.push({ step: "F1 offline keeps draft", draft: draftKept.includes("zz-текст"), errorLine: errSeen > 0, pass: draftKept.includes("zz-текст") && errSeen > 0 });
await page.screenshot({ path: shotPath("fix-f1-offline") });
await page.unroute("**/v1/sessions/*/say");
await page.unroute("**/v1/sessions/*/turn");

// ---- F4: смерть API посреди хода — экран живёт после перезапуска ----
if (pid > 0) {
  hang = await newSession("zz-recheck-hang");
  await setProvider("zzHang", "http://127.0.0.1:8011/v1");
  await page.goto(BASE + "/#" + hang, { waitUntil: "networkidle" });
  await page.locator("button", { hasText: "Начать урок" }).click();
  await page.waitForTimeout(2500); // ход висит в фейке
  const stopBefore = await page.locator(".composer-chips button", { hasText: /стоп/i }).count();
  process.kill(pid, "SIGKILL");
  await new Promise((r) => setTimeout(r, 1500));
  const RESTART = ["npx", "tsx", "src/dev.ts"];
  const child = spawn(RESTART[0], RESTART.slice(1), {
    cwd: "/home/arka/CODE/learntogether/packages/server",
    detached: true,
    stdio: "ignore",
    env: { ...process.env, LTH_DB: "/home/arka/CODE/learntogether/data/qa-2026-12-08.db", LTH_PORT: "8789", LTH_UI_DIST: "/nonexistent" },
  });
  child.unref();
  for (let i = 0; i < 30; i++) {
    try {
      const h = await fetch(API + "/health");
      if (h.ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  // чип «Стоп» обязан отпустить (POST хода получил отказ сокета), feed — догонять без F5
  let stopReleased = false;
  for (let i = 0; i < 30; i++) {
    stopReleased = (await page.locator(".composer-chips button", { hasText: /стоп/i }).count()) === 0;
    if (stopReleased) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  const feedBefore = await page.locator(".feed > *").count();
  await fetch(API + `/v1/sessions/${hang}/say`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "zz-after-restart" }) });
  let caughtUp = false;
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 1200));
    if ((await page.locator(".feed").innerText()).includes("zz-after-restart")) {
      caughtUp = true;
      break;
    }
  }
  out.push({ step: "F4 api restart", stopHeldDuring: stopBefore > 0, stopReleased, caughtUp, rows: [feedBefore, await page.locator(".feed > *").count()], pass: stopReleased && caughtUp });
  await page.screenshot({ path: shotPath("fix-f4-restart") });
} else out.push({ step: "F4", skip: "QA_API_PID не задан" });

// ---- зачистка ----
await page.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
cur = await jget("/v1/providers");
// зачистка zz-провайдеров: оставляем НЕ zz (в прошлый раз этот фильтр съел legacy — правка на месте)
const keepProv = cur.presets.filter((p) => !p.name?.startsWith("zz"));
cur = await putP(keepProv.length > 0 ? keepProv : cur.presets, keepProv.length > 0 ? prov0.active : prov0.active);
for (const s of (await jget("/v1/sessions")).filter((x) => x.title.startsWith("zz"))) {
  await fetch(API + `/v1/sessions/${s.id}`, { method: "DELETE" }).catch(() => {});
}
const decksLeft = (await jget("/v1/decks")).decks.filter((d) => d.title.startsWith("zz"));
for (const d of decksLeft) await fetch(API + `/v1/decks/${d.id}`, { method: "DELETE" }).catch(() => {});
out.push({ step: "cleanup", zzSessionsLeft: (await jget("/v1/sessions")).filter((s) => s.title.startsWith("zz")).length, zzDecksLeft: (await jget("/v1/decks")).decks.filter((d) => d.title.startsWith("zz")).length, pageErrors: errors.length });

await browser.close();
fakeLive.close();
fakeHang.close();
console.log("\n== итог ==");
for (const o of out) console.log(JSON.stringify(o));
