// 14g2: updates flow, import round-trip (create→export→delete→preview→apply→backup→repeat), newer-schema, junk, plugin bad url.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
import { writeFileSync, readFileSync, existsSync, unlinkSync, readdirSync } from "node:fs";
import { spawn } from "node:child_process";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const dl = new URL("./downloads/", import.meta.url).pathname;
const API = BASE.replace(":4200", ":8789");
const out = [];
const { browser, page, errors, net } = await open();
await page.goto(BASE + "/#settings", { waitUntil: "networkidle" });
await page.waitForTimeout(800);

// --- updates
await page.locator('.settings-tab', { hasText: "Данные" }).click();
await page.waitForTimeout(600);
const upInp = page.locator("label", { hasText: /адрес списка обновлений/i }).locator("input");
const upBtn = page.locator('button', { hasText: /проверить обновления/i });
out.push({ step: "upd-empty-disabled", disabled: await upBtn.isDisabled() });
await upInp.fill("http://127.0.0.1:9998/nope.json");
const n0 = net.length;
await upBtn.click();
await page.waitForTimeout(2500);
out.push({ step: "upd-unreachable", req: net.slice(n0).some((n) => n.path.includes("updates/check")), msg: (await page.locator(".settings-body").innerText()).split("\n").filter((l) => /не |ошибк|достуч|не удал/i.test(l)).slice(0, 2) });
writeFileSync("/tmp/zz-feed.json", JSON.stringify({ version: "9.9.9", url: "https://example.invalid/zz.dmg" }));
const srv = spawn("python3", ["-m", "http.server", "8899", "--directory", "/tmp"], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 700));
await upInp.fill("http://127.0.0.1:8899/zz-feed.json");
await upBtn.click();
await page.waitForTimeout(2500);
out.push({ step: "upd-newer", msg: (await page.locator(".settings-body").innerText()).split("\n").filter((l) => /9\.9\.9|нов/i.test(l)).slice(0, 3) });
await page.screenshot({ path: shotPath("updates-found") });

// --- import round trip: create zz session, export, delete it, import back
const mk = await (await fetch(API + "/v1/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "zz-qa-импорт-тур", kind: "lesson" }) })).json();
const exp = page.locator('.settings-body button', { hasText: /выгрузить/i }).first();
const [dp] = await Promise.all([page.waitForEvent("download", { timeout: 8000 }).catch(() => null), exp.click()]);
const fpath = "/tmp/zz-round.json";
if (dp) { await dp.saveAs(fpath); }
out.push({ step: "exported-round", ok: existsSync(fpath), hasSession: existsSync(fpath) && readFileSync(fpath, "utf8").includes(mk.id) });
await fetch(API + "/v1/sessions/" + mk.id, { method: "DELETE" });
out.push({ step: "deleted-check", gone: !(await (await fetch(API + "/v1/sessions/" + mk.id)).ok) });
const fileInp = page.locator('.settings-body input[type=file]');
await fileInp.setInputFiles(fpath);
await page.waitForTimeout(2500);
const prev = await page.locator(".import-preview").innerText().catch(() => null);
out.push({ step: "preview-shown", text: prev?.slice(0, 260) ?? null });
await page.screenshot({ path: shotPath("import-preview") });
const nW = net.length;
await page.waitForTimeout(1500);
out.push({ step: "dry-no-writes", posts: net.slice(nW).filter((n) => n.method === "POST" && !n.path.includes("check")).length });
const apply = page.locator('.settings-body button', { hasText: /применить/i }).first();
out.push({ step: "apply-enabled", enabled: await apply.isEnabled() });
await apply.click();
await page.waitForTimeout(5000);
const body = (await page.locator(".settings-body").innerText());
out.push({ step: "applied-note", note: body.split("\n").filter((l) => /импорт|·|бэкап|копир|\.db/i.test(l)).slice(0, 4), restored: await (await fetch(API + "/v1/sessions/" + mk.id)).ok });
out.push({ step: "backup-dir", backups: readdirSync("/home/arka/CODE/learntogether/data").filter((f) => /backup|bak/i.test(f)).slice(0, 4) });
// repeat same file
await fileInp.setInputFiles(fpath);
await page.waitForTimeout(2500);
out.push({ step: "repeat-preview", applyEnabled: await page.locator('.settings-body button', { hasText: /применить/i }).first().isEnabled(), note: (await page.locator(".import-preview").innerText().catch(() => "")).slice(0, 160) });
// newer schema
const obj = JSON.parse(readFileSync(fpath, "utf8")); obj.schema = 999;
writeFileSync("/tmp/zz-newschema.json", JSON.stringify(obj));
await fileInp.setInputFiles("/tmp/zz-newschema.json");
await page.waitForTimeout(2000);
out.push({ step: "newer-schema", msg: (await page.locator(".settings-body").innerText()).split("\n").filter((l) => /нов|схем|не |стар/i.test(l)).slice(0, 3) });
await page.screenshot({ path: shotPath("import-newer-schema") });
// junk
writeFileSync("/tmp/zz-junk.json", "not json");
await fileInp.setInputFiles("/tmp/zz-junk.json");
await page.waitForTimeout(1500);
out.push({ step: "junk", msg: (await page.locator(".settings-body").innerText()).split("\n").filter((l) => /похож|файл|не /i.test(l)).slice(0, 2) });

// --- plugins bad url
await page.locator('.settings-tab', { hasText: "Плагины" }).click();
await page.waitForTimeout(600);
const pInp = page.locator('.plugins-section input[type=text], .plugins-section input:not([type])').first();
if (await pInp.count()) {
  await pInp.fill("https://nope.invalid/x.git");
  await page.locator('.settings-body button', { hasText: /установить/i }).first().click();
  await page.waitForTimeout(14000);
  out.push({ step: "plugin-bad-url", note: (await page.locator(".settings-body").innerText()).split("\n").filter((l) => /не |ошибк|git/i.test(l)).slice(-3) });
  await page.screenshot({ path: shotPath("plugins-bad-url") });
} else out.push({ step: "plugin-input", count: 0 });

console.log(JSON.stringify(out, null, 1).slice(0, 7000));
console.log("ERRORS:", [...new Set(errors)].slice(0, 6).join("\n"));
await browser.close();
["/tmp/zz-feed.json", "/tmp/zz-newschema.json", "/tmp/zz-junk.json", "/tmp/zz-round.json"].forEach((f) => existsSync(f) && unlinkSync(f));
