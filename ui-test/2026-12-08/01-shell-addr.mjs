// 01: hash addresses — direct entry, F5, browser back, shareable address.
import { open, probe, BASE } from "./lib.mjs";
import { fileURLToPath } from "node:url";

const shotPath = (n) => fileURLToPath(new URL(`./shots/${n}.png`, import.meta.url));
const out = [];
const { browser, page, errors } = await open();

const sessions = await (await fetch(BASE.replace(":4200", ":8789") + "/v1/sessions")).json();
const realSes = sessions.find((s) => !s.title.startsWith("zz-qa-"))?.id;
const lessonAddr = realSes ? "#" + realSes : "#lessons";
// hash format check: read from ui code expectation; try both forms
const addrs = ["", "#graph", "#lessons", "#reviews", "#decks", "#settings", lessonAddr];

for (const h of addrs) {
  await page.goto(BASE + "/" + (h ? h : ""), { waitUntil: "networkidle" });
  await page.waitForTimeout(600);
  const p1 = await probe(page);
  await page.screenshot({ path: shotPath(`addr-${(h || "root").replace(/[#_]/g, "")}`) });
  // F5
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(600);
  const p2 = await probe(page);
  out.push({ addr: h, first: p1, afterReload: p2, same: JSON.stringify(p1.dialogs) === JSON.stringify(p2.dialogs) });
}

// browser back: lessons -> settings -> back should return to lessons surface
await page.goto(BASE + "/#lessons", { waitUntil: "networkidle" });
await page.waitForTimeout(500);
await page.goto(BASE + "/#settings", { waitUntil: "networkidle" });
await page.waitForTimeout(500);
await page.goBack();
await page.waitForTimeout(700);
const back = await probe(page);
out.push({ addr: "back-from-settings", back });

// shareable: same address in a new tab
const page2 = await (await browser.newContext()).newPage();
await page2.goto(BASE + "/#decks", { waitUntil: "networkidle" });
await page2.waitForTimeout(600);
out.push({ addr: "new-tab-#decks", probe: await page2.evaluate(() => ({ hash: location.hash, dialogs: [...document.querySelectorAll('[role="dialog"]')].map((d) => d.getAttribute("aria-label")) })) });
await page2.close();

console.log(JSON.stringify({ out, errors }, null, 1));
await browser.close();
