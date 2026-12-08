// 15b: real dead-endpoint and 401 tests with server-minted preset ids; 409 second window; then restore.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
const shot = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const API = BASE.replace(":4200", ":8789");
const log = (o) => console.log(JSON.stringify(o));
const putP = async (presets, active) => await (await fetch(API + "/v1/providers", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ presets, active }) })).json();

const sessId = process.argv[2];
const { browser, page, errors } = await open();
const prov0 = await (await fetch(API + "/v1/providers")).json();
const legacy = prov0.presets.find((p) => p.id === "prv_legacy");

// 1) dead endpoint
const created = await putP([...prov0.presets, { name: "zzDead2", base: "http://127.0.0.1:9997/v1", model: "dead-model" }], prov0.active);
const deadId = created.presets.find((p) => p.name === "zzDead2").id;
let act = await putP(created.presets, deadId);
log({ step: "activate-dead", active: act.active });
await page.goto(BASE + "/#" + sessId, { waitUntil: "networkidle" });
await page.waitForTimeout(900);
await page.locator(".composer-row input").first().fill("zz-qa пинг мёртвой модели");
await page.locator(".composer-row .btn-primary").click();
await page.waitForTimeout(15000);
await page.screenshot({ path: shot("fail-dead2") });
log({ step: "dead-usage-line", usage: await page.locator(".usage-line, .usage").innerText().catch(() => null), lastLines: await page.locator(".feed > *, .sheet-body > *").allInnerTexts().then((a) => a.slice(-6)).catch(() => []), chips: await page.locator(".composer-chips button, .btn-primary").allInnerTexts().catch(() => []) });

// 2) 401 wrong key on live base
const cur = await (await fetch(API + "/v1/providers")).json();
const c2 = await putP([...cur.presets.filter((p) => p.id !== deadId), { name: "zzBadKey", base: legacy.base, model: legacy.model, apiKey: "zz-wrong-key" }], cur.active);
const badId = c2.presets.find((p) => p.name === "zzBadKey").id;
act = await putP(c2.presets, badId);
log({ step: "activate-badkey", active: act.active });
await page.goto(BASE + "/#" + sessId, { waitUntil: "networkidle" });
await page.waitForTimeout(800);
await page.locator(".composer-row input").first().fill("zz-qa пинг плохого ключа");
await page.locator(".composer-row .btn-primary").click();
await page.waitForTimeout(18000);
await page.screenshot({ path: shot("fail-401b") });
log({ step: "401-lines", usage: await page.locator(".usage-line, .usage").innerText().catch(() => null), lastLines: await page.locator(".feed > *, .sheet-body > *").allInnerTexts().then((a) => a.slice(-6)).catch(() => []) });

// 3) restore legacy while a turn runs, then second-window 409
await putP(c2.presets.filter((p) => p.id !== badId).map((p) => (p.id === "prv_legacy" ? { ...p, name: "Qwen3.8-Flash-Next-NVFP4" } : p)), "prv_legacy");
log({ step: "restored", after: (await (await fetch(API + "/v1/providers")).json()).presets.map((p) => p.name + ":" + p.id) });
const p2 = await browser.newPage();
await page.goto(BASE + "/#" + sessId, { waitUntil: "networkidle" });
await p2.goto(BASE + "/#" + sessId, { waitUntil: "networkidle" });
await page.waitForTimeout(800);
await page.locator(".composer-row input").first().fill("zz-qa 409 ход-посыл");
await page.locator(".composer-row .btn-primary").click();
await page.waitForTimeout(1200);
const p2req = [];
p2.on("response", (r) => { if (r.url().includes("say")) p2req.push(r.status()); });
await p2.locator(".composer-row input").first().fill("zz-qa вторая вкладка");
await p2.locator(".composer-row .btn-primary").click();
await page.waitForTimeout(4000);
log({ step: "409-second", p2say: p2req, p2err: await p2.locator(".feed > *, .sheet-body > *").allInnerTexts().then((a) => a.slice(-4)).catch(() => []), p2draft: await p2.locator(".composer-row input").first().inputValue() });
await p2.screenshot({ path: shot("fail-409") });
log({ step: "ERR", errs: [...new Set(errors)].slice(0, 4) });
await browser.close();
