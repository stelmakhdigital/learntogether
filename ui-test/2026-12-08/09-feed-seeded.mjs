// 09: feed walkthrough on seeded lessons — forms, KaTeX, graded card, history, pagination, polling.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const API = BASE.replace(":4200", ":8789");
const out = [];
const { browser, page, errors, net } = await open();

const entropy = "ses_lhqu13kez3vz8i1ir0la2jp0";
const slaysy = "ses_9os81uroaxj0j3yzx5ls96iz";
const delivery = await (await fetch(API + "/v1/sessions")).json().then((s) => s.find((x) => x.title === "проверка доставки").id);
const contrad = "противоречие";
const coverId = await (await fetch(API + "/v1/sessions")).json().then((s) => s.find((x) => x.title === "покрытие: материал").id);

// ---Entropy: formulas + refused forms + sidechat
await page.goto(BASE + "/#" + entropy, { waitUntil: "networkidle" });
await page.waitForTimeout(1500);
out.push({
  step: "entropy",
  katex: await page.locator(".katex").count(),
  rawLatexVisible: await page.evaluate(() => /\\Delta|\\rightarrow|\$\$/.test(document.body.innerText)),
  refusedRows: await page.evaluate(() => {
    const t = document.querySelector(".sheet").innerText;
    return {
      toolDenied: /запрещ|отклон|не разреш/i.test(t),
      limit: /бюджет|лимит/i.test(t),
      stopped: /остановлен|прерван|stop/i.test(t),
      sidechat: /вопрос не вслух|sidechat|не вслух/i.test(t),
      thinking: /думаю|thinking|размышля/i.test(t),
    };
  }),
});
await page.screenshot({ path: shotPath("feed-entropy-top") });
// scroll feed to bottom to see last events
await page.evaluate(() => { const el = document.querySelector(".sheet-body"); if (el) el.scrollTop = el.scrollHeight; });
await page.waitForTimeout(600);
await page.screenshot({ path: shotPath("feed-entropy-bottom") });

// ---Slaycy: check states (open form only one & last; history; graded card with key even for old verdicts)
await page.goto(BASE + "/#" + slaysy, { waitUntil: "networkidle" });
await page.waitForTimeout(1500);
const checks = await page.evaluate(() => {
  const sheet = document.querySelector(".sheet");
  const forms = [...sheet.querySelectorAll("textarea, [role=\"radiogroup\"], .check-form, form")].length;
  const text = sheet.innerText;
  return {
    forms,
    unknownTypeLeaks: /feed\.[a-z.]+/.test(text),
    hasNeznaю: /не знаю/i.test(text),
    hasSkip: /пропустить/i.test(text),
  };
});
out.push({ step: "slaysy-checks", checks });
await page.screenshot({ path: shotPath("feed-slaycy") });
// graded card: green key for OLD verdict without key in payload (revealGradedKeys WIP)
const gradedInfo = await page.evaluate(() => {
  // find an element that marks right/wrong options
  const ok = [...document.querySelectorAll(".sheet [class*=right],[class*=correct],[class*=good],[class*=pass]")].slice(0, 3).map((e) => e.className.slice(0, 40));
  const bad = [...document.querySelectorAll(".sheet [class*=wrong],[class*=miss],[class*=fail]")].slice(0, 3).map((e) => e.className.slice(0, 40));
  return { ok, bad };
});
out.push({ step: "graded-styles", gradedInfo });
// reference text must NOT be in DOM for the OPEN check
const refLeak = await (async () => {
  // reference of open checks in DB (from earlier probe) — take distinctive words
  const words = ["левое число", "индексация с нуля", "начинается с индекса 2"];
  const body = await page.evaluate(() => document.body.innerHTML);
  return words.filter((w) => body.includes(w));
})();
out.push({ step: "reference-leak-open", leaked: refLeak });
// how many answer forms exactly
const forms = await page.locator(".sheet textarea").count();
out.push({ step: "textarea-count", forms });
// 'не знаю' / 'пропустить' present on the open check? buttons enabled?
out.push({ step: "open-check-buttons", unknownBtns: await page.locator('.sheet button', { hasText: "не знаю" }).count(), skipBtns: await page.locator('.sheet button', { hasText: "пропустить" }).count() });

// ---Delivery (1232 events): opens at tail, partial + earlier page, no jump on scroll up
await page.goto(BASE + "/#" + delivery, { waitUntil: "networkidle" });
await page.waitForTimeout(1800);
const tail = await page.evaluate(() => {
  const b = document.querySelector(".sheet-body");
  const partial = document.querySelector(".feed-partial");
  return { partialText: partial?.innerText?.slice(0, 80) ?? null, bottomed: b ? b.scrollHeight - b.scrollTop - b.clientHeight < 80 : null };
});
out.push({ step: "delivery-tail", tail });
const n0 = net.length;
const earlier = page.locator(".feed-partial button").first();
if (await earlier.count()) {
  const topText = await page.evaluate(() => { const b = document.querySelector(".sheet-body"); const e = [...b.querySelectorAll("h2,h3,p")][3]; return e?.textContent.slice(0, 40); });
  const sh0 = await page.evaluate(() => document.querySelector(".sheet-body").scrollHeight);
  await earlier.click();
  await page.waitForTimeout(1500);
  const after = await page.evaluate(() => { const b = document.querySelector(".sheet-body"); return { sh: b.scrollHeight, topText: (() => { const e = [...b.querySelectorAll("h2,h3,p")][Math.max(0, ([...b.querySelectorAll("h2,h3,p")].length * 0))]; return e?.textContent.slice(0, 40); })() }; });
  out.push({ step: "delivery-earlier", grew: after.sh > sh0, req: net.slice(n0).filter((x) => x.path.includes("events")).map((x) => x.path + " → " + x.status) });
}
await page.screenshot({ path: shotPath("feed-delivery-partial") });

// polling rate: 30s on open lesson
const before = net.filter((x) => x.path.includes("/events")).length;
await page.waitForTimeout(30000);
const afterPoll = net.filter((x) => x.path.includes("/events")).length;
out.push({ step: "polling-30s", eventsReqs: afterPoll - before });

// ---cover material: material rows + coverage bar
await page.goto(BASE + "/#" + coverId, { waitUntil: "networkidle" });
await page.waitForTimeout(1200);
out.push({
  step: "cover",
  materialRows: await page.evaluate(() => (document.querySelector(".sheet").innerText.match(/знак/g) || []).length),
  coverage: await page.evaluate(() => { const t = document.querySelector(".sheet").innerText; const m = t.match(/\d+ из \d+/); return m ? m[0] : null; }),
});
await page.screenshot({ path: shotPath("feed-cover") });
console.log(JSON.stringify(out, null, 1));
console.log("ERRORS:", errors.join("\n"));
await browser.close();
