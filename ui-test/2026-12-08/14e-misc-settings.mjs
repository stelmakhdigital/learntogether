// 14e: FSRS, dictation, plugins, jobs, data (version/export/import dry+apply+repeat+newer schema), updates in data pane.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
import { writeFileSync, readFileSync, existsSync, unlinkSync, mkdirSync, readdirSync } from "node:fs";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const dl = new URL("./downloads/", import.meta.url).pathname; mkdirSync(dl, { recursive: true });
const API = BASE.replace(":4200", ":8789");
const out = [];
const { browser, page, errors, net } = await open();
await page.goto(BASE + "/#settings", { waitUntil: "networkidle" });
await page.waitForTimeout(800);

// ---- FSRS
await page.locator(".settings-tab").filter({ hasText: /повторени/i }).nth(1).click().catch(async () => { await page.locator(".settings-tab", { hasText: "Повторения" }).last().click(); });
await page.waitForTimeout(700);
const fsrsText0 = await page.locator(".settings-body").innerText();
out.push({ step: "fsrs-initial", retention: (fsrsText0.match(/\d+%/) || [null])[0], sliders: await page.locator(".settings-body input[type=range]").count(), stepsInputs: await page.locator(".settings-body input[type=text], .settings-body input:not([type])").count() });
// junk into steps + out-of-range retention
const txts = page.locator('.settings-body input:not([type=range]):not([type=hidden])');
const nT = await txts.count();
if (nT) {
  await txts.nth(0).fill("a, -1, 0, 9999, 5, 7, 9, 11");
  await txts.nth(1).fill("-3").catch(() => {});
}
const rng = page.locator(".settings-body input[type=range]").first();
if (await rng.count()) await rng.evaluate((el) => { el.value = "200"; el.dispatchEvent(new Event("input", { bubbles: true })); });
await page.locator('.settings-body button', { hasText: /сохранить/i }).first().click();
await page.waitForTimeout(1200);
out.push({ step: "fsrs-sanitized", body: await page.locator(".settings-body").innerText().then((t) => t.split("\n").filter((l) => /шаг|удержан|час|сохранен|%/i.test(l)).slice(0, 8)) });
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(800);
await page.locator('.settings-tab', { hasText: "Повторения" }).last().click();
await page.waitForTimeout(600);
out.push({ step: "fsrs-after-f5", body: await page.locator(".settings-body").innerText().then((t) => t.split("\n").filter((l) => /шаг|удержан|час|%/i.test(l)).slice(0, 8)) });
const fsrsApi = await (await fetch(API + "/v1/settings/fsrs")).json().catch(() => null);
out.push({ step: "fsrs-server", fsrsApi });

// ---- Dictation
await page.locator('.settings-tab', { hasText: "Диктовка" }).click();
await page.waitForTimeout(600);
const dInp = page.locator('.settings-body input:not([type=range])');
await dInp.nth(0).fill("http://127.0.0.1:9998/v1");
await dInp.nth(1).fill("whisper-zz");
await dInp.nth(2).fill("zz-qa-key").catch(() => {});
await page.locator('.settings-body button', { hasText: /сохранить/i }).first().click();
await page.waitForTimeout(1000);
out.push({ step: "dictation-saved", note: await page.locator(".settings-body").innerText().then((t) => (t.split("\n").find((l) => /сохранен|задан|ошибк/i.test(l)) ?? null)) });
// chip appears in lesson?
const ses = await (await fetch(API + "/v1/sessions")).json();
await page.goto(BASE + "/#" + ses[0].id, { waitUntil: "networkidle" });
await page.waitForTimeout(900);
out.push({ step: "dict-button-lesson", has: await page.locator('.composer-chips button', { hasText: /диктов/i }).count() });
// remove config
await page.goto(BASE + "/#settings", { waitUntil: "networkidle" });
await page.locator('.settings-tab', { hasText: "Диктовка" }).click();
await page.waitForTimeout(500);
const rm = page.locator('.settings-body button', { hasText: /удалить|очистить/i }).first();
if (await rm.count()) { await rm.click(); await page.waitForTimeout(900); }
await page.goto(BASE + "/#" + ses[0].id, { waitUntil: "networkidle" });
await page.waitForTimeout(800);
out.push({ step: "dict-button-gone", has: await page.locator('.composer-chips button', { hasText: /диктов/i }).count() });

// ---- Plugins
await page.locator(".settings-tab").filter({ hasText: /плагины/i }).click();
await page.waitForTimeout(700);
const urlInp = page.locator('.settings-body input[type=text], .settings-body input:not([type])').first();
const instBtn = page.locator('.settings-body button', { hasText: /установить|поставить/i }).first();
out.push({ step: "plugins-empty-url-disabled", disabled: await instBtn.isDisabled().catch(() => "n/a"), trustLine: await page.locator(".settings-body").innerText().then((t) => (t.split("\n").find((l) => /довер|возможност|каталог/i.test(l)) ?? null)?.slice(0, 90)) });
await urlInp.fill("https://invalid.example.invalid/nope.git");
await instBtn.click();
await page.waitForTimeout(8000);
out.push({ step: "plugins-bad-url", note: await page.locator(".plugins-note, .settings-body").innerText().then((t) => (t.split("\n").find((l) => /не |ошибк|не удалось|git/i.test(l)) ?? null)?.slice(0, 140)) });
await page.screenshot({ path: shotPath("plugins-bad-url") });
// busy double click: re-click while busy? quick: fire two clicks with junk url fresh
await urlInp.fill("ftp://x"); await instBtn.click(); await instBtn.click().catch(() => {});
await page.waitForTimeout(4000);
out.push({ step: "plugins-double", reqs: net.filter((n) => n.path.includes("plugins/install")).length });

// ---- Jobs panel (settings): does it self-poll?
await page.locator('.settings-tab', { hasText: "Фоновые работы" }).click();
await page.waitForTimeout(600);
const jn = net.length;
await page.waitForTimeout(12000);
out.push({ step: "jobs-no-timer", jobsReqsIn12s: net.slice(jn).filter((n) => n.path.includes("/jobs")).length, text: await page.locator(".settings-body").innerText().then((t) => t.slice(0, 300)) });
const refreshBtn = page.locator('.settings-body button', { hasText: /обновить/i }).first();
if (await refreshBtn.count()) { const n1 = net.length; await refreshBtn.click(); await page.waitForTimeout(1000); out.push({ step: "jobs-refresh", reqs: net.slice(n1).filter((n) => n.path.includes("jobs")).length }); }
await page.screenshot({ path: shotPath("settings-jobs") });

// ---- Data: version, export, import cases
await page.locator('.settings-tab', { hasText: "Данные" }).click();
await page.waitForTimeout(700);
const health = await (await fetch(API + "/health")).json();
const dText = await page.locator(".settings-body").innerText();
out.push({ step: "data-version", shown: (dText.match(/версия[^\n]*|0\.\d+\.\d+|схем[^\n]*/gi) || []).slice(0, 4), health });
// export
const exp = page.locator('.settings-body button', { hasText: /выгрузить|экспорт|вывести/i }).first();
const [dp] = await Promise.all([page.waitForEvent("download", { timeout: 8000 }).catch(() => null), exp.click()]);
let dump = null;
if (dp) { const p = dl + dp.suggestedFilename(); await dp.saveAs(p); dump = readFileSync(p, "utf8"); out.push({ step: "export", name: dp.suggestedFilename(), hasApiKey: /apiKey|provider\.key/.test(dump), tables: Object.keys(JSON.parse(dump)).slice(0, 12) }); }
else out.push({ step: "export", note: "no download", btn: await exp.innerText().catch(() => null) });
// updates section (in data pane): label + disabled + feed
const updInp = page.locator("label").filter({ hasText: /адрес списка обновлений/i }).locator("input");
const upBtn = page.locator('button', { hasText: /проверить обновления/i });
out.push({ step: "updates-disabled-empty", disabled: await upBtn.isDisabled() });
await updInp.fill("http://127.0.0.1:9998/nope.json");
await upBtn.click();
await page.waitForTimeout(2000);
out.push({ step: "updates-unreachable", msg: await page.locator(".settings-body").innerText().then((t) => (t.split("\n").find((l) => /не |ошибк|не достуч|не удал/i.test(l)) ?? null)?.slice(0, 100)) });
writeFileSync("/tmp/zz-feed.json", JSON.stringify({ version: "9.9.9" }));
const { spawn } = await import("node:child_process");
const srv = spawn("python3", ["-m", "http.server", "8899", "--directory", "/tmp"], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 600));
await updInp.fill("http://127.0.0.1:8899/zz-feed.json");
await upBtn.click();
await page.waitForTimeout(2000);
out.push({ step: "updates-found", msg: await page.locator(".settings-body").innerText().then((t) => (t.split("\n").find((l) => /9\.9\.9|новая|актуаль/i.test(l)) ?? null)?.slice(0, 120)), stored: await page.evaluate(() => localStorage.getItem("lth.updateFeed")) });
srv.kill();
console.log(JSON.stringify(out, null, 1).slice(0, 7000));
console.log("ERRORS:", [...new Set(errors)].slice(0, 6).join("\n"));
await browser.close();
existsSync("/tmp/zz-feed.json") && unlinkSync("/tmp/zz-feed.json");
