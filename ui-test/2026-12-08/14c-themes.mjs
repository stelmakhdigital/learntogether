// 14c: themes (correct shapes, broken note text, non-token, dup, export, delete, selector),
// token override via UI, outbound source row, prompts labels flip.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
import { writeFileSync, readFileSync, existsSync, unlinkSync, mkdirSync } from "node:fs";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const dl = new URL("./downloads/", import.meta.url).pathname; mkdirSync(dl, { recursive: true });
const out = [];
const { browser, page, errors } = await open();
const fileInp = () => page.locator('.settings-body input[type=file][aria-label]').last();
async function importFile(jsonText, tag) {
  writeFileSync("/tmp/zz-theme.json", jsonText);
  await fileInp().setInputFiles("/tmp/zz-theme.json");
  await page.waitForTimeout(1600);
  const note = await page.locator(".settings-body").innerText().then((t) => (t.match(/plugins-note|state/), t.split("\n").find((l) => /тема|пресет|похож|проверк|не /i.test(l)) ?? null));
  const list = await page.$$eval(".plugin-list li", (ls) => ls.map((l) => l.textContent.trim().slice(0, 40)));
  out.push({ step: "import-" + tag, note: note?.slice(0, 90), list: list.slice(0, 6) });
}
await page.goto(BASE + "/#settings", { waitUntil: "networkidle" });
await page.waitForTimeout(800);
await page.locator(".settings-tab").filter({ hasText: /внешний вид/i }).click();
await page.waitForTimeout(600);
await importFile(JSON.stringify({ name: "zzQaObj", tokens: { "--bg": "#101010", "--ink": "#eeeeee" } }), "single-object");
await importFile(JSON.stringify([{ name: "zzQaArr", tokens: { "--bg": "#000000", "--ink": "#ffffff" } }]), "array");
await importFile(JSON.stringify({ presets: [{ name: "zzQaList", tokens: { "--bg": "#123456", "--ink": "#abcdef" } }] }), "presets-key");
await importFile("{ broken", "broken-json");
await importFile(JSON.stringify({ name: "zzQaBad", tokens: { "not-a-token": "x", onclick: "alert(1)" } }), "non-token");
await importFile(JSON.stringify({ name: "zzQaObj", tokens: { "--bg": "#010203", "--ink": "#fafafa" } }), "dup-overwrite");
await page.screenshot({ path: shotPath("themes-after-import") });
const drawerOpts = await page.evaluate(() => [...document.querySelectorAll("select")].flatMap((s) => [...s.options].map((o) => o.textContent.trim())));
out.push({ step: "drawer-selector", zz: drawerOpts.filter((t) => /zzQa/i.test(t)) });
// pick custom theme from drawer, check style applied
await page.evaluate(() => { const s = [...document.querySelectorAll("select")].find((x) => [...x.options].some((o) => o.textContent.includes("zzQa"))); s.value = [...s.options].find((o) => o.textContent.includes("zzQaObj")).value; s.dispatchEvent(new Event("change", { bubbles: true })); });
await page.waitForTimeout(800);
out.push({ step: "custom-applied", dataTheme: await page.evaluate(() => document.documentElement.dataset.theme), bg: await page.evaluate(() => getComputedStyle(document.body).backgroundColor) });
// export
const exp = page.locator('.settings-body button', { hasText: /экспорт/i }).first();
if (await exp.count()) {
  const [dp] = await Promise.all([page.waitForEvent("download", { timeout: 8000 }).catch(() => null), exp.click()]);
  if (dp) { const p = dl + dp.suggestedFilename(); await dp.saveAs(p); out.push({ step: "export", name: dp.suggestedFilename(), hasObj: readFileSync(p, "utf8").includes("zzQaObj") }); }
}
// delete one theme from the list
await page.locator(".plugin-list li").filter({ hasText: "zzQaObj" }).locator("button").click();
await page.waitForTimeout(1200);
out.push({ step: "deleted", list: await page.$$eval(".plugin-list li", (ls) => ls.map((l) => l.textContent.trim().slice(0, 30))) });
// token override via UI: pick token, color, expect style tag contains token:value; junk localStorage still excluded
await page.locator(".settings-body label").filter({ hasText: /токен|token/i }).locator("select").first().selectOption({ index: 1 }).catch(() => {});
await page.locator(".settings-body input[type=color]").first().fill("#123456").catch(() => {});
const addO = page.locator(".settings-body button", { hasText: /добавить|оверрайд|override/i }).first();
if (await addO.count()) await addO.click();
await page.waitForTimeout(700);
out.push({ step: "ui-override", style: await page.evaluate(() => document.querySelector("style#lth-appearance")?.textContent?.slice(0, 160) ?? "(none)") });
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(700);
out.push({ step: "ui-override-persist", style: await page.evaluate(() => document.querySelector("style#lth-appearance")?.textContent?.slice(0, 160) ?? "(none)") });
// reset overrides (кнопка сбросить?)
const rst = page.locator('.settings-body button', { hasText: /сброс/i }).first();
if (await rst.count()) { await rst.click(); await page.waitForTimeout(600); }

// outbound source row (full text)
await page.locator(".settings-tab").filter({ hasText: /что уходит/i }).click();
await page.waitForTimeout(800);
const obText = await page.locator(".outbound").innerText();
out.push({ step: "outbound-source", tail: obText.slice(-400) });
await page.screenshot({ path: shotPath("outbound-full") });

// prompts label flip (read exact state lines)
await page.locator(".settings-tab").filter({ hasText: /промпты/i }).click();
await page.waitForTimeout(700);
const before = await page.locator(".settings-body").innerText();
const ta = page.locator(".settings-body textarea").first();
await ta.evaluate((el) => { el.value = "zz-qa-переопределение"; el.dispatchEvent(new Event("input", { bubbles: true })); });
await page.locator('.settings-body button', { hasText: /сохранить/i }).first().click();
await page.waitForTimeout(900);
const after = await page.locator(".settings-body").innerText();
out.push({ step: "prompts-flip", beforeDefault: (before.match(/по умолчанию/g) || []).length, afterOver: (after.match(/переопределен/g) || []).length, savedNote: (after.split("\n").find((l) => /сохранен|изменен/i.test(l)) ?? null) });
await page.locator('.settings-body button', { hasText: /очистить/i }).first().click();
await page.waitForTimeout(900);
const cleared = await page.locator(".settings-body").innerText();
out.push({ step: "prompts-clear", defaultCount: (cleared.match(/по умолчанию/g) || []).length, clearBtnNow: await page.locator('.settings-body button', { hasText: /очистить/i }).count() });
console.log(JSON.stringify(out, null, 1).slice(0, 6000));
console.log("ERRORS:", [...new Set(errors)].slice(0, 5).join("\n"));
await browser.close();
existsSync("/tmp/zz-theme.json") && unlinkSync("/tmp/zz-theme.json");
