import { chromium } from "playwright";
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto("http://127.0.0.1:8789/#ses_scjn3a2e3d9sch5sgaak1vg3", { waitUntil: "networkidle" });
await p.waitForTimeout(1200);
await p.click(".sheet button:nth-child(3)");
await p.waitForTimeout(400);
console.log(await p.evaluate(() => {
  return [...document.querySelectorAll(".check")].map((c) => {
    const cs = getComputedStyle(c);
    return `cls="${c.className}" bl=${cs.borderLeftWidth} bc=${cs.borderLeftColor} tag=${c.tagName} parent=${c.parentElement.className}`;
  }).join("\n");
}));
await b.close();
