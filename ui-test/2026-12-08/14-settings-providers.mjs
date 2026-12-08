// 14a: settings — nav, endpoints CRUD/validation, key never on wire, delete preset kills key,
// privacy lists vs wire, updates panel (feed via local http server).
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
import { writeFileSync, unlinkSync } from "node:fs";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const API = BASE.replace(":4200", ":8789");
const out = [];
const { browser, page, errors, net } = await open();

await page.goto(BASE + "/#settings", { waitUntil: "networkidle" });
await page.waitForTimeout(1000);
out.push({ step: "nav-default", current: await page.locator(".settings-tab.active").innerText(), ariaCurrent: await page.locator(".settings-tab[aria-current]").count() });

// ---- Endpoints ----
const nKey = net.length;
out.push({ step: "presets-list", radios: await page.locator('.presets input[type=radio], [class*=preset] input[type=radio]').count(), text: await page.locator(".settings-body").innerText().then((t) => t.slice(0, 300)) });
// add preset with only base+model? validation first: open form, submit empty
await page.locator("button.preset-add").click();
await page.waitForTimeout(400);
const form = page.locator("form.preset-form");
await form.locator('button[type=submit]').click().catch(() => {});
await page.waitForTimeout(400);
out.push({ step: "form-required", note: await page.locator(".settings-body").innerText().then((t) => (t.match(/[^\n]*(заполн|обязател|required)[^\n]*/i) || [null])[0]), formStill: await form.count(), url: page.url() });
// fill junk address
await form.locator("label").filter({ hasText: /адрес|base/i }).locator("input").fill("ftp://bad");
await form.getByRole("textbox", { name: "Модель", exact: true }).fill("m1");
await form.locator("label").filter({ hasText: /имя|названи/i }).locator("input").fill("zz-qa-bad");
await form.locator('button[type=submit]').click();
await page.waitForTimeout(800);
out.push({ step: "addr-junk", note: await page.locator(".settings-body").innerText().then((t) => (t.match(/[^\n]*(адрес|base|схем)[^\n]*/i) || [null])[0]) });
// valid preset, empty name => model used
await form.locator("label").filter({ hasText: /адрес|base/i }).locator("input").fill("http://127.0.0.1:9999/v1");
await form.getByRole("textbox", { name: "Модель", exact: true }).fill("zz-qa-model");
await form.locator("label").filter({ hasText: /имя|названи/i }).locator("input").fill("");
await await form.locator('input[type=number]').first().fill("-5").catch(() => {});
await form.locator('button[type=submit]').click();
await page.waitForTimeout(900);
let presets = await (await fetch(API + "/v1/providers")).json();
out.push({ step: "preset-created", names: presets.presets.map((p) => p.name), keyFieldsInGet: JSON.stringify(presets).includes("apiKey") });
// key round-trip: edit preset, set key, save, ensure PUT/GET do not carry the key value
await page.locator("form.preset-form button", { hasText: /отмен/i }).click().catch(()=>{}); const editBtn = page.locator("button", { hasText: /править|изменить/i }).last();
await editBtn.click();
await page.waitForTimeout(400);
const keyInput = form.locator('input[type=password]');
await keyInput.fill("zz-qa-secret-key");
const nPut = net.length;
await form.locator('button[type=submit]').click();
await page.waitForTimeout(800);
const putBodies = [];
await page.waitForTimeout(200);
out.push({ step: "key-save-reqs", reqs: net.slice(nPut).filter((n) => n.method !== "GET").map((n) => `${n.method} ${n.path}`) });
const getWire = await (await fetch(API + "/v1/settings/provider")).text();
out.push({ step: "key-never-on-wire", leak: getWire.includes("zz-qa-secret-key") });
// empty key edit does not wipe: read DB presence via UI label «ключ задан»
// price <0 check
// remove the junk+model presets back down; first check delete disabled with <2? (we have 3)
// preset limit: fill up to 12 via API? do via UI once, rest direct (record method)
for (let i = 0; i < 12; i++) {
  const r = await fetch(API + "/v1/providers", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ presets: (await (await fetch(API + "/v1/providers")).json()).presets.concat([{ id: "zzqap" + i, name: "zz-qa-p" + i, base: "http://127.0.0.1:9999/v1", model: "m", cheap: "", priceIn: 0, priceOut: 0 }]) }) });
  if (r.status !== 200) { out.push({ step: "preset-limit-at", i, status: r.status, body: await r.text() }); break; }
}
const lim = await (await fetch(API + "/v1/providers")).json();
out.push({ step: "preset-cap", count: lim.presets.length });
// UI shows? reload & see delete enabled with >=2; then trim to 1 and check disabled + reason
// restore original single preset via API
const orig = lim.presets.filter((p) => !p.name.startsWith("zz-qa-"));
await fetch(API + "/v1/providers", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ presets: orig.map((p) => ({ id: p.id, name: p.name, base: p.base, model: p.model, cheap: p.cheap ?? "", priceIn: p.priceIn ?? 0, priceOut: p.priceOut ?? 0 })) }) });
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(900);
const delBtn = page.locator("button", { hasText: /удалить/i }).first();
out.push({ step: "delete-disabled-reason", disabled: await delBtn.isDisabled(), title: await delBtn.getAttribute("title"), aria: await delBtn.getAttribute("aria-describedby") });
await page.screenshot({ path: shotPath("settings-preset-delete-disabled") });
// «Проверить» hits the per-preset endpoint
const nT = net.length;
await page.locator("button", { hasText: /проверить/i }).first().click();
await page.waitForTimeout(2500);
out.push({ step: "test-per-preset", reqs: net.slice(nT).filter((n) => n.method === "POST").map((n) => `${n.method} ${n.path} → ${n.status}`), outcome: await page.locator(".settings-body").innerText().then((t) => (t.match(/[^\n]*(stop|останов|ответ)[^\n]*/i) || [null])[0]) });

// ---- Privacy panel + wire check for provider settings PUT ----
await page.locator(".settings-tab").filter({ hasText: /приватн/i }).click();
await page.waitForTimeout(600);
out.push({ step: "privacy-lists", text: await page.locator(".settings-body").innerText().then((t) => t.slice(0, 400)) });
await page.screenshot({ path: shotPath("settings-privacy") });
const provGet = await (await fetch(API + "/v1/settings/provider")).json();
out.push({ step: "provider-get-shape", keys: Object.keys(provGet), hasKey: JSON.stringify(provGet).includes("zz-qa-secret") });

// ---- Updates (check via local feed) ----
writeFileSync("/tmp/zz-feed.json", JSON.stringify({ version: "9.9.9" }));
const { spawn } = await import("node:child_process");
const srv = spawn("python3", ["-m", "http.server", "8899", "--directory", "/tmp"], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 700));
await page.locator(".settings-tab").filter({ hasText: /данные|data/i }).click();
await page.waitForTimeout(600);
let upd = page.locator("input", { has: page.locator("xpath=@aria-label") }).filter({ has: page.locator("xpath=.") });
const feedInp = page.locator('[aria-label*="список обновлений"], [aria-label*="обновлен"]').last();
if (await feedInp.count()) {
  const updBtn = page.locator("button", { hasText: /проверить обновления/i });
  out.push({ step: "updates-empty-disabled", disabled: await updBtn.isDisabled() });
  await feedInp.fill("ftp://x/y");
  await updBtn.click();
  await page.waitForTimeout(1200);
  out.push({ step: "updates-bad-scheme", msg: await page.locator(".settings-body").innerText().then((t) => (t.match(/[^\n]*(http|адрес)[^\n]*/i) || [null])[0]) });
  await feedInp.fill("http://127.0.0.1:8899/zz-feed.json");
  await updBtn.click();
  await page.waitForTimeout(1500);
  out.push({ step: "updates-found", msg: await page.locator(".settings-body").innerText().then((t) => (t.match(/[^\n]*(9\.9\.9|найдено|есть новая|актуальна)[^\n]*/i) || [null])[0]), stored: await page.evaluate(() => localStorage.getItem("lth.updateFeed")) });
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(800);
  await page.locator(".settings-tab").filter({ hasText: /данные|data/i }).click();
  await page.waitForTimeout(500);
  out.push({ step: "updates-persisted", value: await page.locator('[aria-label*="обновлен"]').last().inputValue().catch(() => null) });
  await page.screenshot({ path: shotPath("settings-updates") });
} else out.push({ step: "updates", note: "updates panel not found in data pane" });
srv.kill();
unlinkSync("/tmp/zz-feed.json");
console.log(JSON.stringify(out, null, 1).slice(0, 6500));
console.log("ERRORS:", [...new Set(errors)].slice(0, 5).join("\n"));
await browser.close();
