import { chromium } from "playwright";
const b = await chromium.launch();
for (const v of ["a","b","c"]) {
  const p = await b.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await p.goto("http://127.0.0.1:8789/#", { waitUntil: "networkidle" });
  await p.waitForTimeout(900);
  await p.evaluate(() => document.querySelector(".sidebar").classList.add("sidebar-open"));
  await p.locator(".sidebar").screenshot({ path: `/tmp/sb/now-${v}.png` });
  await p.close();
}
// current app state for sanity
const p = await b.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
await p.goto("http://127.0.0.1:8789/#", { waitUntil: "networkidle" });
await p.waitForTimeout(900);
await p.evaluate(() => document.querySelector(".sidebar").classList.add("sidebar-open"));
await p.locator(".sidebar").screenshot({ path: "/tmp/sb/now-base.png" });
await b.close();
console.log("свежие сняты");
