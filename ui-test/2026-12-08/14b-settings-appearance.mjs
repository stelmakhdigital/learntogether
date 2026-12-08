// 14b: «Что уходит» (rows incl zeros, — for 0 chars, totals, source; compare vs real turn body),
// «Внешний вид» (looks, theme cards, zoom, token overrides incl junk in localStorage, custom themes import/export/delete, F5),
// «Промпты» (labels, maxLength, save/clear, default view).
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
import { writeFileSync, readFileSync, existsSync, unlinkSync } from "node:fs";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const dl = new URL("./downloads/", import.meta.url).pathname;
import { mkdirSync } from "node:fs";
mkdirSync(dl, { recursive: true });
const out = [];
const { browser, page, errors } = await open();

// ---- Outbound
await page.goto(BASE + "/#settings", { waitUntil: "networkidle" });
await page.waitForTimeout(800);
await page.locator(".settings-tab").filter({ hasText: /что уходит/i }).click();
await page.waitForTimeout(900);
await page.screenshot({ path: shotPath("settings-outbound") });
const ob = await page.locator(".settings-body").innerText();
out.push({ step: "outbound", rowsZero: /протокол|цель|карта|фрагмент|метод/.test(ob), dash: /[—–]\s*$/m.test(ob) || ob.includes(" — "), lessonNamed: (ob.match(/[^\n]*zz-qa[^\n]*|[^\n]*Слайсы[^\n]*/) || [null])[0]?.slice(0, 60), hasSource: /источник|откуда/i.test(ob) });
// pick the live lesson and capture its outbound plan; then compare with actual /turn body size via API? just capture table
const sel = page.locator(".settings-body select");
if (await sel.count()) {
  const opts = await sel.first().locator("option").allTextContents();
  const live = opts.findIndex((o) => o.includes("zz-qa-живой"));
  if (live >= 0) {
    await sel.first().selectOption({ index: live });
    await page.waitForTimeout(1200);
    out.push({ step: "outbound-live", text: await page.locator(".settings-body").innerText().then((t) => t.slice(0, 700)) });
    await page.screenshot({ path: shotPath("settings-outbound-live") });
  }
}

// ---- Appearance
await page.locator(".settings-tab").filter({ hasText: /внешний вид/i }).click();
await page.waitForTimeout(800);
out.push({ step: "looks-buttons", pressed: await page.$$eval('.settings-body [aria-pressed="true"]', (e) => e.map((x) => x.textContent.trim())) });
// zoom slider bounds
const zoom = page.locator('.settings-body input[type=range]').first();
out.push({ step: "zoom-bounds", min: await zoom.getAttribute("min"), max: await zoom.getAttribute("max") });
// token override: junk in localStorage must not enter <style id="lth-appearance">
await page.evaluate(() => localStorage.setItem("lth.appearance", JSON.stringify({ overrides: { "--bg": "red", "--evil": "url(javascript:alert(1))" } })));
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(900);
const styleTag = await page.evaluate(() => document.querySelector("style#lth-appearance")?.textContent ?? "(none)");
out.push({ step: "appearance-junk-css", hasRed: /red/i.test(styleTag), hasEvil: /evil/i.test(styleTag), sample: styleTag.slice(0, 120) });
await page.screenshot({ path: shotPath("settings-appearance-junk") });
// reset junk, add a legit override via UI if the control exists
await page.evaluate(() => localStorage.removeItem("lth.appearance"));
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(800);
await page.locator(".settings-tab").filter({ hasText: /внешний вид/i }).click();
await page.waitForTimeout(500);
out.push({ step: "override-controls", selects: await page.locator('.settings-body select').count(), colors: await page.locator('.settings-body input[type=color]').count(), addBtn: await page.locator('.settings-body button', { hasText: /добавить/i }).count() });
// custom theme import: object / array / presets / broken / non-token / dup
async function importTheme(jsonText, tag) {
  writeFileSync("/tmp/zz-theme.json", jsonText);
  await page.locator('.settings-body input[type=file]').last().setInputFiles("/tmp/zz-theme.json");
  await page.waitForTimeout(1500);
  const note = await page.locator(".settings-body").innerText().then((t) => (t.match(/[^\n]*(не прошла|сохранена|тема|пресет)[^\n]*/i) || [null])[0]);
  const sel = await page.evaluate(() => [...document.querySelectorAll(".tool-select")].flatMap((s) => [...s.options].map((o) => o.value)));
  out.push({ step: "theme-" + tag, note: note?.slice(0, 80), presets: sel.filter((v) => v.startsWith("zz-qa")) });
}
const goodTheme = JSON.stringify({ zzQaTheme1: { "--bg": "#101010", "--ink": "#eeeeee" } });
await importTheme(goodTheme, "object");
await importTheme(JSON.stringify([{ zzQaArr: { "--bg": "#000000", "--ink": "#ffffff" } }]), "array");
await importTheme(JSON.stringify({ presets: [{ name: "zzQaListed", tokens: { "--bg": "#123456", "--ink": "#abcdef" } }] }), "presets-list");
await importTheme("{ broken", "broken");
await importTheme(JSON.stringify({ zzQaBad: { "not-a-token": "x", onclick: "alert(1)" } }), "non-token");
await importTheme(goodTheme, "dup-overwrite");
// theme appears in drawer selector?
const drawerThemes = await page.evaluate(() => [...document.querySelectorAll("select")].flatMap((s) => [...s.options].map((o) => o.textContent.trim())));
out.push({ step: "theme-selector", zz: drawerThemes.filter((t) => /zz/i.test(t)) });
await page.screenshot({ path: shotPath("settings-themes") });
// export file: press export button, download event
const exportBtn = page.locator('.settings-body button', { hasText: /экспорт/i }).first();
if (await exportBtn.count()) {
  const [dp] = await Promise.all([page.waitForEvent("download", { timeout: 8000 }).catch(() => null), exportBtn.click()]);
  if (dp) { const p = dl + dp.suggestedFilename(); await dp.saveAs(p); out.push({ step: "theme-export", file: dp.suggestedFilename(), hasGood: readFileSync(p, "utf8").includes("#101010") }); }
  else out.push({ step: "theme-export", note: "no download" });
}
// delete theme via UI
const delTheme = page.locator('.settings-body button', { hasText: /удалить/i }).first();
out.push({ step: "theme-delete-btn", has: await delTheme.count() });
// F5 persistence of appearance
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(700);
out.push({ step: "appearance-persist", ls: await page.evaluate(() => ({ look: localStorage.getItem("lth.look"), theme: localStorage.getItem("lth.theme"), app: !!localStorage.getItem("lth.appearance") })) });

// ---- Prompts
await page.locator(".settings-tab").filter({ hasText: /промпты/i }).click();
await page.waitForTimeout(800);
const roles = await page.$$eval(".settings-body textarea", (t) => t.map((x) => ({ max: x.maxLength, val: x.value.slice(0, 20) })));
out.push({ step: "prompts", textareas: roles.length, maxLength: roles.map((r) => r.max).slice(0, 3), labels: await page.locator(".settings-body").innerText().then((t) => (t.match(/переопределен[^\n]*|по умолчанию/g) || []).slice(0, 4)) });
// edit one, save, label flips; clear returns to default; default view in details
const ta = page.locator(".settings-body textarea").first();
await ta.evaluate((el) => { el.value = "zz-qa-переопределение промпта"; el.dispatchEvent(new Event("input", { bubbles: true })); });
const saveBtn = page.locator('.settings-body button', { hasText: /сохранить/i }).first();
await saveBtn.click();
await page.waitForTimeout(1000);
out.push({ step: "prompts-saved", label: await page.locator(".settings-body").innerText().then((t) => (t.match(/переопределен[^\n]*/) || [null])[0]?.slice(0, 40)), clearBtn: await page.locator('.settings-body button', { hasText: /очистить/i }).first().count() });
await page.screenshot({ path: shotPath("settings-prompts") });
// details of default
const det = page.locator(".settings-body details").first();
if (await det.count()) { await det.locator("summary").click(); out.push({ step: "prompt-default-view", has: (await det.innerText()).length > 20 }); }
// cleanup: clear the override
await page.locator('.settings-body button', { hasText: /очистить/i }).first().click().catch(() => {});
await page.waitForTimeout(800);
out.push({ step: "prompts-cleared", label: await page.locator(".settings-body").innerText().then((t) => (t.match(/по умолчанию/g) || []).length) });
console.log(JSON.stringify(out, null, 1).slice(0, 6000));
console.log("ERRORS:", [...new Set(errors)].slice(0, 5).join("\n"));
await browser.close();
["/tmp/zz-theme.json"].forEach((f) => existsSync(f) && unlinkSync(f));
