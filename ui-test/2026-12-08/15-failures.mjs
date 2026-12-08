// 15: failure modes. A) offline during send; B) API down mid-lesson + restart catch-up;
// C) dead model endpoint; D) 401 wrong key; E) 409 second window while turn runs.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const API = BASE.replace(":4200", ":8789");
const out = [];
const log = (o) => { out.push(o); console.log(JSON.stringify(o)); };

const { browser, page, errors, net } = await open();
const sess = await (await fetch(API + "/v1/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "zz-qa-отказы", kind: "lesson" }) })).json();
await page.goto(BASE + "/#" + sess.id, { waitUntil: "networkidle" });
await page.waitForTimeout(900);

// ---- A. offline during send
await page.context().setOffline(true);
await page.waitForTimeout(2600); // let a poll fail
await page.screenshot({ path: shotPath("fail-offline-feed.png") });
const box = page.locator(".composer-row input").first();
await box.fill("zz-qa сообщение в офлайне");
const send = page.locator('.btn-primary', { hasText: /отправить|➤|→/ }).first();
await send.click().catch(async () => { await page.keyboard.press("Control+Enter"); });
await page.waitForTimeout(2500);
log({ step: "A-offline-send", body: await page.locator(".sheet, main").first().innerText().then((t) => t.split("\n").filter((l) => /офлайн|не достуч|нет связ|не отправ|ошибк|черновик/i.test(l)).slice(0, 4)), draftStill: await box.inputValue(), netPost: net.filter((n) => n.method === "POST" && n.path.includes("say")).slice(-1)[0]?.status ?? null });
await page.context().setOffline(false);
await page.waitForTimeout(3500);
await page.screenshot({ path: shotPath("fail-offline-back.png") });
log({ step: "A-back-online", feedHasMsg: (await page.locator(".feed, main").first().innerText()).includes("zz-qa сообщение"), draftNow: await box.inputValue(), sayStatuses: net.filter((n) => n.path.includes("say")).map((n) => n.status) });

// ---- B. API killed mid-lesson then restarted (catch-up test comes in B2 with events pending)
log({ step: "B-note", hint: "kill/restart done from shell between steps; see st15-B.log" });

// ---- C. dead model endpoint (switch active preset)
await page.goto(BASE + "/#settings", { waitUntil: "networkidle" });
await page.waitForTimeout(700);
const prov0 = await (await fetch(API + "/v1/providers")).json();
const legacy = prov0.presets.find((p) => p.id === prov0.active) ?? prov0.presets[0];
const putP = async (presets, active) => await fetch(API + "/v1/providers", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ presets, active }) });
const dead = { id: "zzdead", name: "zzDead", base: "http://127.0.0.1:9997/v1", model: "dead-model" };
let r1 = await putP([...prov0.presets, dead], "zzdead");
log({ step: "C-activate-dead", status: r1.status, body: (await r1.text()).slice(0, 80) });
await page.goto(BASE + "/#" + sess.id, { waitUntil: "networkidle" });
await page.waitForTimeout(800);
await page.locator(".composer-row input").first().fill("zz-qa пинг мёртвой модели");
await page.locator('.btn-primary', { hasText: /ответить/i }).first().click();
await page.waitForTimeout(14000);
await page.screenshot({ path: shotPath("fail-dead-model.png") });
const feedTxt = await page.locator(".feed, main").first().innerText();
log({ step: "C-dead-model", lines: feedTxt.split("\n").filter((l) => /не |ошибк|не удалось|отказ|модел|fetch|нет связ/i.test(l)).slice(-6), draft: await page.locator(".composer-row input").first().inputValue(), btns: await page.locator('.btn-primary, .btn-ghost, .composer-chips button').allInnerTexts().catch(() => []) });

// ---- D. 401 wrong key on live base
const bad = { id: "zzbadkey", name: "zzBadKey", base: legacy.base, model: legacy.model, apiKey: "zz-wrong-key" };
let r2 = await putP([...prov0.presets, bad], "zzbadkey");
log({ step: "D-activate-badkey", status: r2.status });
await page.goto(BASE + "/#" + sess.id, { waitUntil: "networkidle" });
await page.waitForTimeout(700);
await page.locator(".composer-row input").first().fill("zz-qa пинг с плохим ключом");
await page.locator('.btn-primary', { hasText: /ответить/i }).first().click();
await page.waitForTimeout(16000);
await page.screenshot({ path: shotPath("fail-401.png") });
const feedTxt2 = await page.locator(".feed, main").first().innerText();
log({ step: "D-401", lines: feedTxt2.split("\n").filter((l) => /ключ|401|не |ошибк|отказ|доступ/i.test(l)).slice(-6) });
// restore: back to legacy, drop zz presets
const r3 = await putP(prov0.presets, prov0.active);
log({ step: "RESTORE-providers", status: r3.status, active: (await (await fetch(API + "/v1/providers")).json()).active });

console.log("\nERRORS:", [...new Set(errors)].slice(0, 8).join("\n"));
console.log("SESSION", sess.id);
await browser.close();
