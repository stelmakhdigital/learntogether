// 10: live lesson flow — turn, stop, checks (answer/не знаю/пропустить), double submit,
// verdict+key+reference timing, composer states, usage line, sidechat, attach, polling, 409.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
import { writeFileSync, unlinkSync } from "node:fs";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const API = BASE.replace(":4200", ":8789");
const out = [];
const { browser, page, errors, net } = await open();
const mk = async (t, kind = "teach") => (await fetch(API + "/v1/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: t, ...(kind === "practice" ? { kind } : {}) }) })).json();
const sess = await mk("zz-qa-живой урок");
const id = sess.id;
out.push({ step: "created", id });

await page.goto(BASE + "/#" + id, { waitUntil: "networkidle" });
await page.waitForTimeout(1000);

// 1. start turn
const nStart = net.length;
await page.locator("button", { hasText: "Начать урок" }).click();
await page.waitForTimeout(1200);
const mid = await page.evaluate(() => ({
  stopBtn: [...document.querySelectorAll(".composer-chips button")].map((b) => b.textContent.trim()),
  continueVisible: [...document.querySelectorAll("button")].some((b) => /продолжить/i.test(b.textContent)),
}));
out.push({ step: "during-turn-chips", mid });
await page.screenshot({ path: shotPath("live-during-turn") });
// wait for turn to finish (max 120s)
await page.waitForFunction(() => ![...document.querySelectorAll("button")].some((b) => /стоп/i.test(b.textContent)), null, { timeout: 130000 });
await page.waitForTimeout(1200);
out.push({ step: "turn-net", reqs: net.slice(nStart).filter((n) => n.method === "POST").map((n) => `${n.method} ${n.path} → ${n.status}`) });
const usage = await page.locator(".usage").innerText().catch(() => null);
out.push({ step: "usage-after-turn", usage });
await page.screenshot({ path: shotPath("live-after-turn") });

// aim card? "когда готов"
const aim = await page.locator(".aim-card").count();
if (aim) {
  const btn = page.locator(".aim-card button").first();
  if (await btn.count()) { await btn.click(); await page.waitForFunction(() => ![...document.querySelectorAll("button")].some((b) => /стоп/i.test(b.textContent)), null, { timeout: 130000 }); }
}
// 2. answer a check if present: pick a wrong option, confidence, submit; double submit
async function waitForCheck(timeout = 140000) {
  return page.waitForFunction(() => !!document.querySelector(".check:not(.check-history) .option, .check:not(.check-history) textarea"), null, { timeout }).then(() => true).catch(() => false);
}
let tries = 0;
while (tries < 3) {
  const has = await waitForCheck(20000).catch(() => false);
  if (!has) {
    const cont = page.locator(".composer-chips button", { hasText: "Продолжить" });
    if (await cont.count()) {
      await cont.click();
      await page.waitForFunction(() => ![...document.querySelectorAll("button")].some((b) => /стоп/i.test(b.textContent)), null, { timeout: 130000 });
      continue;
    }
    break;
  }
  break;
}
const checkPresent = await page.locator(".check:not(.check-history)").count();
out.push({ step: "check-present", checkPresent });
if (checkPresent) {
  out.push({ step: "send-disabled-before-pick", disabled: await page.locator(".check:not(.check-history) .check-actions .btn-primary").isDisabled() });
  const refBefore = await page.evaluate(() => /эталон|reference/i.test(document.querySelector(".sheet-body").innerHTML));
  out.push({ step: "reference-before-verdict", leakedInHtml: refBefore });
  // choose first option if variants, else type
  const opts = page.locator(".check:not(.check-history) .option");
  const nOpts = await opts.count();
  if (nOpts > 0) await opts.first().click();
  else await page.locator(".check:not(.check-history) textarea").fill("zz-qa-ответ наугад");
  // confidence slider
  const rng = page.locator(".check:not(.check-history) input[type=range]");
  if (await rng.count()) { await rng.fill("35"); }
  const ansBtn = page.locator(".check:not(.check-history) .check-actions .btn-primary");
  const nA = net.length;
  await Promise.all([ansBtn.click(), ansBtn.click().catch(() => {})]); // double submit attempt
  await page.waitForTimeout(3500);
  const verdicts = await page.locator(".check-outcome").count();
  out.push({
    step: "answer-submit",
    nOpts, reqs: net.slice(nA).filter((n) => n.method === "POST").map((n) => `${n.method} ${n.path} → ${n.status}`),
    verdicts,
  });
  const graded = await page.evaluate(() => {
    const c = document.querySelector(".check.check-correct, .check.check-incorrect, .check.check-partial");
    return c ? { cls: c.className, key: !!c.querySelector(".option-right"), why: !!c.querySelector(".check-why"), outcome: c.querySelector(".check-outcome")?.textContent } : null;
  });
  out.push({ step: "graded-card", graded });
  await page.screenshot({ path: shotPath("live-graded-card") });
  // confidence left visible? scale role
  out.push({ step: "confidence-scale", aria: await page.evaluate(() => { const c = document.querySelector(".check:not(.check-history)") || document.querySelector(".check"); return c ? { group: !!c.querySelector('[role="group"]'), output: !!c.querySelector("output"), live: !!c.querySelector('[aria-live]') } : null; }) });
}
// 3. usage line after grading
out.push({ step: "usage-after", usage: await page.locator(".usage").innerText().catch(() => null) });

// 4. second check via continue: use «не знаю»
const cont2 = page.locator(".composer-chips button", { hasText: "Продолжить" });
if (await cont2.count()) {
  await cont2.click();
  await page.waitForFunction(() => ![...document.querySelectorAll("button")].some((b) => /стоп/i.test(b.textContent)), null, { timeout: 130000 });
}
if (await waitForCheck(25000).catch(() => false)) {
  const nk = page.locator(".check:not(.check-history) .btn-unknown");
  if (await nk.count()) {
    await nk.click();
    await page.waitForTimeout(3000);
    out.push({ step: "i-dont-know", outcome: await page.locator(".check:last-of-type .check-outcome").last().textContent().catch(() => null) });
  }
}
// 5. composer: Enter sends message (say), disabled while running
const composer = page.locator(".composer-row textarea, .composer-row input").first();
if (await composer.count()) {
  await composer.fill("zz-qa-вопрос ученика");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(2500);
  out.push({ step: "composer-enter", says: await page.locator(".say-student, .say.say-student").count() });
}
// 6. stop a running turn
const start = page.locator(".composer-chips button", { hasText: /продолжить|начать урок/i }).first();
if (await start.count()) {
  await start.click();
  await page.waitForTimeout(1500);
  const stop = page.locator(".composer-chips button", { hasText: /стоп/i });
  if (await stop.count()) {
    await stop.click();
    await page.waitForTimeout(4000);
    out.push({ step: "stop", usage: await page.locator(".usage").innerText().catch(() => null), feedHasStop: await page.evaluate(() => /остановлен/i.test(document.querySelector(".sheet-body").innerText)) });
    await page.screenshot({ path: shotPath("live-stop") });
  } else out.push({ step: "stop", note: "turn finished before stop" });
}
// 7. 409 from second window
const ctx2 = await browser.newContext({ viewport: { width: 1200, height: 800 } });
const p2 = await ctx2.newPage();
await p2.goto(BASE + "/#" + id, { waitUntil: "networkidle" });
await page.locator(".composer-chips button", { hasText: /продолжить|начать урок/i }).first().click().catch(() => {});
await page.waitForTimeout(800);
const cbtn2 = p2.locator(".composer-chips button", { hasText: /продолжить|начать урок/i }).first();
let conflict = null;
if (await cbtn2.count()) {
  await cbtn2.click().catch(() => {});
  await p2.waitForTimeout(3000);
  conflict = await p2.evaluate(() => { const e = document.querySelector(".feed-error, [role=alert], [role=status]"); return e ? e.textContent.trim().slice(0, 120) : null; });
}
out.push({ step: "second-window-409", conflict });
await page.waitForFunction(() => ![...document.querySelectorAll("button")].some((b) => /стоп/i.test(b.textContent)), null, { timeout: 130000 }).catch(() => {});
await p2.close();

// 8. sidechat: select text > 2 chars
await page.evaluate(() => { const el = [...document.querySelectorAll(".feed-selectable")].find((x) => x.innerText.length > 20); if (el) el.scrollIntoView({ block: "center" }); });
await page.waitForTimeout(400);
await page.mouse.down; // no-op
const okSel = await page.evaluate(() => {
  const el = [...document.querySelectorAll(".feed-selectable")].find((x) => x.innerText.length > 20);
  if (!el) return false;
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  return true;
});
await page.waitForTimeout(900);
const panel = await page.evaluate(() => {
  const p = document.querySelector("[class*=sidechat-panel], [class*=sc-panel], [class*=quote-panel]");
  if (p) return { cls: p.className, focus: document.activeElement?.tagName };
  const ta = [...document.querySelectorAll("textarea,input")].find((x) => x.closest("[class*=side]"));
  return ta ? { cls: ta.className } : null;
});
out.push({ step: "sidechat-panel", okSel, panel, screenshot: await page.screenshot({ path: shotPath("live-sidechat") }) ? "yes" : "" });

// 9. attach a file
writeFileSync("/tmp/zz-qa-note.md", "# zz-qa заметка\nПроверка вложений. " + "текст ".repeat(50));
const attach = page.locator('input[type=file]');
if (await attach.count()) {
  await attach.setInputFiles("/tmp/zz-qa-note.md");
  await page.waitForTimeout(2500);
  out.push({ step: "attach-md", material: await page.locator(".material-note").count(), reqs: net.slice(-3).map((n) => `${n.method} ${n.path} → ${n.status}`) });
  // extract cards button appears?
  out.push({ step: "extract-btn", has: await page.locator(".composer-chips button", { hasText: /карточки/i }).count() });
}
// empty file
writeFileSync("/tmp/zz-qa-empty.txt", "");
if (await attach.count()) {
  await attach.setInputFiles("/tmp/zz-qa-empty.txt");
  await page.waitForTimeout(2000);
  out.push({ step: "attach-empty", note: await page.evaluate(() => document.querySelector(".feed-error, [role=status]")?.textContent.slice(0, 80) ?? null), materials: await page.locator(".material-note").count() });
}
// polling count 60s on this lesson surface
const p0 = net.filter((x) => x.path.includes("/events")).length;
await page.waitForTimeout(60000);
out.push({ step: "polling-60s", eventsReqs: net.filter((x) => x.path.includes("/events")).length - p0 });
out.push({ step: "final-usage", usage: await page.locator(".usage").innerText().catch(() => null) });
console.log(JSON.stringify(out, null, 1));
console.log("ERRORS:", errors.join("\n"));
await browser.close();
unlinkSync("/tmp/zz-qa-note.md"); unlinkSync("/tmp/zz-qa-empty.txt");
console.log("LESSON_ID", id);
