// 08: «Новый урок» desk — creation, draft, validation, hostile titles, double submit, waiting list.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const API = BASE.replace(":4200", ":8789");
const out = [];
const { browser, page, errors, net } = await open();
const created = [];

await page.goto(BASE + "/#lessons", { waitUntil: "networkidle" });
await page.waitForTimeout(800);
out.push({
  step: "autofocus",
  focus: await page.evaluate(() => ({ tag: document.activeElement?.tagName, cls: document.activeElement?.className })),
  scrollY: await page.evaluate(() => window.scrollY),
  sendDisabledEmpty: await page.locator(".btn-send").isDisabled(),
});

// Shift+Enter — newline, no create
const ta = page.locator(".desk textarea");
await ta.click();
await ta.type("zz-qa-строка1");
await ta.press("Shift+Enter");
await ta.type("строка2");
const multiline = await ta.inputValue();
out.push({ step: "shift-enter", value: JSON.stringify(multiline), created: false });
await ta.fill("");

// Enter creates
const n0 = net.length;
await ta.type("zz-qa-desk-enter");
await page.keyboard.press("Enter");
await await 0;
await page.waitForTimeout(1000);
let sess = await (await fetch(API + "/v1/sessions")).json();
const c1 = sess.filter((s) => s.title === "zz-qa-desk-enter");
created.push(...c1);
out.push({ step: "enter-creates", count: c1.length, reqs: net.slice(n0).filter((n) => n.method === "POST").map((n) => `${n.method} ${n.path} → ${n.status}`) });
// back to desk: is the draft cleared after create?
await page.goto(BASE + "/#lessons", { waitUntil: "networkidle" });
await page.waitForTimeout(500);
out.push({ step: "draft-cleared-after-create", value: await page.locator(".desk textarea").inputValue() });

// disabled on spaces only
await ta.fill("   ");
out.push({ step: "spaces-disabled", sendDisabled: await page.locator(".btn-send").isDisabled() });
await ta.fill("");

// draft survival: dirty + surface switch (via hash — the drawer is closed under a sheet) + F5
await ta.type("zz-qa-черновик");
await page.evaluate(() => { location.hash = "#decks"; });
await page.waitForTimeout(600);
await page.evaluate(() => { location.hash = "#lessons"; });
await page.waitForTimeout(600);
const ta2 = page.locator(".desk textarea");
out.push({ step: "draft-after-surface-switch", value: await ta2.inputValue().catch(() => "(no textarea)") });
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(700);
out.push({ step: "draft-after-F5", value: await page.locator(".desk textarea").inputValue().catch(() => "(no textarea)") });
await page.screenshot({ path: shotPath("desk-draft-f5") });

// practice kind
await page.locator(".kind-picker button").filter({ hasText: "Практика" }).click();
await page.locator(".desk textarea").type("zz-qa-практика");
await page.keyboard.press("Enter");
await page.waitForTimeout(1000);
sess = await (await fetch(API + "/v1/sessions")).json();
const c2 = sess.filter((s) => s.title === "zz-qa-практика");
created.push(...c2);
// open it: PracticeBar present?
if (c2[0]) {
  await page.goto(BASE + "/#" + c2[0].id, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  out.push({ step: "practice-bar", has: await page.locator('[class*="practice"]').count(), text: (await page.locator(".sheet").innerText()).slice(0, 300) });
  await page.screenshot({ path: shotPath("lesson-practice") });
}
// label in drawer list
await page.goto(BASE + "/#lessons", { waitUntil: "networkidle" });
await page.waitForTimeout(500);
out.push({ step: "kind-picker-aria", grp: await page.locator(".kind-picker").getAttribute("role") });

// 500 chars, emoji, html-injection, duplicates, long title
const long500 = "д".repeat(500);
const hostile = 'zz-qa-<img src=x onerror=alert(1)>';
let alerted = false;
page.on("dialog", async (d) => { alerted = true; await d.dismiss(); });
await page.locator(".kind-picker button").filter({ hasText: "Урок" }).click();
for (const title of [long500, "zz-qa-🚀 эмодзи ✅", hostile, "zz-qa-дубль", "zz-qa-дубль"]) {
  await page.goto(BASE + "/#lessons", { waitUntil: "networkidle" });
  await page.waitForTimeout(500);
  const inp = page.locator(".desk textarea");
  try {
    await inp.fill(title, { timeout: 8000 });
  } catch (e) {
    out.push({ step: "fill-failed", hash: await page.evaluate(() => location.hash), sheet: await page.locator(".sheet").getAttribute("aria-label").catch(() => "none"), desk: await page.locator(".desk").count(), state: (await page.locator(".sheet .state").allInnerTexts().catch(() => []))[0] });
    await page.screenshot({ path: shotPath("desk-fill-failed") });
    throw e;
  }
  await page.locator(".btn-send").click();
  await page.waitForTimeout(800);
}
sess = await (await fetch(API + "/v1/sessions")).json();
const mine = sess.filter((s) => s.title.startsWith("zz-qa-") || s.title === long500);
created.push(...mine);
out.push({ step: "created-hostile", titles: mine.map((s) => s.title.slice(0, 20) + `(${s.title.length})`), alerted });
// injection renders as text in drawer + in lesson header
await page.goto(BASE + "/#" + (mine.find((s) => s.title === hostile)?.id ?? mine[0].id), { waitUntil: "networkidle" });
await page.waitForTimeout(1000);
out.push({
  step: "injection-renders-as-text",
  imgInSheet: await page.locator(".sheet img").count(),
  alertTextPresent: await page.evaluate(() => document.body.innerText.includes("<img")),
  alerted,
  sheetLabel: await page.locator(".sheet").getAttribute("aria-label"),
  headerTitle: await page.locator(".sheet h2").first().innerText().catch(() => null),
});
await page.screenshot({ path: shotPath("lesson-hostile-title") });
// long title in drawer row ellipsis
await page.goto(BASE + "/#lessons", { waitUntil: "networkidle" });
await page.waitForTimeout(600);
out.push({ step: "long-title-row", clipped: await page.evaluate(() => { const t = [...document.querySelectorAll(".session-title")].find((x) => x.textContent.startsWith("ддд")); if (!t) return null; return { overflow: getComputedStyle(t).textOverflow, scroll: t.scrollWidth > t.clientWidth }; }) });
await page.screenshot({ path: shotPath("desk-long-title") });

// direct POST empty title -> 400 title_empty
const r = await fetch(API + "/v1/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "  " }) });
out.push({ step: "direct-empty-title", status: r.status, body: await r.text() });
// double submit: rapid two clicks
const before = (await (await fetch(API + "/v1/sessions")).json()).length;
await page.goto(BASE + "/#lessons", { waitUntil: "networkidle" });
await page.waitForTimeout(500);
await page.locator(".desk textarea").fill("zz-qa-даблсабмит");
const btn = page.locator(".btn-send");
await btn.dblclick();
await page.waitForTimeout(1500);
const afterSess = (await (await fetch(API + "/v1/sessions")).json());
const dbl = afterSess.filter((s) => s.title === "zz-qa-даблсабмит");
created.push(...dbl);
out.push({ step: "double-submit", delta: afterSess.length - before, dubs: dbl.length });

// waiting list top-5 and click opens lesson
await page.goto(BASE + "/#lessons", { waitUntil: "networkidle" });
await page.waitForTimeout(600);
const waiting = await page.$$eval(".waiting-list .session-link", (bs) => bs.map((b) => b.textContent.trim()));
out.push({ step: "waiting-list", waiting });
if (waiting.length) {
  await page.locator(".waiting-list .session-link").first().click();
  await page.waitForTimeout(800);
  out.push({ step: "waiting-click-opens", hash: await page.evaluate(() => location.hash) });
}

// cleanup
for (const s of created) await fetch(API + "/v1/sessions/" + s.id, { method: "DELETE" });
out.push({ step: "cleanup", deleted: created.length });
console.log(JSON.stringify(out, null, 1));
console.log("ERRORS:", errors.join("\n"));
await browser.close();
