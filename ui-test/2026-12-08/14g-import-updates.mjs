// 14g: updates (empty/unreachable/feed), import preview/cancel/apply/repeat/newer-schema, plugins bad URL.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
import { writeFileSync, readFileSync, existsSync, unlinkSync, readdirSync } from "node:fs";
import { spawn } from "node:child_process";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const API = BASE.replace(":4200", ":8789");
const out = [];
const { browser, page, errors, net } = await open();
await page.goto(BASE + "/#settings", { waitUntil: "networkidle" });
await page.waitForTimeout(800);
await page.locator('.settings-tab', { hasText: "Данные" }).click();
await page.waitForTimeout(700);

// updates: empty → disabled
const upInp = page.locator("label", { hasText: /адрес списка обновлений/i }).locator("input");
const upBtn = page.locator('button', { hasText: /проверить обновления/i });
out.push({ step: "upd-empty-disabled", disabled: await upBtn.isDisabled() });
await upInp.fill("http://127.0.0.1:9998/nope.json");
await upBtn.click();
await page.waitForTimeout(2500);
out.push({ step: "upd-unreachable", msg: (await page.locator(".settings-body").innerText()).split("\n").filter((l) => /не |ошибк|достуч/i.test(l)).slice(0, 2) });
// feed with newer version
writeFileSync("/tmp/zz-feed.json", JSON.stringify({ version: "9.9.9", url: "https://example.invalid/zz.dmg" }));
const srv = spawn("python3", ["-m", "http.server", "8899", "--directory", "/tmp"], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 700));
await upInp.fill("http://127.0.0.1:8899/zz-feed.json");
await upBtn.click();
await page.waitForTimeout(2500);
out.push({ step: "upd-newer", msg: (await page.locator(".settings-body").innerText()).split("\n").filter((l) => /9\.9\.9|нов\|актуаль|свеж/i.test(l)).slice(0, 3), stored: await page.evaluate(() => localStorage.getItem("lth.updateFeed")) });
await page.screenshot({ path: shotPath("updates-found") });
// current version feed
writeFileSync("/tmp/zz-feed.json", JSON.stringify({ version: "0.0.0-dev" }));
await upBtn.click();
await page.waitForTimeout(2500);
out.push({ step: "upd-current", msg: (await page.locator(".settings-body").innerText()).split("\n").filter((l) => /актуальн|новее|такая же|нет нов/i.test(l)).slice(0, 2) });
srv.kill();

// import: preview from our export file, cancel, apply, repeat, newer schema
const raw = readFileSync(new URL("./downloads/learntogether-2026-12-08.json", import.meta.url), "utf8");
const fileInp = page.locator('.settings-body input[type=file]');
await fileInp.setInputFiles("/tmp/zz-export.json");
await page.waitForTimeout(2000);
out.push({ step: "import-preview", preview: (await page.locator(".import-preview, .import-rows, .settings-body").first().innerText()).slice(0, 300) });
await page.screenshot({ path: shotPath("import-preview") });
// cancel button?
const cancel = page.locator('.settings-body button', { hasText: /отмен|сброс|закры/i }).first();
out.push({ step: "import-buttons", apply: await page.locator('.settings-body button', { hasText: /примен|записать|импортир/i }).allInnerTexts().catch(() => []), cancel: await cancel.count() });
const n0 = net.length;
await page.waitForTimeout(1500);
out.push({ step: "preview-is-dry", writes: net.slice(n0).filter((n) => n.method === "POST").length });
// apply
const apply = page.locator('.settings-body button', { hasText: /примен|записать/i }).first();
if (await apply.count()) {
  await apply.click();
  await page.waitForTimeout(4000);
  out.push({ step: "import-applied", note: (await page.locator(".settings-body").innerText()).split("\n").filter((l) => /импорт|записан|применён|обновл/i.test(l)).slice(0, 4) });
  const backups = readdirSync("/home/arka/CODE/learntogether/data").filter((f) => f.includes("backup") || f.includes("bak"));
  out.push({ step: "backup-file", backups: backups.slice(0, 4) });
  // repeat same file → skipped
  await fileInp.setInputFiles("/tmp/zz-export.json");
  await page.waitForTimeout(1500);
  const apply2 = page.locator('.settings-body button', { hasText: /примен|записать/i }).first();
  if (await apply2.count()) await apply2.click();
  await page.waitForTimeout(3500);
  out.push({ step: "import-repeat", note: (await page.locator(".settings-body").innerText()).split("\n").filter((l) => /пропущен|повтор|уже|импорт/i.test(l)).slice(0, 4) });
}
// newer schema
const obj = JSON.parse(raw); obj.schema = 999;
writeFileSync("/tmp/zz-newschema.json", JSON.stringify(obj));
await fileInp.setInputFiles("/tmp/zz-newschema.json");
await page.waitForTimeout(1800);
out.push({ step: "import-newer-schema", msg: (await page.locator(".settings-body").innerText()).split("\n").filter((l) => /нов|схем|не |приложен/i.test(l)).slice(0, 4) });
await page.screenshot({ path: shotPath("import-newer-schema") });
// junk file
writeFileSync("/tmp/zz-junk.json", "not json at all");
await fileInp.setInputFiles("/tmp/zz-junk.json");
await page.waitForTimeout(1500);
out.push({ step: "import-junk", msg: (await page.locator(".settings-body").innerText()).split("\n").filter((l) => /не |ошибк|файл/i.test(l)).slice(0, 3) });

// plugins bad URL (real input this time)
await page.locator('.settings-tab', { hasText: "Плагины" }).click();
await page.waitForTimeout(600);
const pInp = page.locator('.plugins-section input:not([type=file]):not([type=checkbox])').first();
out.push({ step: "plugin-input-found", count: await pInp.count() });
if (await pInp.count()) {
  await pInp.fill("https://nope.invalid/x.git");
  await page.locator('.settings-body button', { hasText: /установить/i }).first().click();
  await page.waitForTimeout(12000);
  out.push({ step: "plugin-bad-url", note: (await page.locator(".settings-body").innerText()).split("\n").filter((l) => /не |ошибк|git|не удалось/i.test(l)).slice(0, 3) });
  await page.screenshot({ path: shotPath("plugins-bad-url") });
}
console.log(JSON.stringify(out, null, 1).slice(0, 7000));
console.log("ERRORS:", [...new Set(errors)].slice(0, 6).join("\n"));
await browser.close();
["/tmp/zz-feed.json", "/tmp/zz-newschema.json", "/tmp/zz-junk.json"].forEach((f) => existsSync(f) && unlinkSync(f));
