// 12: sidechat (mouse select, ask, carry, close, reselect) + «не знаю» on seeded lesson.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const out = [];
const { browser, page, errors } = await open();
const id = "ses_ss8lvftbqhl90ut5r0rfx1ql";

await page.goto(BASE + "/#" + id, { waitUntil: "networkidle" });
await page.waitForTimeout(1500);
const say = page.locator(".feed .say").nth(3);
await say.scrollIntoViewIfNeeded();
await page.waitForTimeout(300);
const bb = await say.boundingBox();
await page.mouse.dblclick(bb.x + 60, bb.y + 10);
await page.waitForTimeout(800);
let panel = await page.locator("aside.sidechat-panel").count();
out.push({ step: "select-opens-panel", panel, focus: await page.evaluate(() => document.activeElement?.tagName + "." + (document.activeElement?.className || "").slice(0, 20)) });
if (panel) {
  await page.screenshot({ path: shotPath("sidechat-open") });
  const askBtn = page.locator("aside.sidechat-panel button", { hasText: /спросить|спросить/i }).first();
  out.push({ step: "empty-question-disabled", disabled: await askBtn.isDisabled().catch(() => "n/a") });
  const inp = page.locator("aside.sidechat-panel input, aside.sidechat-panel textarea").first();
  await inp.fill("zz-qa: чем это отличается от кэша?");
  await inp.press("Enter");
  await page.waitForTimeout(8000);
  out.push({ step: "ask-answer", answer: await page.locator("aside.sidechat-panel [class*=answer], aside.sidechat-panel p").last().innerText().catch(() => null) });
  await page.screenshot({ path: shotPath("sidechat-answer") });
  const carry = page.locator("aside.sidechat-panel button", { hasText: /перенести/i }).first();
  if (await carry.count()) {
    await carry.click();
    await page.waitForTimeout(2500);
    out.push({ step: "carry", notes: await page.locator(".sidechat-note").count() });
  }
  // reopen selection while panel open
  await page.mouse.dblclick(bb.x + 120, bb.y + 10);
  await page.waitForTimeout(600);
  out.push({ step: "reselect-open-panel", panels: await page.locator("aside.sidechat-panel").count(), quote: await page.locator("aside.sidechat-panel .sidechat-quote").innerText().catch(() => null) });
  // close leaves no trace
  await page.locator("aside.sidechat-panel button", { hasText: /закрыть|✕/i }).first().click().catch(async () => page.keyboard.press("Escape"));
  await page.waitForTimeout(500);
  out.push({ step: "close", panels: await page.locator("aside.sidechat-panel").count(), notesAfterClose: await page.locator(".sidechat-note").count() });
}
// «не знаю» on seeded «противоречие» (has open checks)
const sid = await (await fetch(BASE.replace(":4200", ":8789") + "/v1/sessions")).json().then((s) => s.find((x) => x.title === "Энтропия и свободный ответ").id);
await page.goto(BASE + "/#" + sid, { waitUntil: "networkidle" });
await page.waitForTimeout(1200);
const unk = page.locator(".check:not(.check-history) .btn-unknown");
if (await unk.count()) {
  await unk.scrollIntoViewIfNeeded();
  await unk.click();
  await page.waitForTimeout(4000);
  out.push({
    step: "unknown-flow",
    outcomes: await page.$$eval(".check-outcome", (e) => e.map((x) => x.textContent.trim())),
    honest: await page.evaluate(() => document.querySelector(".sheet").innerText.includes("не знаю")),
  });
  await page.screenshot({ path: shotPath("check-unknown") });
} else out.push({ step: "unknown-flow", note: "no open check on seeded lesson" });
console.log(JSON.stringify(out, null, 1));
console.log("ERRORS:", errors.join("\n"));
await browser.close();
