// 09b: corrected probes — refused/thinking/sidechat/material rows, graded option styles incl. old verdicts (revealGradedKeys), earlier-jump check.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const API = BASE.replace(":4200", ":8789");
const out = [];
const { browser, page, errors } = await open();

const entropy = "ses_lhqu13kez3vz8i1ir0la2jp0";
const slaysy = "ses_9os81uroaxj0j3yzx5ls96iz";
const coverId = await (await fetch(API + "/v1/sessions")).json().then((s) => s.find((x) => x.title === "покрытие: материал").id);
const delivery = await (await fetch(API + "/v1/sessions")).json().then((s) => s.find((x) => x.title === "проверка доставки").id);

await page.goto(BASE + "/#" + entropy, { waitUntil: "networkidle" });
await page.waitForTimeout(1500);
out.push({
  step: "entropy-rows",
  refused: await page.evaluate(() => ["отказано", "бюджет хода", "ход остановлен", "не вышел"].map((w) => [w, document.body.innerText.includes(w)])),
  thinkingRow: await page.evaluate(() => document.body.innerText.includes("Размышление учителя")),
  sidechatRow: await page.locator(".sidechat-note").count(),
});

await page.goto(BASE + "/#" + slaysy, { waitUntil: "networkidle" });
await page.waitForTimeout(1500);
out.push({
  step: "graded-options",
  right: await page.locator(".option-right").count(),
  wrong: await page.locator(".option-wrong").count(),
  pale: await page.locator(".option-pale").count(),
  historyCards: await page.locator(".check-history").count(),
  openForms: await page.locator(".check:not(.check-history) .option, .check:not(.check-history) textarea").count(),
  outcomes: await page.$$eval(".check-outcome", (e) => e.map((x) => x.textContent.trim())),
});
// reference for graded cards shown; check 'почему' + scale
out.push({ step: "graded-details", why: await page.locator(".check-why").count(), thinkingDetails: await page.locator(".check-thinking").count(), confidence: await page.locator('[class*=confidence], output').count() });
await page.evaluate(() => { const el = document.querySelector(".sheet-body"); el.scrollTop = el.scrollHeight / 2; });
await page.screenshot({ path: shotPath("feed-slaycy-mid") });
// F5: graded card must not collapse into open
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(1500);
out.push({ step: "after-f5", right: await page.locator(".option-right").count(), openForms: await page.locator(".check:not(.check-history) textarea").count(), history: await page.locator(".check-history").count() });

// material lesson
await page.goto(BASE + "/#" + coverId, { waitUntil: "networkidle" });
await page.waitForTimeout(1200);
out.push({ step: "material-rows", material: await page.locator(".material-note").count(), details: await page.locator(".material-note details, .coverage-item").count(), coverageText: await page.locator(".coverage, [class*=coverage]").first().innerText().catch(() => null) });
await page.screenshot({ path: shotPath("feed-material") });

// earlier page must not yank the reader: top visible row text before/after
await page.goto(BASE + "/#" + delivery, { waitUntil: "networkidle" });
await page.waitForTimeout(1800);
const topBefore = await page.evaluate(() => {
  const b = document.querySelector(".sheet-body");
  const r = b.getBoundingClientRect();
  const el = document.elementFromPoint(r.left + 200, r.top + 30);
  return el?.textContent.slice(0, 50);
});
await page.locator(".feed-partial button").first().click();
await page.waitForTimeout(1600);
const topAfter = await page.evaluate(() => {
  const b = document.querySelector(".sheet-body");
  const r = b.getBoundingClientRect();
  const el = document.elementFromPoint(r.left + 200, r.top + 30);
  return el?.textContent.slice(0, 50);
});
out.push({ step: "earlier-no-jump", topBefore, topAfter, same: topBefore === topAfter });

console.log(JSON.stringify(out, null, 1));
console.log("ERRORS:", errors.join("\n"));
await browser.close();
