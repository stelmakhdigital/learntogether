// 14f: fsrs sanitize, plugins, jobs, data (version/export/updates) — dictation done separately.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
import { writeFileSync, readFileSync, existsSync, unlinkSync, mkdirSync } from "node:fs";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const dl = new URL("./downloads/", import.meta.url).pathname; mkdirSync(dl, { recursive: true });
const API = BASE.replace(":4200", ":8789");
const out = [];
const { browser, page, errors, net } = await open();
await page.goto(BASE + "/#settings", { waitUntil: "networkidle" });
await page.waitForTimeout(800);

// dictation chip in lesson (config currently set via API)
const ses = await (await fetch(API + "/v1/sessions")).json();
await page.goto(BASE + "/#" + ses[0].id, { waitUntil: "networkidle" });
await page.waitForTimeout(900);
out.push({ step: "dict-chip", has: await page.locator('.composer-chips button, .btn-ghost').filter({ hasText: /диктов/i }).count() });
await page.screenshot({ path: shotPath("dict-chip.png") });
// remove dictation config: empty base
const rem = await (await fetch(API + "/v1/settings/dictation", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ base: "", model: "", apiKey: "" }) })).text();
out.push({ step: "dict-remove-api", rem: rem.slice(0, 50) });
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(800);
out.push({ step: "dict-chip-gone", has: await page.locator('.composer-chips button, .btn-ghost').filter({ hasText: /диктов/i }).count() });

// FSRS
await page.goto(BASE + "/#settings", { waitUntil: "networkidle" });
await page.locator('.settings-tab', { hasText: "Повторения" }).last().click();
await page.waitForTimeout(700);
const rng = page.locator(".settings-body input[type=range]").first();
if (await rng.count()) await rng.evaluate((el) => { el.value = "200"; el.dispatchEvent(new Event("input", { bubbles: true })); });
const steps = page.locator('.settings-body input[type=text]');
out.push({ step: "fsrs-inputs", ranges: await page.locator(".settings-body input[type=range]").count(), texts: await steps.count(), labels: await page.locator(".settings-body label").allInnerTexts().then((ls) => ls.map((l) => l.replace(/\n/g, " ").slice(0, 40)).slice(0, 8)) });
if (await steps.count()) await steps.first().fill("a, -1, 0, 9999, 5");
const sv = page.locator('.settings-body button', { hasText: /сохранить/i }).first();
if (await sv.isEnabled().catch(() => false)) { await sv.click(); await page.waitForTimeout(1200); }
out.push({ step: "fsrs-after-save", lines: (await page.locator(".settings-body").innerText()).split("\n").filter((l) => /шаг|удержан|час|сохранен|%/i.test(l)).slice(0, 8) });
await page.reload({ waitUntil: "networkidle" });
await page.locator('.settings-tab', { hasText: "Повторения" }).last().click();
await page.waitForTimeout(600);
out.push({ step: "fsrs-after-f5", lines: (await page.locator(".settings-body").innerText()).split("\n").filter((l) => /шаг|удержан|%/i.test(l)).slice(0, 6), api: await (await fetch(API + "/v1/settings/fsrs")).text().catch(() => null) });

// Plugins
await page.locator('.settings-tab', { hasText: "Плагины" }).click();
await page.waitForTimeout(600);
out.push({ step: "plugins-panel", text: (await page.locator(".settings-body").innerText()).slice(0, 350) });
const urlInp = page.locator('.settings-body input[type=text]').first();
const instBtn = page.locator('.settings-body button', { hasText: /установить|поставить/i }).first();
out.push({ step: "plugins-install-empty-disabled", disabled: await instBtn.isDisabled().catch(() => "no-btn") });
if (await instBtn.count() && (await instBtn.isEnabled().catch(() => false))) {
  await urlInp.fill("https://nope.invalid/x.git");
  await instBtn.click();
  await page.waitForTimeout(9000);
  out.push({ step: "plugins-bad-url", note: (await page.locator(".settings-body").innerText()).split("\n").filter((l) => /не |ошибк|git|не удалось/i.test(l)).slice(0, 3) });
  await page.screenshot({ path: shotPath("plugins-bad-url") });
}

// Jobs panel: no self-poll, refresh works
await page.locator('.settings-tab', { hasText: "Фоновые работы" }).click();
await page.waitForTimeout(800);
const n0 = net.length;
await page.waitForTimeout(12000);
out.push({ step: "jobs-polling-12s", reqs: net.slice(n0).filter((n) => n.path.includes("jobs")).length, head: (await page.locator(".settings-body").innerText()).slice(0, 260) });
const rb = page.locator('.settings-body button', { hasText: /обновить/i }).first();
if (await rb.count()) { const n1 = net.length; await rb.click(); await page.waitForTimeout(1000); out.push({ step: "jobs-refresh", reqs: net.slice(n1).filter((n) => n.path.includes("jobs")).length }); }
await page.screenshot({ path: shotPath("settings-jobs") });

// Data pane
await page.locator('.settings-tab', { hasText: "Данные" }).click();
await page.waitForTimeout(700);
const health = await (await fetch(API + "/health")).json();
out.push({ step: "data-head", text: (await page.locator(".settings-body").innerText()).slice(0, 420), health });
const exp = page.locator('.settings-body button', { hasText: /выгрузить|экспорт/i }).first();
const [dp] = await Promise.all([page.waitForEvent("download", { timeout: 8000 }).catch(() => null), exp.click()]);
if (dp) {
  const p = dl + dp.suggestedFilename(); await dp.saveAs(p);
  const raw = readFileSync(p, "utf8"); const obj = JSON.parse(raw);
  out.push({ step: "export", name: dp.suggestedFilename(), size: raw.length, tables: Object.keys(obj), leak: /apiKey|zz-qa-key/.test(raw) });
  writeFileSync("/tmp/zz-export.json", raw);
}
console.log(JSON.stringify(out, null, 1).slice(0, 6500));
console.log("ERRORS:", [...new Set(errors)].slice(0, 6).join("\n"));
await browser.close();
