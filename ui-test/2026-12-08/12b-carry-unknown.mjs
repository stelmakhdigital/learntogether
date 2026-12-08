// 12b: sidechat carry with patient wait + «не знаю» on a fresh check (one live turn).
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const out = [];
const { browser, page, errors, net } = await open();
const id = "ses_ss8lvftbqhl90ut5r0rfx1ql";
await page.goto(BASE + "/#" + id, { waitUntil: "networkidle" });
await page.waitForTimeout(1200);

// sidechat: dblclick, ask, wait for answer text change, carry
const say = page.locator(".feed .say").nth(2);
await say.scrollIntoViewIfNeeded();
const bb = await say.boundingBox();
await page.mouse.dblclick(bb.x + 60, bb.y + 10);
await page.waitForTimeout(500);
const inp = page.locator("aside.sidechat-panel input, aside.sidechat-panel textarea").first();
await inp.fill("zz-qa: одно короткое отличие?");
await page.locator("aside.sidechat-panel button", { hasText: /спросить/i }).click().catch(async () => inp.press("Enter"));
const before = await page.locator("aside.sidechat-panel").innerText();
await page.waitForFunction((b) => document.querySelector("aside.sidechat-panel") && document.querySelector("aside.sidechat-panel").innerText !== b, before, { timeout: 40000 }).catch(() => {});
const after = await page.locator("aside.sidechat-panel").innerText();
out.push({ step: "ask", changed: after !== before, tail: after.slice(-160) });
await page.screenshot({ path: shotPath("sidechat-answered") });
const carry = page.locator("aside.sidechat-panel button", { hasText: /перенести/i });
if (await carry.count()) {
  const n0 = await page.locator(".sidechat-note").count();
  await carry.click();
  await page.waitForTimeout(2500);
  out.push({ step: "carry", beforeN: n0, afterN: await page.locator(".sidechat-note").count(), req: net.slice(-2).map((n) => `${n.method} ${n.path} → ${n.status}`) });
  await page.screenshot({ path: shotPath("sidechat-carried") });
} else out.push({ step: "carry", note: "no carry button", panel: after.slice(0, 200) });

// «не знаю»: continue until an open check appears (max 2 turns), then click «не знаю»
let got = await page.locator(".check:not(.check-history) .btn-unknown").count();
for (let i = 0; i < 2 && !got; i++) {
  const cont = page.locator("button", { hasText: "Продолжить" }).first();
  if (!(await cont.count())) break;
  await cont.click();
  await page.waitForFunction(() => ![...document.querySelectorAll("button")].some((b) => /стоп/i.test(b.textContent)), null, { timeout: 130000 });
  await page.waitForTimeout(2000);
  got = await page.locator(".check:not(.check-history) .btn-unknown").count();
}
out.push({ step: "unknown-available", got });
if (got) {
  await page.locator(".check:not(.check-history) .btn-unknown").scrollIntoViewIfNeeded();
  await page.locator(".check:not(.check-history) .btn-unknown").click();
  await page.waitForTimeout(5000);
  out.push({
    step: "unknown-verdict",
    outcomes: await page.$$eval(".check-outcome", (e) => e.map((x) => x.textContent.trim())),
    honestLine: await page.evaluate(() => /Честное «не знаю»/.test(document.querySelector(".sheet").innerText)),
  });
  await page.screenshot({ path: shotPath("check-unknown-verdict") });
}
console.log(JSON.stringify(out, null, 1));
console.log("ERRORS:", errors.join("\n"));
await browser.close();
