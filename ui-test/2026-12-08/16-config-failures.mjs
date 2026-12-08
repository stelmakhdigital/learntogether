// 16: config-mode failure tests — dead endpoint, 401, API killed mid-turn + restart catch-up.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
import { execSync, spawn } from "node:child_process";
const shot = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const API = BASE.replace(":4200", ":8789");
const log = (o) => console.log(JSON.stringify(o));
const putP = async (presets, active) => await (await fetch(API + "/v1/providers", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ presets, active }) })).json();

const { browser, page, errors } = await open();
const sess = await (await fetch(API + "/v1/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "zz-qa-отказы2", kind: "lesson" }) })).json();
const prov = await (await fetch(API + "/v1/providers")).json();
const legacy = prov.presets.find((p) => p.id === "prv_legacy");
const dead = prov.presets.find((p) => p.name === "zzDead");

// ---- 1. dead endpoint
await putP(prov.presets, dead.id);
await page.goto(BASE + "/#" + sess.id, { waitUntil: "networkidle" });
await page.waitForTimeout(800);
await page.locator(".composer-row input").first().fill("zz-qa мёртвый эндпоинт, жми");
await page.locator(".composer-row .btn-primary").click();
await page.waitForTimeout(16000);
await page.screenshot({ path: shot("fail-dead-endpoint") });
log({ step: "dead-endpoint", feedTail: await page.locator(".feed > *").allInnerTexts().then((a) => a.slice(-4)).catch(() => []), usage: await page.locator(".usage").innerText().catch(() => null), chips: await page.locator(".composer-chips button, .composer-row button").allInnerTexts(), draft: await page.locator(".composer-row input").inputValue() });

// ---- 2. 401 wrong key
const cur = await (await fetch(API + "/v1/providers")).json();
const c2 = await putP([...cur.presets.filter((p) => p.id !== dead.id), { name: "zzBadKey", base: legacy.base, model: legacy.model, apiKey: "zz-wrong-key" }], cur.active);
const badId = c2.presets.find((p) => p.name === "zzBadKey").id;
await putP(c2.presets, badId);
await page.goto(BASE + "/#" + sess.id, { waitUntil: "networkidle" });
await page.waitForTimeout(700);
await page.locator(".composer-row input").first().fill("zz-qa плохой ключ, жми");
await page.locator(".composer-row .btn-primary").click();
await page.waitForTimeout(16000);
await page.screenshot({ path: shot("fail-wrong-key") });
log({ step: "wrong-key", feedTail: await page.locator(".feed > *").allInnerTexts().then((a) => a.slice(-4)).catch(() => []), usage: await page.locator(".usage").innerText().catch(() => null) });

// ---- 3. restore legacy, start a long turn, kill API mid-turn, restart, catch-up
await putP(cur.presets.filter((p) => p.name !== "zzDead" && p.name !== "zzBadKey").map((p) => (p.id === "prv_legacy" ? { ...p, name: "Qwen3.8-Flash-Next-NVFP4" } : p)), "prv_legacy");
await page.goto(BASE + "/#" + sess.id, { waitUntil: "networkidle" });
await page.waitForTimeout(700);
await page.locator(".composer-row input").first().fill("zz-qa рассказ про ряды Тейлора, 500 слов, подробно, с примерами и выводами");
await page.locator(".composer-row .btn-primary").click();
await page.waitForTimeout(2500);
try { execSync("PID=$(pgrep -f 'src/[d]ev\\\\.ts' | head -1); [ -n \"$PID\" ] && kill $PID", { shell: "/bin/bash" }); } catch {}
await page.waitForTimeout(5000);
await page.screenshot({ path: shot("fail-api-killed-midturn") });
log({ step: "midturn-kill-ui", feedTail: await page.locator(".feed > *").allInnerTexts().then((a) => a.slice(-3)).catch(() => []), chips: await page.locator(".composer-chips button, .composer-row button").allInnerTexts().catch(() => []) });
// restart env-mode as before (base/key from the legacy provider row)
const keyAndBase = await (async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync("/home/arka/CODE/learntogether/data/qa-2026-12-08.db", { readOnly: true });
  const p = JSON.parse(db.prepare("select value from setting where key='provider'").get().value);
  db.close();
  return p;
})();
spawn("bash", ["-c", `cd /home/arka/CODE/learntogether/packages/server && LTH_DB=/home/arka/CODE/learntogether/data/qa-2026-12-08.db LTH_PORT=8789 LTH_UI_DIST=/nonexistent LTH_MODEL_BASE='${keyAndBase.base}' LTH_MODEL='${keyAndBase.model}' LTH_MODEL_KEY='${keyAndBase.apiKey}' setsid nohup npx tsx src/dev.ts >/tmp/lth-8789.log 2>&1 </dev/null`], { detached: true, stdio: "ignore" }).unref();
await page.waitForTimeout(10000);
log({ step: "after-restart-no-f5", healthOk: await fetch(API + "/health").then((r) => r.ok).catch(() => false), feedCount: await page.locator(".feed > *").count().catch(() => -1), tail: await page.locator(".feed > *").allInnerTexts().then((a) => a.slice(-3)).catch(() => []) });
await page.screenshot({ path: shot("fail-api-restarted") });
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(1200);
log({ step: "after-restart-f5", tail: await page.locator(".feed > *").allInnerTexts().then((a) => a.slice(-4)).catch(() => []) });
log({ step: "session", id: sess.id });
log({ step: "errs", errs: [...new Set(errors)].slice(0, 5) });
await browser.close();
