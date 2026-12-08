// 14d: reruns with exact labels — prompts flip, overrides add/remove/reset, themes export, broken import note.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
import { writeFileSync, readFileSync, mkdirSync, unlinkSync, existsSync } from "node:fs";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const dl = new URL("./downloads/", import.meta.url).pathname; mkdirSync(dl, { recursive: true });
const API = BASE.replace(":4200", ":8789");
const out = [];
const { browser, page, errors } = await open();
await page.goto(BASE + "/#settings", { waitUntil: "networkidle" });
await page.waitForTimeout(800);

// prompts flip
await page.locator(".settings-tab").filter({ hasText: /промпты/i }).click();
await page.waitForTimeout(700);
const ta = page.locator(".settings-body textarea").first();
await ta.evaluate((el) => { el.value = "zz-qa-переопределение"; el.dispatchEvent(new Event("input", { bubbles: true })); });
await page.locator('.settings-body button', { hasText: /^Сохранить$/ }).first().click();
await page.waitForTimeout(900);
let body = await page.locator(".settings-body").innerText();
out.push({ step: "prompts-override-label", overrides: (body.match(/перезапись/g) || []).length, saved: /сохранено/.test(body) });
await page.screenshot({ path: shotPath("prompts-override") });
await page.locator('.settings-body button', { hasText: /^Очистить$/ }).first().click();
await page.waitForTimeout(900);
body = await page.locator(".settings-body").innerText();
out.push({ step: "prompts-cleared", overrides: (body.match(/перезапись/g) || []).length, defaults: (body.match(/по умолчанию/g) || []).length });

// appearance overrides
await page.locator(".settings-tab").filter({ hasText: /внешний вид/i }).click();
await page.waitForTimeout(600);
const ov = page.locator("section,div").filter({ has: page.locator("h3", { hasText: /переопределения/i }) }).last();
const tok = ov.locator("select").first();
await tok.selectOption({ index: 2 }).catch(() => {});
await ov.locator("input[type=color]").fill("#ff0000");
await ov.locator("button", { hasText: /переопределить/i }).click();
await page.waitForTimeout(700);
let style = await page.evaluate(() => document.querySelector("style#lth-appearance")?.textContent ?? "(none)");
out.push({ step: "override-added", style: style.slice(0, 160) });
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(700);
await page.locator(".settings-tab").filter({ hasText: /внешний вид/i }).click();
await page.waitForTimeout(500);
style = await page.evaluate(() => document.querySelector("style#lth-appearance")?.textContent ?? "(none)");
out.push({ step: "override-persist", style: style.slice(0, 160) });
const ov2 = page.locator("section,div").filter({ has: page.locator("h3", { hasText: /переопределения/i }) }).last();
await ov2.locator("button", { hasText: /убрать/i }).first().click().catch(() => {});
await page.waitForTimeout(600);
out.push({ step: "override-remove", style: await page.evaluate(() => document.querySelector("style#lth-appearance")?.textContent?.slice(0, 120) ?? "(none)") });
// add again then reset-all
const tok3 = ov2.locator("select").first();
await tok3.selectOption({ index: 3 }).catch(() => {});
await ov2.locator("input[type=color]").fill("#00ff00");
await ov2.locator("button", { hasText: /переопределить/i }).click();
await page.waitForTimeout(500);
await ov2.locator("button", { hasText: /сбросить все/i }).click().catch(() => {});
await page.waitForTimeout(600);
out.push({ step: "override-reset", style: await page.evaluate(() => document.querySelector("style#lth-appearance")?.textContent?.slice(0, 120) ?? "(none)") });

// themes export label «Выгрузить темы»
const exp = page.locator('.settings-body button', { hasText: /выгрузить/i }).first();
if (await exp.count()) {
  const [dp] = await Promise.all([page.waitForEvent("download", { timeout: 8000 }).catch(() => null), exp.click()]);
  if (dp) { const p = dl + dp.suggestedFilename(); await dp.saveAs(p); const c = readFileSync(p, "utf8"); out.push({ step: "themes-export", name: dp.suggestedFilename(), valid: (() => { try { JSON.parse(c); return true; } catch { return false; } })(), hasZz: c.includes("zzQa") }); }
}
// broken json note text (exact)
writeFileSync("/tmp/zz-theme.json", "{ broken");
await page.locator('.settings-body input[type=file][aria-label]').last().setInputFiles("/tmp/zz-theme.json");
await page.waitForTimeout(1400);
out.push({ step: "broken-note", note: await page.locator(".plugins-note, .plugins-section .state-error, .state-error").first().innerText().catch(() => null), bodyHas: (await page.locator(".settings-body").innerText()).split("\n").filter((l) => /ошибк|не |битый|json/i.test(l)).slice(0, 3) });
await page.screenshot({ path: shotPath("themes-broken-note") });
// non-token: exact server phrase
writeFileSync("/tmp/zz-theme2.json", JSON.stringify({ name: "zzQaBad", tokens: { "not-a-token": "x" } }));
await page.locator('.settings-body input[type=file][aria-label]').last().setInputFiles("/tmp/zz-theme2.json");
await page.waitForTimeout(1400);
out.push({ step: "nontoken-note", lines: (await page.locator(".settings-body").innerText()).split("\n").filter((l) => /токен|не |пресет/i.test(l)).slice(0, 4) });

// cleanup zz themes via API
const th = await (await fetch(API + "/v1/settings/themes")).json();
await fetch(API + "/v1/settings/themes", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ presets: th.presets.filter((p) => !p.name.startsWith("zzQa")) }) });
out.push({ step: "themes-cleaned", left: (await (await fetch(API + "/v1/settings/themes")).json()).presets.map((p) => p.name) });
console.log(JSON.stringify(out, null, 1).slice(0, 4500));
console.log("ERRORS:", [...new Set(errors)].slice(0, 5).join("\n"));
await browser.close();
["/tmp/zz-theme.json", "/tmp/zz-theme2.json"].forEach((f) => existsSync(f) && unlinkSync(f));
