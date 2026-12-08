// 10b: follow-ups — graded card render now, sidechat via mouse select, empty attach msg, «не знаю», /answer body.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
import { writeFileSync, unlinkSync } from "node:fs";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const API = BASE.replace(":4200", ":8789");
const id = "ses_ss8lvftbqhl90ut5r0rfx1ql";
const out = [];
const { browser, page, errors, net } = await open();

await page.goto(BASE + "/#" + id, { waitUntil: "networkidle" });
await page.waitForTimeout(1500);
out.push({
  step: "graded-now",
  outcomes: await page.$$eval(".check-outcome", (e) => e.map((x) => x.textContent.trim())),
  rightKeys: await page.locator(".option-right").count(),
  wrongMarks: await page.locator(".option-wrong").count(),
  why: await page.locator(".check-why").count(),
  confRead: await page.locator(".confidence-read").count(),
  referenceShown: await page.evaluate(() => { const c = document.querySelector(".check"); return c ? /эталон|reference/i.test(c.innerHTML) || !!c.querySelector(".check-reference,[class*=reference]") : null; }),
});
await page.screenshot({ path: shotPath("live-graded-now") });

// sidechat: real mouse selection over a say line
const say = page.locator(".feed .say").nth(2);
const bb = await say.boundingBox();
if (bb) {
  await page.mouse.move(bb.x + 5, bb.y + bb.height / 2);
  await page.mouse.down();
  await page.mouse.move(bb.x + Math.min(bb.width - 5, 220), bb.y + bb.height / 2, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(900);
  const p = await page.evaluate(() => {
    const el = [...document.querySelectorAll("div")].find((d) => d.querySelector("q") && /вопрос|спросить/i.test(d.textContent) && d.offsetParent);
    return el ? { cls: el.className.slice(0, 40), focus: document.activeElement?.tagName } : null;
  });
  out.push({ step: "sidechat-mouse", panel: p });
  if (p) {
    await page.screenshot({ path: shotPath("live-sidechat-panel") });
    const q = page.locator(".sidechat-panel textarea, [class*=sidechat] input, [class*=sidechat] textarea").last();
    out.push({ step: "sidechat-empty-disabled", disabled: await page.locator("button", { hasText: /спросить/i }).first().isDisabled().catch(() => "no btn") });
    if (await q.count()) {
      await q.fill("zz-qa: чем отличается от кэша?");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(6000);
      out.push({ step: "sidechat-ask", reqs: net.slice(-4).map((n) => `${n.method} ${n.path} → ${n.status}`) });
      const carry = page.locator("button", { hasText: /перенести/i }).first();
      if (await carry.count()) {
        await carry.click();
        await page.waitForTimeout(2000);
        out.push({ step: "sidechat-carry", rows: await page.locator(".sidechat-note").count() });
      }
    }
  }
}
// attach empty file — error called out loud
writeFileSync("/tmp/zz-qa-empty.txt", "");
await page.locator('input[type=file]').setInputFiles("/tmp/zz-qa-empty.txt");
await page.waitForTimeout(1500);
out.push({ step: "attach-empty-msg", err: await page.locator(".feed-error").last().innerText().catch(() => null), materials: await page.locator(".material-note").count() });
// wrong extension attempt via file input (accept filter — direct value?)
writeFileSync("/tmp/zz-qa-note.exe", "xx");
let accepted = true;
try { await page.locator('input[type=file]').setInputFiles("/tmp/zz-qa-note.exe", { timeout: 4000 }); } catch { accepted = false; }
await page.waitForTimeout(1200);
out.push({ step: "attach-wrong-ext", setInputOk: accepted, err: await page.locator(".feed-error").last().innerText().catch(() => null), mats: await page.locator(".material-note").count() });
// big file >200k chars md
writeFileSync("/tmp/zz-qa-big.md", "x".repeat(200_001));
await page.locator('input[type=file]').setInputFiles("/tmp/zz-qa-big.md");
await page.waitForTimeout(2500);
out.push({ step: "attach-too-big", err: await page.locator(".feed-error").last().innerText().catch(() => null), mats: await page.locator(".material-note").count(), lastReqs: net.slice(-2).map((n) => `${n.method} ${decodeURIComponent(n.path).slice(0, 60)} → ${n.status}`) });

// «не знаю» on the new open check (from earlier auto turns)
if (await page.locator(".check:not(.check-history) .btn-unknown").count()) {
  const nA = net.length;
  await page.locator(".check:not(.check-history) .btn-unknown").click();
  await page.waitForTimeout(3500);
  const body = await page.locator(".sheet").innerText();
  out.push({ step: "unknown-verdict", outcomes: await page.$$eval(".check-outcome", (e) => e.map((x) => x.textContent.trim())), reqs: net.slice(nA).filter((n) => n.method === "POST").map((n) => `${n.method} → ${n.status}`), honest: /не знаю/i.test(body) });
}
// /answer response body must carry verdict+key (browser sees key only at verdict)
const openNow = await page.evaluate(async () => {
  const r = await fetch(`/v1/sessions/${"ses_ss8lvftbqhl90ut5r0rfx1ql"}/events?afterSeq=0`);
  const j = await r.json();
  const chk = j.events.filter((e) => e.type === "check").map((e) => JSON.stringify(e.payload));
  const vd = j.events.filter((e) => e.type === "verdict").map((e) => JSON.stringify(e.payload));
  return { checkHasCorrect: chk.some((c) => c.includes("correct")), verdictHasCorrect: vd.some((c) => c.includes("correct")) };
});
out.push({ step: "wire-correct-index", openNow });
console.log(JSON.stringify(out, null, 1));
console.log("ERRORS:", errors.join("\n"));
await browser.close();
unlinkSync("/tmp/zz-qa-empty.txt"); unlinkSync("/tmp/zz-qa-note.exe"); unlinkSync("/tmp/zz-qa-big.md");
