// 06: RU->EN full pass — raw keys, gaps, NaN/undefined, broken strings on every surface + all settings panes.
import { open, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";
const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const out = [];
const { browser, page, errors } = await open();

const RAW = /\b(?:app|nav|lang|theme|look|graph|sessions|session|sheet|lesson|feed|check|state|reviews|decks|deck|cards|settings|jobs|privacy|data|prompts|plugins|outbound|dictation|update|help|sidechat|practice|material|coverage)\.[a-z_.]{2,}\b/g;
const BAD = /NaN|undefined|\[object Object\]|Infinity|null(?![a-zа-я])/g;

async function scan(tag, shotName) {
  const r = await page.evaluate(() => {
    const text = document.body.innerText;
    return {
      raw: [...new Set((text.match(/\b[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*){2,}\b/g) || []).filter((x) => !x.includes(".com") && !x.includes(".org")))],
      bad: [...new Set(text.match(/NaN|undefined|\[object Object\]|Infinity/g) || [])],
      dash: (text.match(/[—–]|(?<![\d.])0(?![\d%])/g) || []).length,
      len: text.length,
    };
  });
  const rawKeys = r.raw.filter((x) => RAW.test(x));
  out.push({ tag, rawKeys, bad: r.bad, textLen: r.len });
  if (shotName) await page.screenshot({ path: shotPath(shotName) });
}

// switch to English
await page.goto(BASE + "/", { waitUntil: "networkidle" });
await page.waitForTimeout(700);
const langSel = page.locator("select").first();
await langSel.selectOption("en").catch(async () => {
  const opts = await langSel.evaluate((s) => [...s.options].map((o) => o.value));
  await langSel.selectOption(opts.find((v) => /en/i.test(v)));
});
await page.waitForTimeout(800);
out.push({ step: "lang-persist", afterF5: await (async () => { await page.reload({ waitUntil: "networkidle" }); await page.waitForTimeout(600); return page.evaluate(() => ({ stored: localStorage.getItem("lth.lang"), selected: document.querySelector("select")?.value })); })() });

const ses = (await (await fetch(BASE.replace(":4200", ":8789") + "/v1/sessions")).json())[0];
for (const [name, addr] of [["root", ""], ["graph", "#graph"], ["lessons", "#lessons"], ["reviews", "#reviews"], ["decks", "#decks"], ["lesson", "#" + ses.id]]) {
  await page.goto(BASE + "/" + addr, { waitUntil: "networkidle" });
  await page.waitForTimeout(900);
  await scan("EN:" + name, "en-" + name);
}
// settings: all panes
await page.goto(BASE + "/#settings", { waitUntil: "networkidle" });
await page.waitForTimeout(700);
const panes = await page.$$eval(".settings-tab", (bs) => bs.map((b) => b.textContent.trim()));
for (let i = 0; i < panes.length; i++) {
  await page.locator(".settings-tab").nth(i).click();
  await page.waitForTimeout(600);
  await scan("EN:settings:" + panes[i], `en-settings-${i}`);
}
out.push({ step: "settings-panes-en", panes });
// RU raw keys sanity
await langSel.selectOption("ru").catch(() => {});
await page.waitForTimeout(600);
await page.goto(BASE + "/#settings", { waitUntil: "networkidle" });
await page.waitForTimeout(600);
await scan("RU:settings-first", null);
// known server code translation dictionary present in both langs
const dict = await page.evaluate(() => Object.keys({}).length);
console.log(JSON.stringify(out, null, 1));
console.log("ERRORS:", errors.join("\n"));
await browser.close();
